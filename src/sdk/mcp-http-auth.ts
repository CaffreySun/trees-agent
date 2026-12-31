import { requireThat, TreesError } from '../core/ledger.ts'
import { mcpHeaderName } from '../policy/mcp.ts'
import type { McpHttpOptions } from './mcp-runtime.ts'

export function validToken(value: string) {
  requireThat(
    typeof value === 'string' && value.length <= 8192 && /^[\w.~+/-]+=*$/.test(value),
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
      const headers: Record<string, string> = { ...fields }
      if (token) headers.Authorization = 'Bearer ' + token
      else if (basic) headers.Authorization = basic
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
