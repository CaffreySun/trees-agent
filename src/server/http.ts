import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { requireThat, TreesError } from '../core/ledger.ts'
import { maxAttachmentBytes } from '../sdk/attachments.ts'
import type { App } from '../sdk/index.ts'
import { readRegular } from '../sdk/regular-file.ts'
import type { BrowserLogins } from './browser-logins.ts'
import { type ChooseDirectory, folderPicker } from './folder-picker.ts'
import { type ActiveLanguage, requestLanguage } from './language.ts'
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
async function rawInput(req: IncomingMessage, limit: number) {
  requireThat(
    req.headers['content-type']?.split(';')[0] === 'application/octet-stream',
    'invalid_request',
  )
  const parts: Buffer[] = []
  let total = 0
  for await (const piece of req) {
    total += piece.length
    requireThat(total <= limit, 'attachment_too_large')
    parts.push(piece)
  }
  return Buffer.concat(parts)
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
export async function serve<Primary extends App | undefined>(
  app: Primary,
  options: {
    port?: number
    serviceVersion?: string
    logins?: BrowserLogins
    webRoot?: string
    openWorkspace?: OpenWorkspace
    projects?: ProjectHost
    chooseDirectory?: ChooseDirectory
    language?: ActiveLanguage
  } = {},
) {
  const asset = webAssets(options.webRoot)
  const { logins, language } = options
  const spaces = await manage(app, options.openWorkspace, options.projects)
  const choose = options.projects && !options.projects.single ? options.chooseDirectory : undefined
  const pick = folderPicker(choose)
  async function desktop() {
    return {
      ...(await spaces.desktop()),
      canChooseDirectory: !!choose,
      serviceVersion: options.serviceVersion,
    }
  }
  const tabs = windows(active)
  let origin = '',
    closed = false,
    upgrading = false,
    writes = 0
  // Count terminal changes and authenticated requests from before the first await,
  // including writes to global settings while no project is open.
  async function write<T>(action: () => Promise<T>) {
    requireThat(!upgrading, 'workspace_busy')
    writes++
    try {
      return await action()
    } finally {
      writes--
    }
  }
  const clients = new Map<string, number>(),
    tickets = new Map<string, number>()
  const streams = new Map<ServerResponse, string>()
  function active(key: string) {
    return !closed && ((clients.get(key) ?? 0) > Date.now() || !!logins?.active(key))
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
      "default-src 'none'; script-src 'self' blob:; style-src 'self' blob:; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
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
    const site = req.headers['sec-fetch-site']
    requireThat(!site || site === 'same-origin', 'access_denied')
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
      if (logins && req.headers['x-trees-browser'] !== undefined) {
        const login = logins.issue(req.headers)
        res.setHeader('Set-Cookie', login.cookie)
        return reply(res, 200, { expires: login.expires })
      }
      const secret = token(),
        expires = Date.now() + 12 * 60 * 60_000
      clients.set(secret, expires)
      return reply(res, 200, { token: secret, expires })
    }
    const auth = req.headers.authorization
    // Never accept a browser login identifier as a stand-alone Bearer token.
    const client = auth === undefined ? logins?.authenticate(req.headers) : auth.slice(7)
    requireThat(
      client &&
        (auth === undefined || (auth.startsWith('Bearer ') && clients.has(client))) &&
        active(client),
      'access_denied',
    )
    const run = () => dispatch(req, res, url, method, client)
    return mutating ? write(run) : run()
  }
  async function dispatch(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    method: string,
    client: string,
  ) {
    const selected = req.headers['x-trees-workspace']
    requireThat(!Array.isArray(selected), 'invalid_workspace')
    const grant = req.headers['x-trees-grant']
    // A supplied grant must belong to this route, even on reads and legacy
    // SDK hosts where an absent workspace would otherwise select a project.
    // Managed opens validate a preview inside the project queue, including
    // when the selected workspace has just been closed in another window.
    const preview = options.projects && method === 'POST' && url.pathname === '/v1/workspaces'
    // Older paired clients send both headers empty to discover their first
    // workspace. Never treat a blank grant as absent on any other route.
    if (grant === '')
      requireThat(
        method === 'GET' && url.pathname === '/v1/workspaces' && selected === '',
        'stale_grant',
      )
    else if (grant !== undefined && !url.pathname.startsWith('/v1/global/') && !preview)
      spaces.checked(selected, grant)
    // Names and notices generated for this request follow its language, and
    // later background work follows the language of the latest request.
    const locale = requestLanguage(await spaces.language(), req.headers['accept-language'])
    if (language) language.current = locale
    if (method === 'POST' && url.pathname === '/v1/attachments') {
      const data = await rawInput(req, maxAttachmentBytes)
      const result = await spaces.uploadAttachment(
        selected,
        grant,
        {
          name: url.searchParams.get('name') ?? '',
          mime: url.searchParams.get('mime') ?? '',
          data,
        },
        locale,
      )
      requireThat(active(client), 'access_denied')
      return reply(res, 200, result)
    }
    if (method === 'GET' && /^\/v1\/attachments\/[^/]+$/.test(url.pathname)) {
      let id = ''
      try {
        id = decodeURIComponent(url.pathname.slice('/v1/attachments/'.length))
      } catch {
        throw new TreesError('missing_attachment')
      }
      const item = await spaces.attachment(selected, grant, id)
      requireThat(active(client), 'access_denied')
      res.writeHead(200, {
        'Content-Type': item.info.mime,
        'Content-Length': item.data.length,
        'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(item.info.name),
      })
      res.end(item.data)
      return
    }
    const body = method === 'GET' ? undefined : await input(req)
    // The window can expire or be disconnected while a request body is arriving.
    requireThat(active(client), 'access_denied')
    if (method === 'POST' && url.pathname === '/v1/logout') {
      requireThat(body?.confirmed === true, 'invalid_request')
      if (!clients.delete(client) && logins) res.setHeader('Set-Cookie', logins.revoke(client))
      for (const [stream, id] of streams) if (id === client) stream.end()
      return reply(res, 200, { ok: true })
    }
    if (method === 'GET' && url.pathname === '/v1/desktop') return reply(res, 200, await desktop())
    if (method === 'POST') {
      switch (url.pathname) {
        case '/v1/windows/focus':
          return reply(res, 200, tabs.focus(client, body))
        case '/v1/windows/ack':
          return reply(res, 200, tabs.ack(client, body))
        case '/v1/workspaces/location':
          return reply(res, 200, await spaces.locate(selected, grant, body))
        case '/v1/workspaces/choose': {
          const controller = new AbortController()
          res.once('close', () => controller.abort())
          const directory = await pick(body, controller.signal, locale)
          requireThat(active(client) && !controller.signal.aborted, 'access_denied')
          return reply(res, 200, { target: directory ? spaces.inspect({ directory }) : null })
        }
        case '/v1/workspaces/inspect':
          return reply(res, 200, spaces.inspect(body))
        case '/v1/workspaces/access':
          return reply(res, 200, await spaces.change(selected, grant, body))
        case '/v1/workspaces/close':
          return reply(res, 200, await spaces.remove(selected, grant, body))
        case '/v1/workspaces/forget':
          return reply(res, 200, await spaces.forget(body))
      }
    }
    if (url.pathname === '/v1/workspaces') {
      if (method === 'GET') return reply(res, 200, await spaces.list())
      if (method === 'POST') return reply(res, 200, await spaces.add(body, selected, grant))
    }
    if (method === 'POST' && url.pathname === '/v1/tickets') {
      requireThat(clients.has(client), 'access_denied')
      return reply(res, 200, { url: issue() })
    }
    if (
      method === 'GET' &&
      (url.pathname === '/v1/events' || /^\/v1\/sessions\/[^/]+\/events$/.test(url.pathname))
    )
      return events(url, res, client, selected)
    const result = await spaces.request(selected, grant, method, url, body, locale)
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
  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
  try {
    const preferred = options.port ?? logins?.port ?? 0
    try {
      await listen(preferred)
    } catch (error) {
      if (
        options.port !== undefined ||
        !preferred ||
        (error as NodeJS.ErrnoException).code !== 'EADDRINUSE'
      )
        throw error
      await listen(0)
    }
    const address = server.address()
    requireThat(address && typeof address !== 'string', 'bind_failed')
    origin = 'http://127.0.0.1:' + address.port
    logins?.bind(address.port)
  } catch (error) {
    if (server.listening) server.close()
    await spaces.close()
    throw error
  }
  return {
    origin,
    openUrl: issue(),
    issue,
    activate: tabs.activate,
    terminal: (...args: Parameters<typeof spaces.terminal>) => write(() => spaces.terminal(...args)),
    desktop,
    app,
    async prepareUpgrade() {
      requireThat(!closed && !upgrading && !writes, 'workspace_busy')
      upgrading = true
      try {
        await spaces.prepareUpgrade()
        requireThat(!closed, 'workspace_busy')
      } catch {
        upgrading = false
        throw new TreesError('workspace_busy')
      }
    },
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
