import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { id, requireThat, TreesError } from '../core/ledger.ts'
import { mcpNameKey } from '../policy/mcp.ts'
import type { McpConfig, McpDefinition, McpScope } from '../protocol/mcp.ts'
import type { McpBinding } from './mcp-runtime.ts'
import { configSchema } from './mcp-validation.ts'
import { readRegular, replacePrivateFile } from './regular-file.ts'

const limit = 16
const maxBytes = 1024 * 1024
const saved = z.array(z.strictObject({ id: z.uuidv4(), config: configSchema })).max(limit)
const nameOf = (row: McpBinding) => mcpNameKey(row.config.name)
export type McpEntry = McpBinding & { scope: McpScope; shadowedBy?: string; overrides?: string }

function definitions(path: string, check: () => void) {
  let snapshot: string | undefined
  let rows: McpBinding[] | undefined
  function read() {
    check()
    try {
      return lstatSync(path, { throwIfNoEntry: false })
        ? new TextDecoder('utf-8', { fatal: true }).decode(readRegular(path, maxBytes))
        : '[]'
    } catch {
      throw new TreesError('invalid_mcp_config')
    }
  }
  function list() {
    const contents = read()
    if (rows) {
      requireThat(contents === snapshot, 'settings_changed')
      return rows
    }
    // Damage to a manifest must not prevent a project from using its built-in tools.
    try {
      const parsed = saved.parse(JSON.parse(contents))
      requireThat(new Set(parsed.map(nameOf)).size === parsed.length, 'invalid_mcp_config')
      rows = parsed
      snapshot = contents
      return parsed
    } catch {
      throw new TreesError('invalid_mcp_config')
    }
  }
  function write(next: McpBinding[], verify: () => void) {
    const text = JSON.stringify(next)
    requireThat(next.length <= limit && Buffer.byteLength(text) < maxBytes, 'mcp_limit')
    requireThat(new Set(next.map(nameOf)).size === next.length, 'duplicate_mcp_server')
    replacePrivateFile(path, text, verify)
  }
  return {
    list,
    write,
    reload: () => {
      rows = undefined
    },
  }
}

// Publish committed changes synchronously within this host. A different process
// or a manual file change still fails the snapshot check before the next effect.
type Listener = (scope: McpScope, project: string, removed: McpBinding[]) => void
const subscribers = new Map<string, Set<Listener>>()

export function mcpSettings(
  data: string,
  identity: string,
  check: () => void,
  invalidate: (target: McpBinding, removed: boolean) => void,
  notify: () => void,
) {
  const files = {
    project: definitions(join(data, 'mcp-' + identity + '.json'), check),
    global: definitions(join(data, 'mcp-global.json'), check),
  }
  let previous: McpEntry[] | undefined
  function list(): McpEntry[] {
    const local = files.project.list()
    const global = files.global.list()
    const rows: McpEntry[] = [
      ...local.map((row) => ({
        ...row,
        scope: 'project' as const,
        overrides: global.find((other) => nameOf(other) === nameOf(row))?.id,
      })),
      ...global.map((row) => ({
        ...row,
        scope: 'global' as const,
        shadowedBy: local.find((other) => nameOf(other) === nameOf(row))?.id,
      })),
    ]
    requireThat(new Set(rows.map((row) => row.id)).size === rows.length, 'invalid_mcp_config')
    previous = rows
    return rows
  }
  const changed: Listener = (scope, project, removed) => {
    if (scope === 'project' && project !== identity) return
    files[scope].reload()
    const old = previous
    if (old) {
      for (const row of removed) invalidate(row, true)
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
            invalidate(row, false)
        }
      }
    }
    notify()
  }
  const listeners = subscribers.get(data) ?? new Set<Listener>()
  subscribers.set(data, listeners)
  listeners.add(changed)
  function write(scope: McpScope, next: McpBinding[]) {
    const before = files[scope].list()
    files[scope].write(next, list)
    const removed = before.filter((row) => !next.some((entry) => entry.id === row.id))
    for (const listener of listeners) listener(scope, identity, removed)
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
    const next = [...files[scope].list()]
    for (const { config, replaceId, otherScopeId } of items) {
      const collision = conflicts(scope, config, rows)
      requireThat(collision.otherScopeId === otherScopeId, 'stale_mcp')
      if (replaceId) requireThat(collision.conflictId === replaceId, 'stale_mcp')
      else requireThat(!collision.conflictId || collision.conflictId === editId, 'duplicate_mcp_server')
      const original = replaceId ?? editId
      const index = original ? next.findIndex((row) => row.id === original) : next.length
      requireThat(index >= 0, 'stale_mcp')
      // Rotating the id prevents an old window or saved credential from following an edit.
      next[index] = { id: id(), config: structuredClone(config) }
    }
    write(scope, next)
  }
  return {
    list,
    conflicts,
    apply,
    remove(row: McpEntry) {
      write(
        row.scope,
        files[row.scope].list().filter((x) => x.id !== row.id),
      )
    },
    close() {
      listeners.delete(changed)
      if (!listeners.size) subscribers.delete(data)
    },
  }
}
