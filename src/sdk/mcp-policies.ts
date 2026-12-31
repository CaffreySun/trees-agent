import { statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { fingerprint, requireThat, TreesError } from '../core/ledger.ts'
import type { McpPolicy } from '../protocol/mcp.ts'
import type { McpClient } from './mcp-client.ts'
import type { McpBinding } from './mcp-runtime.ts'
import { permissionFor } from './mcp-tools.ts'
import { policySchema } from './mcp-validation.ts'
import { readRegular, replacePrivateFile } from './regular-file.ts'

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const entries = z
  .array(
    z.strictObject({
      id: z.uuidv4(),
      target: hash,
      policy: policySchema,
      tools: z.record(z.string(), hash),
    }),
  )
  .max(32)
const maxBytes = 4 * 1024 * 1024
export const defaultPolicy = (): McpPolicy => ({ default: 'ask', tools: {}, readOnly: [] })

// Grants live outside reusable definitions. Persist only fingerprints, never schemas,
// descriptions, arguments, credentials or results received from an external server.
export function mcpPolicies(data: string, identity: string, check: () => void) {
  const path = join(data, 'tool-policies-' + identity + '.json')
  let snapshot: string | undefined
  let cached: z.infer<typeof entries> | undefined
  function read() {
    check()
    try {
      return statSync(path, { throwIfNoEntry: false })
        ? new TextDecoder('utf-8', { fatal: true }).decode(readRegular(path, maxBytes, undefined, true))
        : '[]'
    } catch {
      throw new TreesError('invalid_mcp_config')
    }
  }
  function list() {
    const text = read()
    if (cached) {
      requireThat(snapshot === text, 'settings_changed')
      return cached
    }
    try {
      const parsed = entries.parse(JSON.parse(text))
      requireThat(new Set(parsed.map((x) => x.id)).size === parsed.length, 'invalid_mcp_config')
      cached = parsed
      snapshot = text
      return parsed
    } catch {
      throw new TreesError('invalid_mcp_config')
    }
  }
  function save(target: McpBinding, client: McpClient, policy: McpPolicy, active: McpBinding[]) {
    const rows = list().filter((x) => x.id !== target.id && active.some((item) => item.id === x.id))
    const next = [
      ...rows,
      {
        id: target.id,
        target: fingerprint([identity, target.id, target.config]),
        policy,
        tools: Object.fromEntries(client.tools.map(({ name }) => [name, client.toolFingerprint(name)])),
      },
    ]
    const text = JSON.stringify(next)
    requireThat(Buffer.byteLength(text) < maxBytes, 'mcp_limit')
    replacePrivateFile(path, text, list)
    snapshot = text + '\n'
    cached = next
  }
  function saved(target: McpBinding, policies = list()) {
    const row = policies.find((x) => x.id === target.id)
    if (row?.target === fingerprint([identity, target.id, target.config])) return row
  }
  function restore(target: McpBinding, client: McpClient, active: McpBinding[]) {
    const row = saved(target)
    if (!row) return defaultPolicy()
    const tools = client.tools
    // The summary omits output schemas, destructive hints and other protocol metadata.
    const same = new Set(
      tools.filter(({ name }) => row.tools[name] === client.toolFingerprint(name)).map((x) => x.name),
    )
    if (same.size === tools.length && same.size === Object.keys(row.tools).length) return row.policy

    // An allowed server default only covers tools the user could inspect when saving.
    const policy: McpPolicy = {
      default: row.policy.default,
      readOnly: row.policy.readOnly.filter((name) => same.has(name)),
      tools: Object.fromEntries(
        tools
          .map(({ name }) => {
            const previous = permissionFor(row.policy, name)
            return [name, same.has(name) || previous === 'deny' ? previous : 'ask']
          })
          .filter(([, mode]) => mode !== row.policy.default),
      ),
    }
    save(target, client, policy, active)
    return policy
  }
  return { check: list, save, saved, restore }
}
