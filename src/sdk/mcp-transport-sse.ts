import type { JSONRPCMessage, TransportSendOptions } from '@modelcontextprotocol/client'
import { createParser } from 'eventsource-parser'
import { requireThat, TreesError } from '../core/ledger.ts'
import { endpointCredentials } from '../policy/endpoint-credentials.ts'
import { mcpEndpoint } from '../policy/mcp.ts'
import { httpAuth } from './mcp-http-auth.ts'
import { requestOnce } from './mcp-http-request.ts'
import type { McpHttpOptions } from './mcp-runtime.ts'
import {
  clipDetail,
  decode,
  encode,
  failureDetail,
  httpDetail,
  invalid,
  McpTransport,
  maxConcurrent,
  maxMessageBytes,
} from './mcp-transport.ts'

const disconnected = 'mcp_disconnected'
const failed = 'mcp_connection_failed'

// Legacy servers advertise an HTTP(S) POST endpoint on the same origin. Any
// path and query string are allowed; credentials are never read from it.
function postEndpoint(source: URL, value: string) {
  requireThat(
    value.trim().length > 0 && value.length <= 4096 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value),
    invalid,
    'Invalid endpoint event',
  )
  let target: URL | undefined
  try {
    target = new URL(value, source)
  } catch {}
  requireThat(
    target &&
      (target.protocol === 'http:' || target.protocol === 'https:') &&
      target.origin === source.origin &&
      !target.username &&
      !target.password,
    invalid,
    `Endpoint must stay on ${source.origin}: ${clipDetail(value, 200)}`,
  )
  const sessionEntry = [...target.searchParams].find(([key]) =>
    /^(?:session_?id|session|sid)$/i.test(key),
  )
  return { target, session: sessionEntry?.[1] }
}

type Pending = {
  method: string
  controller: AbortController
  accepted: boolean
  reply?: JSONRPCMessage
}

// No EventSource reconnects. Each POST must succeed before its independently
// streamed reply can satisfy the SDK request.
export class SseTransport extends McpTransport {
  override readonly legacySse = true
  private url: URL
  private auth: ReturnType<typeof httpAuth>
  private post?: URL
  private lifetime = new AbortController()
  private pending = new Map<number | string, Pending>()

  constructor(url: string, options?: McpHttpOptions) {
    super()
    requireThat(mcpEndpoint(url), failed)
    const target = new URL(url)
    const basic = endpointCredentials(target)
    this.url = target
    this.auth = httpAuth(options, basic)
  }

  async start() {
    requireThat(!this.closing && !this.post, failed)
    const ready = Promise.withResolvers<void>()
    const signal = this.lifetime.signal
    const listen = async () => {
      const fields = await this.auth.headers(signal)
      this.auth.verify(signal)
      const response = await requestOnce(
        this.url,
        'GET',
        { Accept: 'text/event-stream', ...fields },
        signal,
      )
      try {
        const status = response.statusCode ?? 0
        const detail = httpDetail(status, response.headers.location)
        if (status === 401 || status === 403) throw new TreesError('mcp_auth_failed', detail)
        requireThat(
          status === 200 &&
            response.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'text/event-stream',
          failed,
          status === 200 ? `${detail} (unexpected content type)` : detail,
        )
        const parser = createParser({
          maxBufferSize: maxMessageBytes,
          onError(error) {
            requireThat(error.type !== 'max-buffer-size-exceeded', invalid)
          },
          onEvent: ({ event, data }) => {
            if (signal.aborted) return
            if (event === 'endpoint') {
              requireThat(!this.post, invalid)
              const { target } = postEndpoint(response.finalUrl ?? this.url, data)
              this.post = target
              ready.resolve()
              return
            }
            requireThat(
              this.post && (!event || event === 'message') && Buffer.byteLength(data) <= maxMessageBytes,
              invalid,
            )
            const message = decode(data)
            if ('method' in message) {
              if ('id' in message) this.deliver(message, message.method)
              return
            }
            requireThat(message.id != null, invalid)
            const request = this.pending.get(message.id)
            if (!request) return
            requireThat(!request.reply, invalid)
            request.reply = message
            this.complete(message.id, request)
          },
        })
        const decoder = new TextDecoder('utf-8', { fatal: true })
        for await (const chunk of response) parser.feed(decoder.decode(chunk, { stream: true }))
        decoder.decode()
        throw new TreesError(disconnected)
      } finally {
        response.destroy()
      }
    }
    const timer = setTimeout(() => this.lost('mcp_timeout'), 30_000)
    const stop = () => ready.reject(this.failure ?? new TreesError(disconnected))
    signal.addEventListener('abort', stop, { once: true })
    void listen().catch((error) => {
      const reason =
        error instanceof TreesError ? error : new TreesError(this.post ? disconnected : failed)
      ready.reject(reason)
      this.lost(reason.code, reason.detail)
    })
    try {
      await ready.promise
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }

  private complete(id: string | number, pending: Pending) {
    if (pending.accepted && pending.reply && this.pending.get(id) === pending) {
      this.pending.delete(id)
      this.deliver(pending.reply, pending.method)
    }
  }

  async send(message: JSONRPCMessage, options?: TransportSendOptions) {
    requireThat(!this.closing && this.post, disconnected)
    const body = encode(message)
    const method = 'method' in message ? message.method : ''
    const id = 'method' in message && 'id' in message ? message.id : undefined
    if ('method' in message && method === 'notifications/cancelled') {
      const cancelled = message.params?.requestId
      if (typeof cancelled === 'number' || typeof cancelled === 'string') {
        this.pending.get(cancelled)?.controller.abort()
        this.pending.delete(cancelled)
      }
    }
    const controller = new AbortController()
    const pending: Pending = { method, controller, accepted: false }
    if (id != null) {
      requireThat(!this.pending.has(id) && this.pending.size < maxConcurrent, 'mcp_limit')
      this.pending.set(id, pending)
    }
    const signal = AbortSignal.any([
      this.lifetime.signal,
      controller.signal,
      AbortSignal.timeout(id == null ? 3000 : 125000),
      ...(options?.requestSignal ? [options.requestSignal] : []),
    ])
    try {
      const fields = await this.auth.headers(signal)
      const headers: Record<string, string> = { 'Content-Type': 'application/json', ...fields }
      if (this.version) headers['MCP-Protocol-Version'] = this.version
      this.auth.verify(signal)
      const response = await requestOnce(this.post, 'POST', headers, signal, body)
      const status = response.statusCode ?? 0
      const detail = httpDetail(status, response.headers.location)
      response.destroy()
      if (status === 401 || status === 403) throw new TreesError('mcp_auth_failed', detail)
      requireThat(
        status >= 200 && status < 300,
        method === 'tools/call' ? 'mcp_call_failed' : failed,
        detail,
      )
      if (id != null) {
        pending.accepted = true
        this.complete(id, pending)
      }
    } catch (error) {
      if (id != null) this.pending.delete(id)
      if (error instanceof TreesError) {
        if (error.code === failed && method === 'tools/call')
          throw new TreesError('mcp_call_failed', error.detail)
        throw error
      }
      throw new TreesError(disconnected, failureDetail(error))
    }
  }

  protected async dispose() {
    this.lifetime.abort()
    this.pending.clear()
    this.post = undefined
    this.auth.clear()
  }
}
