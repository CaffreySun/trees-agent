import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { requireThat, TreesError } from '../core/ledger.ts'
import type { App } from '../sdk/index.ts'
import { readRegular } from '../sdk/regular-file.ts'
import type { ProjectHost } from './projects.ts'
import { windows } from './windows.ts'
import { manage, type OpenWorkspace } from './workspaces.ts'

const token = () => randomBytes(32).toString('base64url')
function reply(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}
function fault(res: ServerResponse, error: unknown) {
  if (res.headersSent) {
    res.end()
    return
  }
  const code = error instanceof TreesError ? error.code : 'internal_error'
  const status = ['access_denied', 'wrong_session', 'untrusted_workspace', 'terminal_required'].includes(
    code,
  )
    ? 403
    : code.startsWith('missing_') || code === 'not_found'
      ? 404
      : /^(stale_|.*_changed$|id_conflict|revision_conflict|archived|not_ready|session_busy|connection_exists)/.test(
            code,
          )
        ? 409
        : code.startsWith('storage_')
          ? 503
          : code === 'internal_error'
            ? 500
            : code === 'too_large'
              ? 413
              : 422
  reply(res, status, { code })
}
async function input(req: IncomingMessage) {
  requireThat(req.headers['content-type']?.split(';')[0] === 'application/json', 'invalid_request')
  const parts: Buffer[] = []
  let total = 0
  for await (const piece of req) {
    total += piece.length
    requireThat(total <= 8 * 1024 * 1024, 'too_large')
    parts.push(piece)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    throw new TreesError('invalid_request')
  }
}
// A workspace may contain this application itself. Loading assets before listening
// keeps later edits or rebuilds from changing scripts in an already paired window.
function webAssets(root?: string) {
  const files = new Map<string, { mime: string; data: Buffer }>()
  if (root) {
    const folder = realpathSync(root)
    for (const [name, mime] of Object.entries({
      'index.html': 'text/html',
      'app.js': 'text/javascript',
      'app.css': 'text/css',
      'icon.svg': 'image/svg+xml',
    })) {
      try {
        files.set('/' + name, { mime, data: readRegular(join(folder, name)) })
      } catch {
        // Missing or unsafe resources stay unavailable for the life of this service.
      }
    }
  }
  return (res: ServerResponse, path: string) => {
    const file = files.get(path === '/' ? '/index.html' : path)
    requireThat(file, 'not_found')
    res.writeHead(200, { 'Content-Type': file.mime + '; charset=utf-8' })
    res.end(file.data)
  }
}
export async function serve(
  app: App,
  options: {
    port?: number
    webRoot?: string
    openWorkspace?: OpenWorkspace
    projects?: ProjectHost
  } = {},
) {
  const asset = webAssets(options.webRoot)
  const spaces = await manage(app, options.openWorkspace, options.projects)
  const tabs = windows(active)
  let origin = '',
    closed = false
  const clients = new Map<string, number>(),
    tickets = new Map<string, number>()
  const streams = new Map<ServerResponse, string>()
  function active(key: string) {
    return !closed && (clients.get(key) ?? 0) > Date.now()
  }
  function prune() {
    const now = Date.now()
    for (const cache of [clients, tickets])
      for (const [key, until] of cache) if (until <= now) cache.delete(key)
  }
  function issue(workspace?: string) {
    requireThat(!closed, 'closed')
    prune()
    const ticket = token()
    tickets.set(ticket, Date.now() + 5 * 60_000)
    return (
      origin + '/' + (workspace ? '?space=' + encodeURIComponent(workspace) : '') + '#pair=' + ticket
    )
  }
  async function events(url: URL, res: ServerResponse, client: string, workspace?: string) {
    const key = /^\/v1\/sessions\/([^/]+)\/events$/.exec(url.pathname)?.[1]
    const bridge = key ? await spaces.get(workspace).api.get(key) : undefined
    requireThat(active(client), 'access_denied')
    if (res.destroyed) return
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.flushHeaders()
    streams.set(res, client)
    const send = (value: unknown) => {
      if (res.destroyed || res.writableEnded) return
      if (!active(client) || res.writableLength > 256 * 1024) {
        res.end()
        return
      }
      res.write('data: ' + JSON.stringify(value) + '\n\n')
    }
    const timer = setInterval(() => {
      if (!active(client)) res.end()
      else res.write(': keep-alive\n\n')
    }, 15000)
    let off: (() => void) | undefined
    res.once('close', () => {
      streams.delete(res)
      clearInterval(timer)
      off?.()
    })
    if (bridge) {
      off = await bridge.subscribe(
        url.searchParams.get('epoch') ?? '',
        Number(url.searchParams.get('version')),
        send,
      )
    } else {
      const stop = spaces.subscribe(() => send({ type: 'catalog' }))
      const disconnect = tabs.connect(client, send)
      off = () => {
        stop()
        disconnect()
      }
    }
    if (res.destroyed) off()
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    )
    requireThat(
      !closed &&
        req.headers.host === new URL(origin).host &&
        req.url?.startsWith('/') &&
        !req.url.startsWith('//'),
      'access_denied',
    )
    const url = new URL(req.url ?? '/', origin)
    const method = req.method ?? ''
    requireThat(
      url.origin === origin && (!req.headers.origin || req.headers.origin === origin),
      'access_denied',
    )
    if (!url.pathname.startsWith('/v1/')) {
      requireThat(method === 'GET', 'not_found')
      return asset(res, url.pathname)
    }
    const mutating = ['POST', 'PUT'].includes(method)
    requireThat(mutating ? req.headers.origin === origin : method === 'GET', 'access_denied')
    prune()
    if (method === 'POST' && url.pathname === '/v1/pair') {
      const ticket = (await input(req))?.ticket
      requireThat(
        !closed &&
          typeof ticket === 'string' &&
          (tickets.get(ticket) ?? 0) > Date.now() &&
          tickets.delete(ticket),
        'access_denied',
      )
      const secret = token(),
        expires = Date.now() + 12 * 60 * 60_000
      clients.set(secret, expires)
      return reply(res, 200, { token: secret, expires })
    }
    const auth = req.headers.authorization
    const client = auth?.startsWith('Bearer ') ? auth.slice(7) : ''
    requireThat(active(client), 'access_denied')
    const body = mutating ? await input(req) : undefined
    // The window can expire or be disconnected while a request body is arriving.
    requireThat(active(client), 'access_denied')
    if (method === 'POST' && url.pathname === '/v1/logout') {
      requireThat(body?.confirmed === true, 'invalid_request')
      clients.delete(client)
      for (const [stream, id] of streams) if (id === client) stream.end()
      return reply(res, 200, { ok: true })
    }
    const selected = req.headers['x-trees-workspace']
    requireThat(!Array.isArray(selected), 'invalid_workspace')
    const grant = req.headers['x-trees-grant']
    if (method === 'GET' && url.pathname === '/v1/desktop')
      return reply(res, 200, await spaces.desktop())
    if (method === 'POST') {
      switch (url.pathname) {
        case '/v1/windows/focus':
          return reply(res, 200, tabs.focus(client, body))
        case '/v1/windows/ack':
          return reply(res, 200, tabs.ack(client, body))
        case '/v1/workspaces/inspect':
          return reply(res, 200, spaces.inspect(body))
        case '/v1/workspaces/access':
          return reply(res, 200, await spaces.change(selected, grant, body))
        case '/v1/workspaces/close':
          return reply(res, 200, await spaces.remove(selected, grant, body))
        case '/v1/workspaces/forget':
          return reply(res, 200, spaces.forget(body))
      }
    }
    if (url.pathname === '/v1/workspaces') {
      if (method === 'GET') return reply(res, 200, await spaces.list())
      if (method === 'POST') return reply(res, 200, await spaces.add(body))
    }
    if (method === 'POST' && url.pathname === '/v1/tickets') return reply(res, 200, { url: issue() })
    if (
      method === 'GET' &&
      (url.pathname === '/v1/events' || /^\/v1\/sessions\/[^/]+\/events$/.test(url.pathname))
    )
      return events(url, res, client, selected)
    const result = await spaces.request(selected, grant, method, url, body)
    requireThat(result !== undefined, 'not_found')
    reply(
      res,
      'current' in Object(result) && Object(result).current?.phase === 'running' ? 202 : 200,
      result,
    )
  }
  const server = createServer((req, res) => {
    handle(req, res).catch((error) => fault(res, error))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, '127.0.0.1', resolve)
  }).catch(async (error) => {
    await spaces.close()
    throw error
  })
  const address = server.address()
  requireThat(address && typeof address !== 'string', 'bind_failed')
  origin = 'http://127.0.0.1:' + address.port
  return {
    origin,
    openUrl: issue(),
    issue,
    activate: tabs.activate,
    terminal: spaces.terminal,
    desktop: spaces.desktop,
    app,
    async close() {
      if (closed) return
      closed = true
      clients.clear()
      tickets.clear()
      for (const stream of streams.keys()) stream.end()
      await new Promise<void>((done) => {
        server.close(() => done())
        server.closeAllConnections()
      })
      await spaces.close()
    },
  }
}
