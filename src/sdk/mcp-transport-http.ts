import type { IncomingMessage } from 'node:http'
import {
  type JSONRPCMessage,
  PROTOCOL_VERSION_META_KEY,
  SdkErrorCode,
  SdkHttpError,
  type TransportSendOptions,
} from '@modelcontextprotocol/client'
import { createParser } from 'eventsource-parser'
import { requireThat, TreesError } from '../core/ledger.ts'
import { mcpEndpoint } from '../policy/mcp.ts'
import { httpAuth } from './mcp-http-auth.ts'
import { requestOnce } from './mcp-http-request.ts'
import type { McpHttpOptions } from './mcp-runtime.ts'
import {
  decode,
  encode,
  failureDetail,
  httpDetail,
  invalid,
  McpTransport,
  maxMessageBytes,
} from './mcp-transport.ts'

function headerValue(name: string) {
  requireThat(name.isWellFormed(), 'mcp_call_failed')
  if (/^[ -~]+$/.test(name) && name.trim() === name && !/^=\?base64\?.*\?=$/.test(name)) return name
  return '=?base64?' + Buffer.from(name).toString('base64') + '?='
}

function responseLocation(response: IncomingMessage) {
  const value = response.headers.location
  return Array.isArray(value) ? value[0] : value
}

// A POST stream may stay open after the final reply.
async function readReply(response: IncomingMessage, id: number | string) {
  const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
  requireThat(type === 'text/event-stream' || type === 'application/json', invalid)
  requireThat(Number(response.headers['content-length'] ?? 0) <= maxMessageBytes, invalid)
  let reply: JSONRPCMessage | undefined
  function accept(text: string) {
    const message = decode(text)
    if ('method' in message && !('id' in message)) return
    requireThat(!('method' in message) && message.id === id && !reply, invalid)
    reply = message
  }
  const events =
    type === 'text/event-stream'
      ? createParser({
          onEvent: (event) => {
            if (event.data) accept(event.data)
          },
          maxBufferSize: maxMessageBytes,
        })
      : undefined
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let body = ''
  try {
    for await (const value of response) {
      bytes += value.byteLength
      requireThat(bytes <= maxMessageBytes, invalid)
      const text = decoder.decode(value, { stream: true })
      if (events) events.feed(text)
      else body += text
      if (reply) break
    }
    if (!events) accept(body + decoder.decode())
    requireThat(reply, invalid)
    return reply
  } catch (error) {
    if (response.aborted && !(error instanceof TreesError)) throw new TreesError('mcp_disconnected')
    throw new TreesError(invalid)
  }
}

export class HttpTransport extends McpTransport {
  readonly hasPerRequestStream = true
  private url: URL
  private auth: ReturnType<typeof httpAuth>
  private session?: string
  private lifetime = new AbortController()
  private pending = new Map<string | number, AbortController>()

  constructor(url: string, options?: string | McpHttpOptions) {
    super()
    requireThat(mcpEndpoint(url), 'mcp_connection_failed')
    this.url = new URL(url)
    this.auth = httpAuth(typeof options === 'string' ? { token: options } : options)
  }

  async start() {}

  private headers() {
    const headers: Record<string, string> = { Accept: 'application/json, text/event-stream' }
    if (this.version) headers['MCP-Protocol-Version'] = this.version
    if (this.session) headers['Mcp-Session-Id'] = this.session
    return headers
  }

  async send(message: JSONRPCMessage, options?: TransportSendOptions) {
    requireThat(!this.closing, 'mcp_disconnected')
    const method = 'method' in message ? message.method : ''
    const headers = this.headers()
    headers['Content-Type'] = 'application/json'
    const params = 'method' in message ? message.params : undefined
    const version = params?._meta?.[PROTOCOL_VERSION_META_KEY]
    if (typeof version === 'string') {
      headers['MCP-Protocol-Version'] = version
      headers['Mcp-Method'] = method
      if (method === 'tools/call' || method === 'prompts/get' || method === 'resources/read') {
        const name = method === 'resources/read' ? params?.uri : params?.name
        requireThat(typeof name === 'string', 'mcp_call_failed')
        headers['Mcp-Name'] = headerValue(name)
      }
      if (method === 'tools/call') {
        for (const [key, value] of Object.entries(options?.headers ?? {})) {
          if (/^mcp-param-/i.test(key)) headers[key] = value
        }
      }
    }
    if (method === 'notifications/cancelled') {
      const id = params?.requestId
      if (typeof id === 'number' || typeof id === 'string') this.pending.get(id)?.abort()
    }
    const request = new AbortController()
    const id = 'id' in message ? message.id : undefined
    if (id != null) this.pending.set(id, request)
    const signal = AbortSignal.any([
      this.lifetime.signal,
      request.signal,
      AbortSignal.timeout(id == null ? 3000 : 125000),
      ...(options?.requestSignal ? [options.requestSignal] : []),
    ])
    let response: IncomingMessage | undefined
    try {
      const body = encode(message)
      const fields = await this.auth.headers(signal)
      this.auth.verify(signal)
      response = await requestOnce(this.url, 'POST', { ...fields, ...headers }, signal, body)
      const status = response.statusCode ?? 0
      const location = responseLocation(response)
      const detail = httpDetail(status, location)
      if (status === 404 && this.session) {
        this.lost('mcp_disconnected', detail)
        throw new TreesError('mcp_disconnected', detail)
      }
      if (status < 200 || status >= 300) {
        if (status < 400 || status === 429) throw new TreesError('mcp_connection_failed', detail)
        // Only the SDK's discovery probe can negotiate a legacy handshake.
        if (method === 'server/discover') {
          // The SDK rewraps probe failures from status, statusText and body;
          // carry the Location in statusText so it survives the report.
          throw new SdkHttpError(SdkErrorCode.EraNegotiationFailed, 'mcp_connection_failed', {
            status,
            ...(location && { statusText: 'Location: ' + location }),
          })
        }
        if (status === 401 || status === 403) throw new TreesError('mcp_auth_failed', detail)
        throw new TreesError(
          method === 'tools/call' ? 'mcp_call_failed' : 'mcp_connection_failed',
          detail,
        )
      }
      if (id == null) return
      if (method === 'initialize') {
        const session = response.headers['mcp-session-id']
        if (session !== undefined) {
          requireThat(
            typeof session === 'string' && session.length <= 1024 && /^[ -~\x80-\xff]+$/.test(session),
            invalid,
            'Invalid Mcp-Session-Id header',
          )
          this.session = session
          this.auth.secret(session)
        }
      }
      const reply = await readReply(response, id)
      try {
        this.auth.check(reply)
      } catch {
        throw new TreesError('error' in reply && method === 'tools/call' ? 'mcp_call_failed' : invalid)
      }
      if (!signal.aborted) this.deliver(reply, method)
    } catch (error) {
      if (error instanceof SdkHttpError || error instanceof TreesError) throw error
      throw new TreesError(
        this.version ? 'mcp_disconnected' : 'mcp_connection_failed',
        failureDetail(error),
      )
    } finally {
      if (id != null) this.pending.delete(id)
      response?.destroy()
    }
  }

  protected async dispose() {
    this.lifetime.abort()
    try {
      if (this.session && !this.failure) {
        const signal = AbortSignal.timeout(1000)
        const fields = await this.auth.headers(signal)
        this.auth.verify(signal)
        ;(await requestOnce(this.url, 'DELETE', { ...fields, ...this.headers() }, signal)).destroy()
      }
    } finally {
      this.auth.clear()
      this.session = undefined
    }
  }
}
