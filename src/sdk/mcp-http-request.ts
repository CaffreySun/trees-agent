import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import { TreesError } from '../core/ledger.ts'
import { httpDetail } from './mcp-transport.ts'

const redirectStatuses = new Set([301, 302, 303, 307, 308])
const maxRedirects = 10

export type HttpResponse = IncomingMessage & { finalUrl: URL }

// Node fetch can replay a POST on HTTP 421. Use one fresh connection per
// request. Redirects are followed only within the same host, with a bounded
// hop count; the Authorization header is forwarded only to the same origin.
export function requestOnce(
  url: URL,
  method: 'GET' | 'POST' | 'DELETE',
  headers: Record<string, string>,
  signal: AbortSignal,
  body?: string,
  options: { redirect?: boolean } = {},
): Promise<HttpResponse> {
  const follow = options.redirect !== false
  let target = url
  let currentMethod: string = method
  const currentHeaders = { ...headers }
  let currentBody = body
  let followed = 0
  return (async () => {
    for (;;) {
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const request = target.protocol === 'https:' ? https : http
        const req = request(
          target,
          { method: currentMethod, headers: currentHeaders, agent: false, signal },
          resolve,
        )
        req.on('error', reject)
        req.end(currentBody)
      })
      const status = response.statusCode ?? 0
      const location = response.headers.location
      if (!follow || !redirectStatuses.has(status) || !location) {
        const result = response as HttpResponse
        result.finalUrl = target
        return result
      }
      let next: URL | undefined
      try {
        next = new URL(location, target)
      } catch {}
      const shown = httpDetail(status, location)
      if (!next || (next.protocol !== 'http:' && next.protocol !== 'https:')) {
        response.destroy()
        throw new TreesError('mcp_connection_failed', shown + ' (invalid redirect)')
      }
      if (next.username || next.password) {
        response.destroy()
        throw new TreesError('mcp_connection_failed', shown + ' (redirect credentials are not allowed)')
      }
      if (next.hostname.toLowerCase() !== target.hostname.toLowerCase()) {
        response.destroy()
        throw new TreesError(
          'mcp_connection_failed',
          shown + ' (redirects must stay on ' + target.hostname + ')',
        )
      }
      if (followed >= maxRedirects) {
        response.destroy()
        throw new TreesError('mcp_connection_failed', shown + ' (too many redirects)')
      }
      response.destroy()
      followed++
      if (status === 303 || ((status === 301 || status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET'
        currentBody = undefined
        for (const key of Object.keys(currentHeaders)) {
          if (/^(?:content-type|content-length)$/i.test(key)) delete currentHeaders[key]
        }
      }
      if (next.origin !== target.origin) {
        for (const key of Object.keys(currentHeaders)) {
          if (/^authorization$/i.test(key)) delete currentHeaders[key]
        }
      }
      target = next
    }
  })()
}
