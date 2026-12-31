import { statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { id, requireThat, TreesError } from '../core/ledger.ts'
import { isMcpConfig, mcpName, mcpNameKey } from '../policy/mcp.ts'
import type { McpConfig, McpDefinition, McpScope } from '../protocol/mcp.ts'
import { forgetRemovedMcpTarget } from './mcp-credentials.ts'
import type { McpBinding } from './mcp-runtime.ts'
import { readRegular, replacePrivateFile } from './regular-file.ts'

const limit = 16
const maxBytes = 1024 * 1024
// Only the private file reader accepts an older shape. Keep the original for
// unrelated writes and for erasing a retired credential by its exact binding.
const stored = z.discriminatedUnion('transport', [
  z.looseObject({
    transport: z.literal('stdio'),
    name: z.string(),
    command: z.string(),
    args: z.array(z.string()),
  }),
  z.looseObject({ transport: z.literal('http'), name: z.string(), url: z.string() }),
])
const saved = z.array(z.strictObject({ id: z.uuidv4(), config: stored })).max(limit)
// A failed erasure must be retriable after restart without restoring a removed target.
const manifest = z.strictObject({ servers: saved, pendingRemoval: saved })
const displayName = ({ id, config }: McpBinding) => (mcpName(config.name) ? config.name : 'MCP ' + id)
const nameOf = (row: McpBinding) => mcpNameKey(displayName(row))
export type McpEntry = McpBinding & {
  scope: McpScope
  shadowedBy?: string
  overrides?: string
  invalidDefinition?: true
}

function visible(row: McpBinding, scope: McpScope): McpEntry {
  const transport = row.config.transport
  if (isMcpConfig(row.config)) return { ...row, scope }
  const name = displayName(row)
  return {
    id: row.id,
    scope,
    invalidDefinition: true,
    config:
      transport === 'stdio'
        ? { name, transport: 'stdio', command: '', args: [] }
        : { name, transport: 'http', url: '' },
  }
}

function definitions(path: string, check: () => void) {
  let snapshot: string | undefined
  let rows: McpBinding[] | undefined
  let pending: McpBinding[] = []
  function read() {
    check()
    try {
      return statSync(path, { throwIfNoEntry: false })
        ? new TextDecoder('utf-8', { fatal: true }).decode(
            readRegular(path, 2 * maxBytes + 128, undefined, true),
          )
        : '[]'
    } catch {
      throw new TreesError('invalid_mcp_config')
    }
  }
  function list() {
    const contents = read()
    if (snapshot !== undefined) requireThat(contents === snapshot, 'settings_changed')
    if (rows) return rows
    // Damage to a manifest must not prevent a project from using its built-in tools.
    try {
      const value = JSON.parse(contents)
      const { servers: parsed, pendingRemoval } = Array.isArray(value)
        ? { servers: saved.parse(value), pendingRemoval: [] }
        : manifest.parse(value)
      const ids = [...parsed, ...pendingRemoval].map((row) => row.id)
      requireThat(
        new Set(ids).size === ids.length && Buffer.byteLength(JSON.stringify(parsed)) < maxBytes,
        'invalid_mcp_config',
      )
      requireThat(new Set(parsed.map(nameOf)).size === parsed.length, 'invalid_mcp_config')
      pending = pendingRemoval
      rows = parsed
      snapshot = contents
      return parsed
    } catch {
      throw new TreesError('invalid_mcp_config')
    }
  }
  function write(next: McpBinding[], removed: McpBinding[], verify: () => void) {
    requireThat(next.length <= limit && Buffer.byteLength(JSON.stringify(next)) < maxBytes, 'mcp_limit')
    requireThat(new Set(next.map(nameOf)).size === next.length, 'duplicate_mcp_server')
    const text = JSON.stringify(removed.length ? { servers: next, pendingRemoval: removed } : next)
    replacePrivateFile(path, text, verify)
    return text + '\n'
  }
  return {
    list,
    write,
    pending: () => pending,
    reload: (contents: string) => {
      rows = undefined
      snapshot = contents
    },
  }
}

// Publish committed changes synchronously within this host. A different process
// or a manual file change still fails the snapshot check before the next effect.
type Listener = (
  scope: McpScope,
  project: string | undefined,
  removed: McpBinding[],
  contents: string,
) => Promise<unknown>[]
const subscribers = new Map<string, Set<Listener>>()

export function mcpSettings(
  data: string,
  check: () => void,
  notify: () => void,
  project?: {
    identity: string
    invalidate: (target: McpBinding, removed: boolean) => Promise<unknown> | undefined
    forget: (target: McpBinding) => Promise<void>
  },
) {
  const identity = project?.identity
  const shared = definitions(join(data, 'mcp-global.json'), check)
  const privateFile = project && definitions(join(data, 'mcp-' + identity + '.json'), check)
  function fileFor(scope: McpScope) {
    if (scope === 'global') return shared
    requireThat(privateFile, 'missing_workspace')
    return privateFile
  }
  let previous: McpEntry[] | undefined
  function list(): McpEntry[] {
    const global = shared.list()
    if (!privateFile) return global.map((row) => visible(row, 'global'))
    const local = privateFile.list()
    const rows: McpEntry[] = [
      ...local.map((row) => ({
        ...visible(row, 'project'),
        overrides: global.find((other) => nameOf(other) === nameOf(row))?.id,
      })),
      ...global.map((row) => ({
        ...visible(row, 'global'),
        shadowedBy: local.find((other) => nameOf(other) === nameOf(row))?.id,
      })),
    ]
    requireThat(new Set(rows.map((row) => row.id)).size === rows.length, 'invalid_mcp_config')
    previous = rows
    return rows
  }
  const changed: Listener = (scope, source, removed, contents) => {
    if (scope === 'project' && source !== identity) return []
    fileFor(scope).reload(contents)
    const stopping: Promise<unknown>[] = []
    function revoke(row: McpBinding, deleted: boolean) {
      const task = project?.invalidate(row, deleted)
      if (task) stopping.push(task)
    }
    const old = previous
    if (old) {
      for (const row of removed) revoke(row, true)
      if (scope === 'project') {
        // A new project definition masks the old global target in this project only.
        let next: McpEntry[] = []
        try {
          next = list()
        } catch {
          // Revoke old leases even when a different file has become unreadable.
        }
        for (const row of old) {
          if (
            row.scope === 'global' &&
            !row.shadowedBy &&
            !next.some((current) => row.id === current.id && !current.shadowedBy)
          )
            revoke(row, false)
        }
      }
    }
    notify()
    return stopping
  }
  const listeners = subscribers.get(data) ?? new Set<Listener>()
  subscribers.set(data, listeners)
  listeners.add(changed)
  async function cleanup(scope: McpScope, removed: McpBinding[]) {
    if (!removed.length) return
    try {
      const file = fileFor(scope)
      for (const target of removed) {
        if (scope === 'global') await forgetRemovedMcpTarget({ data, verify: check }, target)
        else {
          requireThat(project, 'missing_workspace')
          await project.forget(target)
        }
      }
      const next = file.list()
      if (!file.pending().length) return
      requireThat(
        removed.every((row, index) => row.id === file.pending()[index]?.id),
        'settings_changed',
      )
      const contents = file.write(next, [], list)
      for (const listener of listeners) listener(scope, identity, [], contents)
    } catch {
      throw new TreesError('mcp_storage_unavailable')
    }
  }
  async function write(scope: McpScope, next: McpBinding[]) {
    const file = fileFor(scope)
    const before = file.list()
    if (file.pending().length) {
      await cleanup(scope, file.pending())
      // No new write based on the old cross-scope checks after yielding to storage.
      throw new TreesError('stale_mcp')
    }
    const removed = before.filter((row) => !next.some((entry) => entry.id === row.id))
    const contents = file.write(next, removed, list)
    const stopping = [...listeners].flatMap((listener) => listener(scope, identity, removed, contents))
    if (stopping.length) await Promise.allSettled(stopping)
    await cleanup(scope, removed)
  }
  function conflicts(scope: McpScope, config: McpConfig, rows: McpEntry[]) {
    const matches = rows.filter((x) => nameOf(x) === mcpNameKey(config.name))
    return {
      conflictId: matches.find((x) => x.scope === scope)?.id,
      otherScopeId: matches.find((x) => x.scope !== scope)?.id,
    }
  }
  function apply(scope: McpScope, items: (McpDefinition & { replaceId?: string })[], editId?: string) {
    const rows = list()
    const next = [...fileFor(scope).list()]
    for (const { config, replaceId, otherScopeId } of items) {
      const collision = conflicts(scope, config, rows)
      requireThat(collision.otherScopeId === otherScopeId, 'stale_mcp')
      if (replaceId) {
        requireThat(collision.conflictId === replaceId, 'stale_mcp')
        requireThat(!rows.find((row) => row.id === replaceId)?.invalidDefinition, 'invalid_mcp_config')
      } else
        requireThat(!collision.conflictId || collision.conflictId === editId, 'duplicate_mcp_server')
      const original = replaceId ?? editId
      const index = original ? next.findIndex((row) => row.id === original) : next.length
      requireThat(index >= 0, 'stale_mcp')
      // Rotating the id prevents an old window or saved credential from following an edit.
      next[index] = { id: id(), config: structuredClone(config) }
    }
    return write(scope, next)
  }
  return {
    list,
    conflicts,
    apply,
    remove(row: McpEntry) {
      return write(
        row.scope,
        fileFor(row.scope)
          .list()
          .filter((x) => x.id !== row.id),
      )
    },
    close() {
      listeners.delete(changed)
      if (!listeners.size) subscribers.delete(data)
    },
  }
}
