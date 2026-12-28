import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { validateAuthorizationResponseIssuer } from '@modelcontextprotocol/client'
import { requireThat, TreesError } from '../core/ledger.ts'

const callback = '/oauth/callback'
const failed = 'mcp_oauth_failed'
const fresh = () => randomBytes(32).toString('base64url')

// Bind a new listener before registering a native client. Only the transaction
// holding this state, issuer and PKCE verifier may redeem the code.
export async function oauthCallback(
  metadata: { issuer: string; authorization_response_iss_parameter_supported?: boolean },
  signal: AbortSignal,
  start: (redirectUri: string, state: string) => Promise<void>,
) {
  const state = fresh()
  const result = Promise.withResolvers<{ authorizationCode: string; iss?: string }>()
  let host = ''
  let consumed = false
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Connection', 'close')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const nonce = fresh()
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; frame-ancestors 'none'; script-src 'nonce-${nonce}'`,
    )
    if (
      consumed ||
      signal.aborted ||
      req.method !== 'GET' ||
      req.headers.host !== host ||
      !req.url?.startsWith(callback + '?') ||
      req.url.includes('#')
    ) {
      res.writeHead(400).end()
      return
    }
    const params = new URLSearchParams(req.url.slice(callback.length + 1))
    const page = `<!doctype html><title>Trees</title><script nonce="${nonce}">history.replaceState(null, '', location.pathname)</script>请返回 Trees 查看结果。 Return to Trees to check the result.`
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    const states = params.getAll('state')
    const received = Buffer.from(states[0] ?? '')
    if (
      states.length !== 1 ||
      received.length !== state.length ||
      !timingSafeEqual(received, Buffer.from(state))
    ) {
      res.writeHead(400).end(page)
      return
    }
    consumed = true
    let answer: Awaited<typeof result.promise> | undefined
    try {
      const [iss] = params.getAll('iss')
      requireThat(params.getAll('iss').length <= 1, failed)
      validateAuthorizationResponseIssuer({
        iss,
        expectedIssuer: metadata.issuer,
        issParameterSupported: metadata.authorization_response_iss_parameter_supported === true,
      })
      const codes = params.getAll('code')
      requireThat(!params.has('error') && codes.length === 1 && /^[!-~]{1,4096}$/.test(codes[0]), failed)
      answer = { authorizationCode: codes[0], iss }
    } catch {
      // The remote error fields are untrusted and can contain secrets.
    }
    res.writeHead(answer ? 200 : 400)
    res.end(page, () => {
      if (answer) result.resolve(answer)
      else result.reject(new TreesError(failed))
    })
  })
  const cancel = () => result.reject(new TreesError('mcp_cancelled'))
  // A callback may race completion of the browser launch or cancellation.
  void result.promise.catch(() => {})
  try {
    signal.throwIfAborted()
    server.listen(0, '127.0.0.1')
    await once(server, 'listening', { signal })
    const address = server.address()
    requireThat(address && typeof address !== 'string', failed)
    host = '127.0.0.1:' + address.port
    const redirectUri = 'http://' + host + callback
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    await start(redirectUri, state)
    return { redirectUri, ...(await result.promise) }
  } catch {
    if (signal.aborted) {
      throw new TreesError(signal.reason?.name === 'TimeoutError' ? 'mcp_timeout' : 'mcp_cancelled')
    }
    throw new TreesError(failed)
  } finally {
    signal.removeEventListener('abort', cancel)
    server.close()
    server.closeAllConnections()
  }
}
