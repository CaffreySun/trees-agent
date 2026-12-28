import type { Turn } from '../core/index.ts'
import { requireThat, TreesError } from '../core/ledger.ts'
import type { Locale } from '../i18n/types.ts'
import { approvalQueue } from '../policy/project-access.ts'
import type { McpConfig, McpServer, McpView } from '../protocol/mcp.ts'
import { connectMcp, type McpClient } from './mcp-client.ts'
import { checkedAction, mcpSettings } from './mcp-settings.ts'
import { type EnabledMcp, mcpSchemas, mcpTools, reviewTools } from './mcp-tools.ts'

type Status = Pick<McpServer, 'status' | 'tools' | 'error'>
type Connection = { controller: AbortController; enabled?: EnabledMcp }
const errors = new Set([
  'mcp_timeout',
  'mcp_connection_failed',
  'mcp_disconnected',
  'mcp_cancelled',
  'mcp_invalid_response',
  'mcp_auth_failed',
  'mcp_call_failed',
  'mcp_limit',
])

export function projectMcp(options: {
  data: string
  identity: string
  readOnly: boolean
  allowShell: boolean
  verify: () => void
  notify: () => void
  locale: () => Locale
}) {
  const { notify, verify } = options
  const settings = mcpSettings(options.data, options.identity, verify)
  const approvals = approvalQueue(notify)
  const statuses = new Map<string, Status>()
  const links = new Map<string, Connection>()
  // Keep a server busy through shutdown, including when discovery is cancelled.
  const tasks = new Map<string, Promise<void>>()
  function track(id: string, operation: Promise<void>) {
    const task = operation.finally(() => {
      if (tasks.get(id) === task) tasks.delete(id)
    })
    tasks.set(id, task)
    return task
  }
  function list() {
    requireThat(!options.readOnly, 'read_only')
    try {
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
  function view(): McpView {
    return structuredClone({
      servers: list().map(({ id, config }) => ({
        id,
        ...config,
        ...(statuses.get(id) ?? { status: 'disabled' as const, tools: [] }),
      })),
    })
  }
  function stop(id: string, error?: string) {
    const link = links.get(id)
    links.delete(id)
    if (error) statuses.set(id, { status: 'failed', tools: [], error })
    else statuses.delete(id)
    link?.controller.abort(new TreesError(error ?? 'mcp_cancelled'))
    notify()
    if (link?.enabled)
      return track(
        id,
        link.enabled.client.close().catch(() => {}),
      )
    return tasks.get(id)
  }
  async function start(id: string, config: McpConfig, test: boolean, token?: string) {
    const closing = tasks.get(id)
    const controller = new AbortController()
    const link: Connection = { controller }
    links.set(id, link)
    statuses.set(id, { status: 'connecting', tools: [] })
    notify()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
    function failed(code: string) {
      if (links.get(id) === link) void stop(id, code)
    }
    let client: McpClient | undefined
    try {
      // Reserve the new attempt before waiting. A disable or removal during
      // cleanup must cancel this attempt too, before it can launch a process.
      if (closing) {
        await closing
        signal.throwIfAborted()
        if (!currentProject()) return
      }
      client = await connectMcp(config, {
        token,
        signal,
        onDisconnect: () => failed('mcp_disconnected'),
      })
      signal.throwIfAborted()
      const tools = reviewTools(config.name, client.tools)
      if (test) {
        await client.close()
        client = undefined
        signal.throwIfAborted()
      }
      if (!currentProject()) return
      if (!client) {
        links.delete(id)
        statuses.set(id, { status: 'tested', tools })
      } else {
        link.enabled = { name: config.name, client, signal: controller.signal, failed }
        statuses.set(id, { status: 'enabled', tools })
      }
      notify()
    } catch (error) {
      const code =
        error instanceof TreesError && errors.has(error.code) ? error.code : 'mcp_connection_failed'
      failed(signal.reason?.name === 'TimeoutError' ? 'mcp_timeout' : code)
    } finally {
      if (client && !link.enabled) await client.close().catch(() => {})
    }
  }
  function checkTarget(config: McpConfig) {
    if (config.transport === 'stdio') requireThat(options.allowShell, 'shell_disabled')
  }
  async function change(input: unknown) {
    verify()
    requireThat(!options.readOnly, 'read_only')
    const action = checkedAction(input)
    if (action.kind === 'add') {
      checkTarget(action.config)
      settings.add(action.config)
      notify()
    } else {
      const item = list().find((x) => x.id === action.id)
      requireThat(item, 'mcp_unavailable')
      if (action.kind === 'enable' || action.kind === 'test') {
        checkTarget(item.config)
        requireThat(!links.has(item.id), 'mcp_busy')
        requireThat(!action.token || item.config.transport === 'http', 'invalid_mcp_config')
        await track(item.id, start(item.id, item.config, action.kind === 'test', action.token))
      } else {
        const closing = stop(item.id)
        if (action.kind === 'remove') settings.remove(item.id)
        await closing
      }
    }
    return view()
  }
  function enabled() {
    return [...links.values()].flatMap((link) => (link.enabled ? [link.enabled] : []))
  }
  return {
    view,
    change,
    approvals: { list: () => structuredClone(approvals.list()), decide: approvals.decide },
    schemas: () => (enabled().length ? mcpSchemas : []),
    tools: (io: Turn) => mcpTools(io, enabled(), approvals.ask, currentProject, options.locale),
    async close() {
      approvals.close()
      for (const id of links.keys()) void stop(id)
      await Promise.allSettled(tasks.values())
    },
  }
}
