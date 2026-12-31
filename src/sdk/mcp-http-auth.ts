import { requireThat, TreesError } from '../core/ledger.ts'
import { mcpHeaderName } from '../policy/mcp.ts'
import type { McpHttpOptions } from './mcp-runtime.ts'

// The token is a user-supplied Bearer token. Only reject what would break a
// request header: control characters and lone surrogates.
export function validToken(value: string) {
  requireThat(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 8192 &&
      value.isWellFormed() &&
      !/[\p{Cc}\p{Cf}]/u.test(value),
    'mcp_auth_failed',
  )
  return value
}

export function validHeaders(fields: Record<string, string>) {
  const used = new Set<string>()
  for (const [key, value] of Object.entries(fields)) {
    const name = key.toLowerCase()
    requireThat(mcpHeaderName(key) && !used.has(name), 'invalid_mcp_config')
    requireThat(
      typeof value === 'string' &&
        value.length <= 8192 &&
        /^[ -~]+$/.test(value) &&
        value === value.trim(),
      'mcp_auth_failed',
    )
    used.add(name)
  }
  return fields
}

export function httpAuth(options: McpHttpOptions = {}, basic?: string) {
  const { getToken, verify } = options
  requireThat(!(getToken && options.token !== undefined), 'invalid_mcp_config')
  const fields = validHeaders({ ...options.headers })
  const explicit = Object.keys(fields).some((key) => key.toLowerCase() === 'authorization')
  let token = options.token === undefined ? undefined : validToken(options.token)
  return {
    async headers(signal: AbortSignal) {
      signal.throwIfAborted()
      verify?.()
      if (getToken) {
        try {
          token = validToken(await getToken(signal))
        } catch (error) {
          if (error instanceof TreesError) throw error
          throw new TreesError('mcp_auth_failed')
        }
        signal.throwIfAborted()
        verify?.()
      }
      // User headers are forwarded as written, including their own
      // Authorization value. Bearer and URL credentials only fill the gap.
      const headers: Record<string, string> = { ...fields }
      if (!explicit) {
        if (token) headers.Authorization = 'Bearer ' + token
        else if (basic) headers.Authorization = basic
      }
      return headers
    },
    verify(signal: AbortSignal) {
      signal.throwIfAborted()
      verify?.()
    },
    clear() {
      token = undefined
      for (const key of Object.keys(fields)) delete fields[key]
    },
  }
}
