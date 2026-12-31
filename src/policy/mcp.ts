import type { McpConfig, McpReference } from '../protocol/mcp.ts'
import { modelEndpoint } from './local-models.ts'

export function unsafeMcpKey(key: string) {
  return /^(?:__proto__|prototype|constructor)$/i.test(key)
}

export function mcpEndpoint(value: string): boolean {
  // Parsing a URL drops empty userinfo and normalizes extra slashes.
  return (
    value.length <= 2048 &&
    /^https?:\/\/[^/@]+(?:\/|$)/i.test(value) &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value) &&
    !value.includes('${') &&
    !sensitiveArgument(value) &&
    !!modelEndpoint(value)
  )
}

export function mcpName(value: string): boolean {
  return (
    value === value.trim() &&
    !unsafeMcpKey(value) &&
    !sensitiveArgument(value) &&
    !/\p{Default_Ignorable_Code_Point}/u.test(value) &&
    /^[\p{L}\p{N}_. -]{1,48}$/u.test(value.normalize())
  )
}

export function mcpNameKey(value: string): string {
  return value.normalize().toLowerCase()
}

// Match whole credential names or suffixes, not filenames or token counts.
// Check the original spelling too so mixed case never hides a known name.
const credentialName =
  /(?:^|[.-])(?:auth|authorization|cookie|bearer|(?:access-?)?token|(?:client-?)?secret|(?:api|private|secret|(?:secret-?)?access)-?key|pass-?(?:word|phrase|wd)|pwd)$/i

function credentialOption(name: string) {
  const key = name.replaceAll('_', '-')
  return credentialName.test(key) || credentialName.test(key.replace(/([a-z0-9])([A-Z])/g, '$1-$2'))
}

