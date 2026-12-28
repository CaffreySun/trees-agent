import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'

// Node fetch can replay a POST on HTTP 421. Use one fresh connection and
// never follow redirects, even at the same origin.
export function requestOnce(
  url: URL,
  method: 'GET' | 'POST' | 'DELETE',
  headers: Record<string, string>,
  signal: AbortSignal,
  body?: string,
) {
  const request = url.protocol === 'https:' ? https : http
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(url, { method, headers, agent: false, signal }, resolve)
    req.on('error', reject)
    req.end(body)
  })
}
