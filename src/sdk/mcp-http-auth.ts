import { requireThat, TreesError } from '../core/ledger.ts'
import type { McpHttpOptions } from './mcp-runtime.ts'

export function validToken(value: string) {
  requireThat(
    typeof value === 'string' && value.length <= 8192 && /^[\w.~+/-]+=*$/.test(value),
    'mcp_auth_failed',
  )
  return value
}

// Reject rather than rewrite replies, including object keys, cursors and
// references. A rewritten identifier could select a different resource.
export function echoGuard() {
  const values = new Set<string>()
  return {
    add(value?: string) {
      if (!value) return
      values.add(JSON.stringify(value).slice(1, -1))
      values.add(encodeURIComponent(value))
      values.add(Buffer.from(value).toString('base64'))
      values.add(Buffer.from(value).toString('base64url'))
      requireThat(values.size <= 2048, 'mcp_limit')
    },
    check(message: unknown) {
      if (!values.size) return
      const body = JSON.stringify(message)
      for (const secret of values) requireThat(!body.includes(secret), 'mcp_invalid_response')
    },
    clear() {
      values.clear()
    },
  }
}

const reserved =
  /^(?:mcp-|proxy-|sec-|access-control-|x-forwarded-|(?:accept|accept-encoding|authorization|connection|content-length|content-type|cookie|expect|forwarded|host|keep-alive|origin|referer|te|trailer|transfer-encoding|upgrade|via)$)/i

export function validHeaders(fields: Record<string, string>) {
  const used = new Set<string>()
  for (const [key, value] of Object.entries(fields)) {
    const name = key.toLowerCase()
    requireThat(
      /^[a-z0-9][a-z0-9_-]{0,126}$/i.test(key) && !reserved.test(key) && !used.has(name),
      'invalid_mcp_config',
    )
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

export function httpAuth(options: McpHttpOptions = {}) {
  const { getToken, checkEcho, verify } = options
  requireThat(!(getToken && options.token !== undefined), 'invalid_mcp_config')
  const fields = validHeaders({ ...options.headers })
  const echo = echoGuard()
  if (!checkEcho) for (const value of Object.values(fields)) echo.add(value)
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
      if (token) echo.add(token)
      const headers: Record<string, string> = { ...fields }
      if (token) headers.Authorization = 'Bearer ' + token
      return headers
    },
    verify(signal: AbortSignal) {
      signal.throwIfAborted()
      verify?.()
    },
    secret: echo.add,
    check(message: unknown) {
      echo.check(message)
      checkEcho?.(message)
    },
    clear() {
      token = undefined
      for (const key of Object.keys(fields)) delete fields[key]
      echo.clear()
    },
  }
}
