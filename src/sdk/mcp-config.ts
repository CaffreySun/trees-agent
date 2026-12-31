import { parse, stringify } from 'smol-toml'
// esbuild needs static ESM imports. The JSONC package's Node entry uses a UMD loader.
import { getNodeValue, type Node, type ParseError, parseTree } from '#mcp-jsonc'
import { requireThat, TreesError } from '../core/ledger.ts'
import {
  isMcpConfig,
  mcpName,
  mcpNameKey,
  mcpRecord,
  sensitiveArgument,
  unsafeMcpKey,
} from '../policy/mcp.ts'
import type {
  McpConfig,
  McpFields,
  McpFormat,
  McpImportIssue,
  McpImportItem,
  McpImportPreview,
  McpReference,
} from '../protocol/mcp.ts'

const invalid = 'invalid_mcp_config'
const limit = 1024 * 1024

// Reject duplicate properties before materializing a map. In particular, two
// servers named identically must not silently turn into the last definition.
function jsonServers(text: string) {
  const errors: ParseError[] = []
  const root = parseTree(text, errors, { allowTrailingComma: true })
  requireThat(!errors.length && root?.type === 'object', invalid)
  const roots =
    root.children?.filter((n) => ['servers', 'mcpServers'].includes(n.children?.[0].value)) ?? []
  const [key, servers] = roots[0]?.children ?? []
  requireThat(roots.length === 1 && servers?.type === 'object', invalid)
  function check(node: Node, depth: number) {
    requireThat(depth <= 32, invalid)
    if (node.type === 'object') {
      const keys = new Set<string>()
      for (const prop of node.children ?? []) {
        const name = prop.children?.[0].value
        requireThat(
          typeof name === 'string' && !unsafeMcpKey(name) && (node === servers || !keys.has(name)),
          invalid,
        )
        keys.add(name)
      }
    }
    for (const child of node.children ?? []) check(child, depth + 1)
  }
  check(root, 0)
  const entries: [string, unknown][] = (servers.children ?? []).map((prop) => {
    const [name, value] = prop.children ?? []
    return [name.value, getNodeValue(value)]
  })
  return { format: key.value === 'servers' ? ('vscode' as const) : ('claude' as const), entries }
}

function tomlServers(text: string) {
  const root = parse(text, { unsafeKeyBehaviour: 'throw', maxDepth: 16 })
  function check(node: unknown, depth: number) {
    requireThat(depth <= 16, invalid)
    if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        requireThat(!unsafeMcpKey(key), invalid)
        check(value, depth + 1)
      }
    }
  }
  check(root, 0)
  const servers = root.mcp_servers
  requireThat(mcpRecord(servers), invalid)
  return { format: 'codex' as const, entries: Object.entries(servers) }
}

