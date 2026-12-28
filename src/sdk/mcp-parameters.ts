import { requireThat } from '../core/ledger.ts'
import { sensitiveArgument } from '../policy/mcp.ts'
import type { McpArgument } from '../protocol/mcp.ts'
import { invalid } from './mcp-transport.ts'

// Identifiers are compared and sent verbatim. Never repair an ambiguous name.
export function checkMcpName(name: string) {
  requireThat(
    name.length > 0 &&
      name.length <= 128 &&
      name === name.trim() &&
      !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(name),
    invalid,
  )
}

export function checkParameters(parameters: McpArgument[]) {
  requireThat(parameters.length <= 64, 'mcp_limit')
  const names = new Set<string>()
  for (const { name } of parameters) {
    checkMcpName(name)
    requireThat(!['__proto__', 'constructor', 'prototype'].includes(name) && !names.has(name), invalid)
    names.add(name)
  }
}

// Only accept user-supplied strings for parameters advertised by this server.
// The copy also excludes inherited properties and survives changes by the caller.
export function parameterValues(parameters: McpArgument[], input: Record<string, string>) {
  const error = 'mcp_invalid_arguments'
  requireThat(input && typeof input === 'object' && !Array.isArray(input), error)
  const values: Record<string, string> = Object.create(null)
  let bytes = 0
  for (const { name, required } of parameters) {
    if (!Object.hasOwn(input, name)) {
      requireThat(!required, error)
      continue
    }
    const value = input[name]
    requireThat(typeof value === 'string' && value.isWellFormed() && !value.includes('\0'), error)
    bytes += Buffer.byteLength(value)
    requireThat(bytes <= 8192, error)
    requireThat(!required || value.trim(), error)
    values[name] = value
  }
  requireThat(Object.keys(input).length === Object.keys(values).length, error)
  return values
}

// Treat URIs as opaque MCP identifiers. Never follow or reserialize them with URL.
export function checkResourceUri(uri: string, error = invalid) {
  requireThat(Buffer.byteLength(uri) <= 8192, 'mcp_limit')
  const url = URL.parse(uri)
  requireThat(
    url &&
      !url.username &&
      !url.password &&
      !/^(?:data|javascript|vbscript):/i.test(uri) &&
      !/[\s\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}<>"\\{}^|\x60]|%(?![\da-f]{2})/iu.test(
        uri,
      ) &&
      !sensitiveArgument(uri),
    error,
  )
}

function encoded(value: string, reserved: boolean, prefix: number) {
  if (prefix) {
    // Count a UTF-8 percent-encoded character as one, including continuation bytes.
    const characters = value.match(/%[\da-f]{2}(?:%[89ab][\da-f]){0,3}|./gisu)
    value = characters?.slice(0, prefix).join('') ?? ''
  }
  if (reserved) {
    return value.replace(/%[\da-fA-F]{2}|[^a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]/gu, (part) =>
      part.length === 3 ? part : encodeURIComponent(part),
    )
  }
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  )
}

// RFC 6570 string values. The SDK's UriTemplate.expand leaves multi-variable
// path values unescaped and treats the prefix modifier as part of the name.
export function resourceTemplate(source: string) {
  requireThat(Buffer.byteLength(source) <= 8192, 'mcp_limit')
  requireThat(
    /^[a-z][a-z0-9+.-]*:/i.test(source) &&
      !/[\s\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u.test(source),
    invalid,
  )
  const names = new Map<string, boolean>()
  let count = 0
  const parts = source.split(/(\{[^{}]*\})/u).map((part, index) => {
    if (index % 2 === 0) {
      requireThat(!/[{}]/u.test(part), invalid)
      return part.replace(/\P{ASCII}/gu, encodeURIComponent)
    }
    const operator = '+#./;?&'.includes(part[1]) ? part[1] : ''
    const variables = part
      .slice(1 + operator.length, -1)
      .split(',')
      .map((spec) => {
        requireThat(++count <= 64, 'mcp_limit')
        const match = /^((?:[\w.-]|%[\da-f]{2})+)(?:\*|:([1-9]\d{0,3}))?$/i.exec(spec)
        requireThat(match && !/(?:^\.|\.\.|\.$)/.test(match[1]), invalid)
        const name = match[1]
        names.set(name, names.get(name) || !['?', '&', ';', '#'].includes(operator))
        return { name, prefix: Number(match[2] ?? 0) }
      })
    return { operator, variables }
  })
  const parameters = Array.from(names, ([name, required]) => ({ name, required }))
  checkParameters(parameters)
  checkResourceUri(parts.map((part) => (typeof part === 'string' ? part : '1')).join(''))
  function expand(input: Record<string, string>) {
    const values = parameterValues(parameters, input)
    let uri = ''
    for (const part of parts) {
      if (typeof part === 'string') {
        uri += part
        continue
      }
      const { operator, variables } = part
      const fields = []
      for (const { name, prefix } of variables) {
        const value = values[name]
        if (value === undefined) continue
        const field = encoded(value, operator === '+' || operator === '#', prefix)
        if (operator === ';') fields.push(field ? name + '=' + field : name)
        else if (operator === '?' || operator === '&') fields.push(name + '=' + field)
        else fields.push(field)
      }
      if (!fields.length) continue
      const separator = operator === '?' ? '&' : ['/', '.', ';', '&'].includes(operator) ? operator : ','
      uri += (operator === '+' ? '' : operator) + fields.join(separator)
      requireThat(uri.length <= 8192, 'mcp_invalid_arguments')
    }
    checkResourceUri(uri, 'mcp_invalid_arguments')
    return uri
  }
  return { parameters, expand }
}
