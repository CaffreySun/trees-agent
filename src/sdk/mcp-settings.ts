import { lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { id, requireThat, TreesError } from '../core/ledger.ts'
import { mcpEndpoint, mcpName, mcpNameKey, sensitiveArgument } from '../policy/mcp.ts'
import type { McpAction, McpConfig } from '../protocol/mcp.ts'
import { readRegular, replacePrivateFile } from './regular-file.ts'

const name = z.string().refine(mcpName)
const visible = z.string().regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]*$/u)
const argument = visible.refine((text) => !sensitiveArgument(text))
const local = z.strictObject({
  name,
  transport: z.literal('stdio'),
  command: argument
    .min(1)
    .max(1024)
    .refine((text) => text === text.trim() && (isAbsolute(text) || /^[\w][\w.+-]*$/.test(text))),
  args: z.array(argument.max(2048)).max(64),
})
const remote = z.strictObject({
  name,
  transport: z.literal('http'),
  url: z.string().refine(mcpEndpoint),
})
const config = z.discriminatedUnion('transport', [local, remote])
const saved = z.strictObject({ id: z.uuidv4(), config })
const limit = 16
const settings = z.array(saved).max(limit)
const confirmed = z.literal(true)
const action = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add'), confirmed, config }),
  z.strictObject({
    kind: z.enum(['test', 'enable']),
    confirmed,
    id: z.uuidv4(),
    token: z
      .string()
      .max(8192)
      .regex(/^[\w.~+/-]+=*$/)
      .optional(),
  }),
  z.strictObject({ kind: z.enum(['disable', 'remove']), confirmed, id: z.uuidv4() }),
])
export function checkedAction(body: unknown): McpAction {
  const result = action.safeParse(body)
  requireThat(result.success, 'invalid_mcp_config')
  return result.data
}

// Only manually registered targets live here. Never read a server manifest from the workspace.
// Reopening the same path after directory replacement gives it a different identity.
export function mcpSettings(data: string, identity: string, check: () => void) {
  const path = join(data, 'mcp-' + identity + '.json')
  const maxBytes = 1024 * 1024
  let snapshot: string | undefined
  let rows: z.infer<typeof settings> | undefined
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
  // A different host may have removed the target while this instance waited
  // for approval. Never reuse a decision for a different file snapshot.
  function unchanged() {
    requireThat(snapshot === read(), 'settings_changed')
  }
  function list() {
    if (rows) {
      unchanged()
      return rows
    }
    // A damaged MCP file must not prevent opening and using the rest of the project.
    snapshot = read()
    try {
      const parsed = settings.parse(JSON.parse(snapshot))
      if (
        new Set(parsed.map((x) => x.id)).size !== parsed.length ||
        new Set(parsed.map((x) => mcpNameKey(x.config.name))).size !== parsed.length
      )
        throw new TreesError('invalid_mcp_config')
      rows = parsed
      return rows
    } catch {
      throw new TreesError('invalid_mcp_config')
    }
  }
  function write(next: z.infer<typeof settings>) {
    const text = JSON.stringify(next)
    requireThat(Buffer.byteLength(text) < maxBytes, 'mcp_limit')
    replacePrivateFile(path, text, unchanged)
    snapshot = text + '\n'
    rows = next
  }
  return {
    list,
    add(config: McpConfig) {
      const current = list()
      requireThat(current.length < limit, 'mcp_limit')
      requireThat(
        !current.some((x) => mcpNameKey(x.config.name) === mcpNameKey(config.name)),
        'duplicate_mcp_server',
      )
      write([...current, { id: id(), config }])
    },
    remove(server: string) {
      write(list().filter((x) => x.id !== server))
    },
  }
}
