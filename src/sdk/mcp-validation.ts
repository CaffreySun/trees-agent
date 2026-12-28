import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { requireThat } from '../core/ledger.ts'
import { mcpEndpoint, mcpName, sensitiveArgument } from '../policy/mcp.ts'
import type { McpChange, McpOAuthRequest } from '../protocol/mcp.ts'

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
  legacySse: z.literal(true).optional(),
})
export const configSchema = z.discriminatedUnion('transport', [local, remote])
const scope = z.enum(['project', 'global'])
const id = z.uuidv4()
const confirmed = z.literal(true)
const revision = z.string().min(1).max(128)
const target = { id, confirmed, revision }
const definition = { config: configSchema, otherScopeId: id.optional() }
const secret = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[^\0\r\n]+$/)
const passphrase = z.string().min(1).max(1024)
const permission = z.enum(['ask', 'allow', 'deny', 'ask-write'])
const key = visible.min(1).max(128)
export const policySchema = z.strictObject({
  default: permission,
  tools: z.record(key, permission),
  readOnly: z.array(key).max(256),
})
const connect = {
  kind: z.enum(['test', 'enable']),
  id,
  confirmed,
  revision: revision.optional(),
  token: z
    .string()
    .max(8192)
    .regex(/^[\w.~+/-]+=*$/)
    .optional(),
  secrets: z.record(key, secret).optional(),
}
const temporary = { remember: z.literal(false).optional() }
const remember = { remember: z.literal(true), passphrase }
const change = z.union([
  z.strictObject({ kind: z.literal('add'), confirmed, scope: scope.optional(), ...definition }),
  z.strictObject({ kind: z.literal('edit'), id, confirmed, ...definition }),
  z.strictObject({
    kind: z.literal('import'),
    scope,
    confirmed,
    items: z
      .array(z.strictObject({ ...definition, replaceId: id.optional() }))
      .min(1)
      .max(16),
  }),
  z.strictObject({ ...connect, ...temporary }),
  z.strictObject({ ...connect, ...remember }),
  z.strictObject({ kind: z.enum(['disable', 'remove']), id, confirmed, revision: revision.optional() }),
  z.strictObject({ kind: z.literal('policy'), ...target, policy: policySchema }),
  z.strictObject({ kind: z.enum(['refresh', 'logout', 'forget']), ...target }),
  z.strictObject({ kind: z.literal('unlock'), ...target, passphrase }),
  z.strictObject({ kind: z.literal('cancelOAuth'), id, flowId: id, confirmed }),
])
const authorization = {
  ...target,
  flowId: id,
  clientId: visible.min(1).max(2048).optional(),
  clientSecret: secret.optional(),
  issuer: z.string().refine(mcpEndpoint).optional(),
  scopes: z.array(visible.min(1).max(256)).max(64).optional(),
}
const oauth = z
  .union([
    z.strictObject({ ...authorization, ...temporary }),
    z.strictObject({ ...authorization, ...remember }),
  ])
  .refine((value) => !value.clientSecret || (value.clientId && value.issuer))

const args = z.record(visible.min(1).max(256), z.string().max(8192))
const uri = visible.min(1).max(8192)
const selection = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('resource'), uri }),
  z.strictObject({ kind: z.literal('template'), uriTemplate: uri, arguments: args }),
  z.strictObject({ kind: z.literal('prompt'), name: visible.min(1).max(256), arguments: args }),
])
export const contentRequest = z.strictObject({
  ...target,
  sessionId: id,
  branch: id,
  requestId: id,
  selection,
})
export const cancelRequest = z.strictObject({ id, requestId: id })
export const importRequest = z.strictObject({
  scope,
  text: z
    .string()
    .min(1)
    .max(1024 * 1024),
})
export const exportRequest = z.strictObject({
  format: z.enum(['claude', 'vscode', 'codex']),
  ids: z.array(id).min(1).max(32),
})

export function checked<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body)
  requireThat(result.success, 'invalid_mcp_config')
  return result.data
}
export const checkedAction = (body: unknown): McpChange => checked(change, body)
export const checkedOAuth = (body: unknown): McpOAuthRequest => checked(oauth, body)