// A standalone flag can put its value in the next argv entry. Reject the
// definition itself before storing, previewing or exporting either entry.
export function sensitiveArgument(value: string): boolean {
  for (const [, flag] of value.matchAll(/(?:^|[\s"'=])--?([\w.-]+)(?=$|[\s"'=:])/g)) {
    if (/^key$/i.test(flag) || credentialOption(flag)) return true
  }
  for (const [, key] of value.matchAll(/(?:^|[^\w.-])([\w.-]+)(?=["']?\s*[:=])/g)) {
    if (credentialOption(key)) return true
  }
  return (
    /(?:^|[\s"'=])authorization(?:$|\s)|\bbearer\s+\S|:\/\/[^\s/]*@/i.test(value) ||
    /\b(?:gh[pousr]_[\w]{16,}|github_pat_[\w]{16,}|sk-[\w-]{16,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/.test(
      value,
    )
  )
}

// These checks also run in the browser. Do not consult the host's environment
// or filesystem when deciding whether a definition can be saved.
export function mcpRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return (prototype === Object.prototype || prototype === null) && !Object.keys(value).some(unsafeMcpKey)
}

function only(row: Record<string, unknown>, keys: string[]) {
  return Object.keys(row).every((key) => keys.includes(key))
}

function plain(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= limit &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) &&
    !value.includes('${') &&
    !sensitiveArgument(value)
  )
}

function absolute(path: string) {
  return /^(?:\/(?![\\/])|[a-z]:[\\/])/i.test(path)
}

function relativeCommand(command: string) {
  if (!command || command.startsWith('-') || /^[\\/]/.test(command)) return false
  // Drive-relative paths such as C:foo depend on the current drive.
  if (/^[a-z]:/i.test(command)) return false
  if (/[\\/]/.test(command)) return true
  return /^[\w][\w.+-]*$/.test(command)
}

export function mcpCwd(value: unknown): value is string {
  return plain(value, 2048) && value.trim() === value && absolute(value)
}

function variable(key: unknown): key is string {
  return typeof key === 'string' && /^[A-Za-z_][A-Za-z_0-9]{0,127}$/.test(key) && !unsafeMcpKey(key)
}

// The child can receive application data. It cannot change how Trees locates
// programs, set loader hooks, or opt back into a user's profile and npm config.
export function mcpEnvKey(key: string) {
  if (/^NODE_ENV$/i.test(key)) return true
  return (
    variable(key) &&
    !/^(?:path|pathext|systemroot|windir|systemdrive|comspec|shell|home|userprofile|homedrive|homepath|logonserver|username|userdomain|appdata|localappdata|tmpdir|tmp|temp|bash_env|env|ifs|cdpath|psmodulepath|pythonpath|pythonhome|pythonstartup|rubyopt|rubylib|perl5opt|perl5lib|java_tool_options|jdk_java_options|_java_options)$/i.test(
      key,
    ) &&
    !/^(?:node_|npm_|npx_|ld_|dyld_|electron_|xdg_)/i.test(key)
  )
}

export function mcpHeaderName(key: string): boolean {
  if (!/^[a-z0-9][a-z0-9_-]{0,126}$/i.test(key) || unsafeMcpKey(key)) return false
  // Keep the original spelling on the wire, but account for intermediaries
  // that treat an underscore as a dash when checking reserved headers.
  const name = key.replaceAll('_', '-')
  return (
    !/^(?:authorization|accept|accept-encoding|host|connection|content-length|content-type|cookie|transfer-encoding|upgrade|te|trailer|expect|keep-alive|origin|referer|forwarded|last-event-id|set-cookie|via)$/i.test(
      name,
    ) && !/^(?:mcp-|proxy-|sec-|access-control-|x-forwarded-)/i.test(name)
  )
}

export function sensitiveMcpField(key: string) {
  return /token|secret|auth|password|passphrase|passwd|cookie|credential|signature|session|private[-_]?key|api[-_]?key|access[-_]?key|(?:^|[-_])(?:key|pat|pwd|pass)(?:$|[-_])/i.test(
    key,
  )
}

function reference(value: unknown): value is McpReference {
  return (
    mcpRecord(value) &&
    ((value.kind === 'secret' && only(value, ['kind'])) ||
      (value.kind === 'env' && only(value, ['kind', 'name']) && variable(value.name)))
  )
}

function fields(input: unknown, http: boolean) {
  if (input === undefined) return true
  if (!mcpRecord(input)) return false
  const keys = Object.keys(input)
  if (keys.length > 32 || new Set(keys.map((k) => k.toLowerCase())).size !== keys.length) return false
  return keys.every((key) => {
    if (!(http ? mcpHeaderName(key) : mcpEnvKey(key))) return false
    const field = input[key]
    return (
      reference(field) ||
      (mcpRecord(field) &&
        only(field, ['kind', 'value']) &&
        field.kind === 'literal' &&
        !sensitiveMcpField(key) &&
        plain(field.value, 2048) &&
        (!http || (/^[ -~]+$/.test(field.value) && field.value.trim() === field.value)))
    )
  })
}

export function mcpNpx(command: string) {
  return /(?:^|[\\/])npx(?:\.cmd)?$/i.test(command)
}

// Parse a public registry package and optional version for plugin packages.
// MCP definitions pass their command and arguments directly to the server.
export function mcpNpxPackage(args: string[]) {
  let index = args[0] === '-y' || args[0] === '--yes' ? 1 : 0
  if (args[index] === '--') index++
  const spec = args[index]
  if (!spec || spec.length > 256) return
  const match = /^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)(?:@[a-z0-9][\w.+-]*)?$/.exec(spec)
  if (match && !match[1].endsWith('.') && !match[1].includes('./') && !/\.(?:tgz|tar\.gz)$/i.test(spec))
    return { spec, name: match[1], args: args.slice(index + 1) }
}

export function isMcpConfig(value: unknown): value is McpConfig {
  if (!mcpRecord(value) || typeof value.name !== 'string' || !mcpName(value.name)) return false
  if (value.transport === 'http') {
    return (
      only(value, ['name', 'transport', 'url', 'legacySse', 'headers', 'bearer']) &&
      typeof value.url === 'string' &&
      mcpEndpoint(value.url) &&
      (value.legacySse === undefined || value.legacySse === true) &&
      (value.bearer === undefined || reference(value.bearer)) &&
      fields(value.headers, true)
    )
  }
  const { command, args, cwd, env } = value
  return (
    value.transport === 'stdio' &&
    only(value, ['name', 'transport', 'command', 'args', 'cwd', 'env']) &&
    plain(command, 1024) &&
    command.trim() === command &&
    (absolute(command) || relativeCommand(command)) &&
    Array.isArray(args) &&
    args.length <= 64 &&
    Array.from(args).every((arg) => plain(arg, 2048)) &&
    (cwd === undefined || mcpCwd(cwd)) &&
    fields(env, false)
  )
}