// A reference is data only. Never read a process variable, .env, workspace
// setting, input default or helper command while parsing the imported text.
const substitution = /\$\{/
const variable = /^\$\{(?:env:)?([A-Za-z_][A-Za-z_0-9]*)\}$/
const prompt = /^\$\{input:[^{}\s]+\}$/
const slot = /^TREES_MCP_SECRET_[1-9]\d*$/

function entry(name: string, row: unknown, format: McpFormat): McpImportItem {
  const issues: McpImportIssue[] = []
  const item: McpImportItem = { issues }
  if (mcpName(name)) item.name = name
  if (!item.name || !mcpRecord(row)) return { ...item, issues: [{ code: 'invalid' }] }
  let blocked = false
  function issue(code: McpImportIssue['code'], field: string, block = false) {
    blocked ||= block
    // Do not echo malformed keys or any source values in diagnostics.
    const safe =
      /^[a-zA-Z_][\w.-]{0,127}$/.test(field) &&
      (!sensitiveArgument(field) || field.toLowerCase() === 'authorization')
        ? field
        : undefined
    if (issues.length < 64 && !issues.some((x) => x.code === code && x.field === safe))
      issues.push({ code, ...(safe && { field: safe }) })
  }
  const local = row.command !== undefined
  const codex = format === 'codex'
  const keys = local
    ? ['command', 'args', 'cwd', 'env', ...(codex ? ['env_vars'] : [])]
    : ['url', ...(codex ? ['http_headers', 'env_http_headers', 'bearer_token_env_var'] : ['headers'])]
  const type = row.type === undefined ? (local ? 'stdio' : 'http') : row.type
  const http = type === 'http' || (!codex && (type === 'sse' || type === 'streamable-http'))
  if (local ? type !== 'stdio' : !http) issue('unsupported', 'type', true)
  for (const key of Object.keys(row)) {
    if (key === 'type' || keys.includes(key)) continue
    const ambiguous = [
      'command',
      'url',
      'args',
      'cwd',
      'env',
      'env_vars',
      'headers',
      'http_headers',
      'env_http_headers',
      'bearer_token_env_var',
      'transport',
      'serverUrl',
      'environment_id',
    ].includes(key)
    issue('unsupported', key, ambiguous)
  }
  const fields: McpFields = Object.create(null)
  let bearer: McpReference | undefined
  function secret(field: string): McpReference {
    issue('secret', field)
    return { kind: 'secret' }
  }
  function fromEnv(field: string, source: string): McpReference {
    if (slot.test(source)) return secret(field)
    issue('variable', field)
    return { kind: 'env', name: source }
  }
  function value(field: string, text: string): McpFields[string] {
    const ref = variable.exec(text)
    if (ref) return fromEnv(field, ref[1])
    if (prompt.test(text)) return secret(field)
    if (substitution.test(text)) issue('variable', field, true)
    return { kind: 'literal', value: text }
  }
  const seen = new Set<string>()
  function add(field: string, input: unknown, source = false) {
    const key = field.toLowerCase()
    if (seen.has(key)) return issue('duplicate', field, true)
    seen.add(key)
    if (
      typeof input !== 'string' ||
      input.length > 8192 ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(input)
    )
      return issue('invalid', field, true)
    if (!local && key === 'authorization' && !source) {
      // Keep other schemes and literal values in the header as written. Only
      // a Bearer placeholder becomes the bearer field, so round-tripping our
      // own exports still restores the same definition.
      const match = /^Bearer +(.+)$/i.exec(input)
      if (match && (variable.test(match[1]) || prompt.test(match[1]))) {
        bearer = value(field, match[1])
        return
      }
    }
    fields[field] = source ? fromEnv(field, input) : value(field, input)
  }
  function addMap(field: string, input: unknown, source = false) {
    if (input === undefined) return
    if (!mcpRecord(input) || Object.keys(input).length > 32) return issue('invalid', field, true)
    for (const [name, value] of Object.entries(input)) add(name, value, source)
  }
  let config: unknown
  if (local) {
    addMap('env', row.env)
    if (codex && row.env_vars !== undefined) {
      if (!Array.isArray(row.env_vars) || row.env_vars.length > 32) issue('invalid', 'env_vars', true)
      else
        for (const entry of row.env_vars) {
          if (typeof entry === 'string') add(entry, entry, true)
          else if (mcpRecord(entry) && entry.source === 'local' && typeof entry.name === 'string')
            add(entry.name, entry.name, true)
          else issue('unsupported', 'env_vars', true)
        }
    }
    const { command, cwd } = row
    const args = row.args === undefined ? [] : row.args
    for (const [field, input] of [
      ['command', command],
      ['cwd', cwd],
      ['args', args],
    ] as const) {
      if (
        (Array.isArray(input) ? input : [input]).some(
          (v) => typeof v === 'string' && substitution.test(v),
        )
      )
        issue('variable', field, true)
    }
    config = {
      name,
      transport: 'stdio',
      command,
      args,
      ...(cwd !== undefined && { cwd }),
      ...(Object.keys(fields).length && { env: fields }),
    }
  } else {
    if (codex) addMap('http_headers', row.http_headers)
    else addMap('headers', row.headers)
    if (codex) {
      addMap('env_http_headers', row.env_http_headers, true)
      const source = row.bearer_token_env_var
      if (source !== undefined) {
        if (seen.has('authorization')) issue('duplicate', 'Authorization', true)
        else if (typeof source === 'string') bearer = fromEnv('bearer_token_env_var', source)
        else issue('invalid', 'bearer_token_env_var', true)
      }
    }
    if (typeof row.url === 'string' && substitution.test(row.url)) issue('variable', 'url', true)
    config = {
      name,
      transport: 'http',
      url: row.url,
      ...(type === 'sse' && { legacySse: true }),
      ...(Object.keys(fields).length && { headers: fields }),
      ...(bearer && { bearer }),
    }
  }
  if (!blocked) {
    if (isMcpConfig(config)) item.config = config
    else issues.push({ code: 'invalid' })
  }
  return item
}

export function parseMcpImport(text: string): McpImportPreview {
  try {
    requireThat(typeof text === 'string' && Buffer.byteLength(text) <= limit, invalid)
    const trimmed = text.trimStart()
    const { format, entries } = /^[{/]/.test(trimmed) ? jsonServers(trimmed) : tomlServers(trimmed)
    requireThat(entries.length > 0 && entries.length <= 128, invalid)
    const names = new Map<string, McpImportItem>()
    const items = entries.map(([name, row]) => {
      const item = entry(name, row, format)
      const key = mcpNameKey(name)
      const previous = names.get(key)
      if (previous) {
        for (const match of [previous, item]) {
          delete match.config
          if (!match.issues.some((i) => i.code === 'duplicate')) match.issues.push({ code: 'duplicate' })
        }
      }
      names.set(key, item)
      return item
    })
    return { format, items }
  } catch {
    // Both parsers may include the source line in syntax errors.
    throw new TreesError(invalid)
  }
}

export function exportMcpConfigs(configs: McpConfig[], format: McpFormat): string {
  requireThat(
    ['claude', 'vscode', 'codex'].includes(format) && configs.length > 0 && configs.length <= 128,
    invalid,
  )
  const codex = format === 'codex'
  const servers: Record<string, unknown> = Object.create(null)
  const names = new Set<string>()
  const inputs: { type: string; id: string; description: string; password: boolean }[] = []
  let count = 0
  function source(ref: McpReference) {
    if (ref.kind === 'literal') return ref.value
    return ref.kind === 'secret' ? 'TREES_MCP_SECRET_' + ++count : ref.name
  }
  function render(field: McpFields[string]) {
    if (field.kind === 'literal') return field.value
    if (format === 'vscode' && field.kind === 'secret') {
      const id = source(field)
      inputs.push({ type: 'promptString', id, description: id, password: true })
      return '${input:' + id + '}'
    }
    return (format === 'vscode' ? '${env:' : '${') + source(field) + '}'
  }
  for (const config of configs) {
    requireThat(isMcpConfig(config), invalid)
    const key = mcpNameKey(config.name)
    requireThat(!names.has(key), 'duplicate_mcp_server')
    names.add(key)
    const row: Record<string, unknown> = {}
    servers[config.name] = row
    if (config.transport === 'stdio') {
      const { command, args, cwd, env } = config
      if (format === 'vscode') row.type = 'stdio'
      row.command = command
      row.args = args
      if (cwd !== undefined) row.cwd = cwd
      const vars: string[] = []
      const values: Record<string, string> = Object.create(null)
      for (const [name, ref] of Object.entries(env ?? {})) {
        if (codex && ref.kind !== 'literal') {
          // Codex forwards an environment variable under its original name.
          // It does not expand references inside an env string.
          requireThat(
            ref.kind === 'secret' || (ref.kind === 'env' && ref.name === name),
            'mcp_unsupported_content',
          )
          vars.push(name)
        } else values[name] = render(ref)
      }
      if (vars.length) row.env_vars = vars
      if (Object.keys(values).length) row.env = values
    } else {
      const { url, legacySse, bearer, headers } = config
      requireThat(!codex || !legacySse, 'mcp_unsupported_content')
      if (!codex) row.type = legacySse ? 'sse' : 'http'
      row.url = url
      const plain: Record<string, string> = Object.create(null)
      const refs: Record<string, string> = Object.create(null)
      if (bearer) {
        if (codex && bearer.kind !== 'literal') row.bearer_token_env_var = source(bearer)
        else plain.Authorization = 'Bearer ' + render(bearer)
      }
      for (const [name, ref] of Object.entries(headers ?? {})) {
        if (codex && ref.kind !== 'literal') refs[name] = source(ref)
        else plain[name] = render(ref)
      }
      if (Object.keys(plain).length) row[codex ? 'http_headers' : 'headers'] = plain
      if (Object.keys(refs).length) row.env_http_headers = refs
    }
  }
  const text = codex
    ? stringify({ mcp_servers: servers })
    : JSON.stringify(
        format === 'claude' ? { mcpServers: servers } : { servers, ...(inputs.length && { inputs }) },
        null,
        2,
      )
  requireThat(Buffer.byteLength(text) <= limit, 'mcp_limit')
  return text
}
