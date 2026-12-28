import type { Turn } from '../core/index.ts'
import { fingerprint, id as newId, requireThat, TreesError } from '../core/ledger.ts'
import type { Locale } from '../i18n/types.ts'
import { approvalQueue } from '../policy/project-access.ts'
import type { McpConfig, McpCredentials, McpPolicy, McpServer, McpView } from '../protocol/mcp.ts'
import { connectMcp, type McpClient } from './mcp-client.ts'
import { mcpContent, safeCode } from './mcp-operations.ts'
import { defaultPolicy, mcpPolicies } from './mcp-policies.ts'
import type { McpBinding } from './mcp-runtime.ts'
import { type McpEntry, mcpSettings } from './mcp-settings.ts'
import { type EnabledMcp, mcpSchemas, mcpTools, reviewTools } from './mcp-tools.ts'
import { checkedAction } from './mcp-validation.ts'

type Status = Pick<McpServer, 'status' | 'tools' | 'error' | 'catalog' | 'preparing'>
type Connection = {
  controller: AbortController
  generation: AbortController
  enabled?: EnabledMcp
}
export function projectMcp(options: {
  data: string
  identity: string
  readOnly: boolean
  allowShell: boolean
  verify: () => void
  notify: () => void
  checkBranch: (session: string, branch: string) => void
  locale: () => Locale
}) {
  const { notify, verify } = options
  const settings = mcpSettings(options.data, options.identity, verify, invalidate, notify)
  const policies = mcpPolicies(options.data, options.identity, verify)
  const approvals = approvalQueue(notify)
  const statuses = new Map<string, Status>()
  const revisions = new Map<string, string>()
  const links = new Map<string, Connection>()
  const reads = mcpContent((id, expected) => {
    target(id, expected)
    const source = links.get(id)?.enabled
    requireThat(source && !source.signal.aborted, 'stale_mcp')
    return { name: source.name, signal: source.signal, read: source.client.read, failed: source.failed }
  }, options.checkBranch)
  // Keep a server busy through shutdown, including cancelled discovery.
  const tasks = new Map<string, Promise<void>>()
  function track(id: string, operation: Promise<void>) {
    const task = operation.finally(() => {
      if (tasks.get(id) === task) tasks.delete(id)
    })
    tasks.set(id, task)
    return task
  }
  function access() {
    verify()
    requireThat(!options.readOnly, 'read_only')
  }
  function list() {
    try {
      access()
      policies.check()
      return settings.list()
    } catch (error) {
      for (const id of links.keys()) void stop(id)
      throw error
    }
  }
  function currentProject() {
    try {
      list()
      return true
    } catch {
      return false
    }
  }
  function revision(item: McpEntry) {
    return (
      revisions.get(item.id) ?? fingerprint([options.identity, item.id, item.config, item.shadowedBy])
    )
  }
  function changed(id: string) {
    revisions.set(id, newId())
    notify()
  }
  function target(id: string, expected?: string) {
    const item = list().find((row) => row.id === id)
    requireThat(item, 'mcp_unavailable')
    requireThat(expected === undefined || revision(item) === expected, 'stale_mcp')
    return item
  }
  function view(): McpView {
    return structuredClone({
      servers: list().map((item) => {
        const { id, config, scope, overrides, shadowedBy } = item
        return {
          id,
          ...config,
          scope,
          overrides,
          shadowedBy,
          revision: revision(item),
          policy: links.get(id)?.enabled?.policy ?? defaultPolicy(),
          ...(statuses.get(id) ?? { status: 'disabled' as const, tools: [] }),
        }
      }),
    })
  }
  function invalidate(item: McpBinding, removed: boolean) {
    const task = stop(item.id)
    if (removed) revisions.delete(item.id)
    return task
  }
  function stop(id: string, error?: string) {
    const link = links.get(id)
    links.delete(id)
    if (error) statuses.set(id, { status: 'failed', tools: [], error })
    else statuses.delete(id)
    link?.controller.abort(new TreesError(error ?? 'mcp_cancelled'))
    changed(id)
    if (link?.enabled)
      return track(
        id,
        link.enabled.client.close().catch(() => {}),
      )
    return tasks.get(id)
  }
  // A model response captures an immutable generation. A new policy or catalog
  // cannot grant an already running response additional rights.
  function activate(item: McpEntry, link: Connection, client: McpClient, policy: McpPolicy) {
    const { id, config } = item
    link.generation.abort()
    link.generation = new AbortController()
    changed(id)
    link.enabled = {
      id,
      name: config.name,
      client,
      policy,
      revision: revision(item),
      signal: AbortSignal.any([link.controller.signal, link.generation.signal]),
      failed(code) {
        if (links.get(id) === link) void stop(id, code)
      },
    }
  }
  function policy(item: McpEntry, next: McpPolicy) {
    const link = links.get(item.id)
    requireThat(link?.enabled && !link.generation.signal.aborted, 'mcp_unavailable')
    const known = new Set(link.enabled.client.tools.map((tool) => tool.name))
    requireThat(
      [...Object.keys(next.tools), ...next.readOnly].every((name) => known.has(name)),
      'stale_mcp',
    )
    policies.save(item, link.enabled.client.tools, next, list())
    activate(item, link, link.enabled.client, next)
  }
  function publish(item: McpEntry, link: Connection, client: McpClient) {
    const definitions = client.tools
    const tools = reviewTools(item.config.name, definitions)
    const policy = policies.restore(item, definitions, list())
    statuses.set(item.id, { status: 'enabled', tools, catalog: client.catalog })
    activate(item, link, client, policy)
  }
  async function refresh(item: McpEntry) {
    const { id } = item
    const link = links.get(id)
    requireThat(link?.enabled && !link.generation.signal.aborted, 'mcp_unavailable')
    const client = link.enabled.client
    link.generation.abort()
    statuses.set(id, { status: 'connecting', tools: [] })
    changed(id)
    const signal = AbortSignal.any([link.controller.signal, AbortSignal.timeout(20_000)])
    try {
      await client.refresh(signal)
      signal.throwIfAborted()
      publish(item, link, client)
    } catch (error) {
      if (links.get(id) === link) await stop(id, safeCode(error, signal, 'mcp_connection_failed'))
    }
  }
  async function start(item: McpEntry, test: boolean, input: McpCredentials) {
    const { id, config } = item
    const closing = tasks.get(id)
    const controller = new AbortController()
    const link: Connection = { controller, generation: new AbortController() }
    links.set(id, link)
    statuses.set(id, { status: 'connecting', tools: [] })
    changed(id)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
    let client: McpClient | undefined
    try {
      // Reserve the attempt before waiting so disable also cancels queued attempts.
      if (closing) await closing
      signal.throwIfAborted()
      if (!currentProject()) return
      client = await connectMcp(config, {
        token: input.token,
        signal,
        onDisconnect: () => {
          if (links.get(id) === link) void stop(id, 'mcp_disconnected')
        },
      })
      signal.throwIfAborted()
      if (test) {
        const tools = reviewTools(config.name, client.tools)
        const catalog = client.catalog
        await client.close()
        client = undefined
        signal.throwIfAborted()
        if (!currentProject()) return
        links.delete(id)
        statuses.set(id, { status: 'tested', tools, catalog })
        changed(id)
      } else {
        publish(item, link, client)
      }
    } catch (error) {
      if (links.get(id) === link) void stop(id, safeCode(error, signal, 'mcp_connection_failed'))
    } finally {
      if (client && !link.enabled) await client.close().catch(() => {})
    }
  }
  function checkTarget(config: McpConfig) {
    if (config.transport === 'stdio') requireThat(options.allowShell, 'shell_disabled')
  }
  async function change(input: unknown) {
    access()
    const action = checkedAction(input)
    if (action.kind === 'add' || action.kind === 'import') {
      const items = action.kind === 'add' ? [action] : action.items
      for (const item of items) checkTarget(item.config)
      list()
      await settings.apply(action.scope ?? 'project', items)
    } else {
      const item = target(action.id, 'revision' in action ? action.revision : undefined)
      if (action.kind === 'edit') {
        checkTarget(action.config)
        await settings.apply(item.scope, [action], item.id)
      } else if (action.kind === 'remove') {
        await settings.remove(item)
      } else if (action.kind === 'disable') {
        await stop(item.id)
      } else {
        requireThat(!item.shadowedBy, 'mcp_unavailable')
        if (action.kind === 'enable' || action.kind === 'test') {
          checkTarget(item.config)
          requireThat(!links.has(item.id), 'mcp_busy')
          requireThat(!action.token || item.config.transport === 'http', 'invalid_mcp_config')
          requireThat(!action.remember && !action.secrets, 'invalid_mcp_config')
          await track(item.id, start(item, action.kind === 'test', action))
        } else if (action.kind === 'policy') policy(item, action.policy)
        else if (action.kind === 'refresh') await refresh(item)
        else throw new TreesError('invalid_mcp_config')
      }
    }
    return view()
  }
  function enabled() {
    return [...links.values()].flatMap((link) =>
      link.enabled && !link.enabled.signal.aborted && statuses.get(link.enabled.id)?.tools.length
        ? [link.enabled]
        : [],
    )
  }
  return {
    view,
    change,
    async content(input: unknown) {
      access()
      return reads.content(input)
    },
    cancel(input: unknown) {
      access()
      return reads.cancel(input)
    },
    approvals: { list: () => structuredClone(approvals.list()), decide: approvals.decide },
    schemas: () => (enabled().length ? mcpSchemas : []),
    tools: (io: Turn) => mcpTools(io, enabled(), approvals.ask, currentProject, options.locale),
    async close() {
      settings.close()
      approvals.close()
      for (const id of links.keys()) void stop(id)
      await Promise.allSettled(tasks.values())
    },
  }
}
