import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import {
  type JSONRPCMessage,
  PROTOCOL_VERSION_META_KEY,
  SdkErrorCode,
  SdkHttpError,
  type TransportSendOptions,
} from '@modelcontextprotocol/client'
import { createParser } from 'eventsource-parser'
import { requireThat, TreesError } from '../core/ledger.ts'
import { modelEndpoint } from '../policy/local-models.ts'
import { decode, encode, invalid, McpTransport, maxMessageBytes } from './mcp-transport.ts'

function headerValue(name: string) {
  if (/^[ -~]+$/.test(name) && name.trim() === name && !/^=\?base64\?.*\?=$/.test(name)) return name
  return '=?base64?' + Buffer.from(name).toString('base64') + '?='
}

// Node fetch may transparently replay a POST on HTTP 421. Send exactly once
// and never follow a redirect, even within the original origin.
function exchange(url: URL, headers: Record<string, string>, signal: AbortSignal, body?: string) {
  const request = url.protocol === 'https:' ? https : http
  return new Promise<IncomingMessage>((resolve, reject) => {
    const method = body === undefined ? 'DELETE' : 'POST'
    const req = request(url, { method, headers, agent: false, signal }, resolve)
    req.on('error', reject)
    req.end(body)
  })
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
  private token?: string
  private session?: string
  private lifetime = new AbortController()
  private pending = new Map<string | number, AbortController>()

  constructor(url: string, token?: string) {
    super()
    requireThat(modelEndpoint(url) && !/^https?:\/\/[^/]*@/i.test(url), 'mcp_connection_failed')
    requireThat(
      token === undefined || (/^[a-zA-Z0-9._~+/-]+=*$/.test(token) && token.length <= 8192),
      'mcp_auth_failed',
    )
    this.url = new URL(url)
    this.token = token
  }

  async start() {}

  private headers() {
    const headers: Record<string, string> = { Accept: 'application/json, text/event-stream' }
    if (this.token) headers.Authorization = 'Bearer ' + this.token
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
      if (method === 'tools/call' && typeof params?.name === 'string') {
        headers['Mcp-Name'] = headerValue(params.name)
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
      response = await exchange(this.url, headers, signal, encode(message))
      const status = response.statusCode ?? 0
      if (status === 404 && this.session) {
        this.lost()
        throw new TreesError('mcp_disconnected')
      }
      if (status < 200 || status >= 300) {
        if (status < 400 || status === 429) throw new TreesError('mcp_connection_failed')
        // Only the SDK's discovery probe can negotiate a legacy handshake.
        if (method === 'server/discover')
          throw new SdkHttpError(SdkErrorCode.EraNegotiationFailed, 'mcp_connection_failed', { status })
        if (status === 401 || status === 403) throw new TreesError('mcp_auth_failed')
        throw new TreesError(method === 'tools/call' ? 'mcp_call_failed' : 'mcp_connection_failed')
      }
      if (id == null) return
      if (method === 'initialize') {
        const session = response.headers['mcp-session-id']
        if (session !== undefined) {
          requireThat(typeof session === 'string' && /^[!-~]{1,512}$/.test(session), invalid)
          this.session = session
        }
      }
      const reply = await readReply(response, id)
      if ('result' in reply && (method === 'tools/list' || method === 'tools/call')) {
        // Reject echoes even inside nested object keys, before SDK caching or projection.
        const value = JSON.stringify(reply.result)
        for (const secret of [this.token, this.session]) {
          if (secret) requireThat(!value.includes(JSON.stringify(secret).slice(1, -1)), invalid)
        }
      }
      if (!signal.aborted) this.deliver(reply, method)
    } catch (error) {
      if (error instanceof SdkHttpError || error instanceof TreesError) throw error
      throw new TreesError(this.version ? 'mcp_disconnected' : 'mcp_connection_failed')
    } finally {
      if (id != null) this.pending.delete(id)
      response?.destroy()
    }
  }

  protected async dispose() {
    this.lifetime.abort()
    const headers = this.session && !this.failure ? this.headers() : undefined
    this.token = undefined
    this.session = undefined
    if (headers) (await exchange(this.url, headers, AbortSignal.timeout(1000))).destroy()
  }
}
