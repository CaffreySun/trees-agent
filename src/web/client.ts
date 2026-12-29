import type { Attachment } from '../core/index.ts'
import type { Accepted, CommandBody, Snapshot } from '../protocol/index.ts'
import type { GlobalMcpRoutes } from '../protocol/mcp.ts'
import type { GlobalPluginChange } from '../protocol/plugin-packages.ts'
import { describeCode, t } from './locale.ts'
import type { GlobalSettings } from './types.ts'

type Target = string | { id: string; grant?: string } | { scope: 'global'; grant: string }

const key = 'trees.tab-access'
const browserKey = 'trees.browser'
let access = ''
let browser = ''
export class Fault extends Error {
  readonly status: number
  constructor(code: string, status = 0) {
    super(code)
    this.status = status
  }
}
export function expired(e: unknown) {
  return e instanceof Fault && e.message === 'access_denied'
}
export function uncertain(e: unknown) {
  return e instanceof Fault && (!e.status || e.status >= 500)
}
export function browserLogin() {
  return !!browser && !access
}
function leave() {
  sessionStorage.removeItem(key)
  sessionStorage.removeItem('trees.location')
  location.replace('/')
}
function storedProof() {
  const value = localStorage.getItem(browserKey) ?? ''
  return /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(value) ? value : ''
}
window.addEventListener('storage', (event) => {
  if (event.key === browserKey && event.newValue === null && browserLogin()) leave()
})
export async function disconnect() {
  await request('', '/logout', { confirmed: true })
  if (browserLogin()) localStorage.removeItem(browserKey)
  leave()
}
export async function pair(code?: string) {
  const fragment = new URLSearchParams(location.hash.slice(1))
  const ticket = code?.trim().split('#pair=').at(-1) ?? fragment.get('pair')
  if (location.hash || location.search) history.replaceState(null, '', location.pathname)
  if (!ticket) {
    browser = storedProof()
    access = sessionStorage.getItem(key) ?? ''
    return
  }
  // Two launch links can open concurrently in a new browser profile. Finish
  // persisting the first login before the next tab chooses its origin proof.
  const exchange = () => signIn(ticket, !!code)
  if (navigator.locks) return navigator.locks.request('trees:browser-login', exchange)
  return exchange()
}
async function signIn(ticket: string, manual: boolean) {
  const previous = storedProof()
  browser = previous || crypto.randomUUID()
  access = ''
  try {
    const data = await request<{ token?: string }>('', '/pair', { ticket })
    if (data.token) {
      // Standalone foreground services have no background login store.
      access = data.token
      sessionStorage.setItem(key, access)
    } else {
      sessionStorage.removeItem(key)
      localStorage.setItem(browserKey, browser)
    }
  } catch (error) {
    browser = previous
    // An old bookmark may contain an already consumed ticket. Only the
    // authenticated directory request can establish whether we're still signed in.
    if (manual || !previous || (!expired(error) && !uncertain(error))) throw error
  }
}
function target(workspace: Target) {
  const global = typeof workspace !== 'string' && 'scope' in workspace
  const id = typeof workspace === 'string' ? workspace : global ? undefined : workspace.id
  return {
    global,
    headers: {
      ...(access
        ? { Authorization: 'Bearer ' + access }
        : browser
          ? { 'X-Trees-Browser': browser }
          : {}),
      ...(id ? { 'X-Trees-Workspace': id } : {}),
      ...(typeof workspace !== 'string' && workspace.grant ? { 'X-Trees-Grant': workspace.grant } : {}),
    },
  }
}
async function call(
  workspace: Target,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  method?: string,
) {
  let response: Response
  try {
    const { global, headers } = target(workspace)
    response = await fetch((global ? '/v1/global' : '/v1') + path, {
      mode: 'same-origin',
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive:
        path === '/workspaces/location' ||
        (path === '/plugins/action' &&
          typeof body === 'object' &&
          body !== null &&
          'kind' in body &&
          body.kind === 'cancel'),
      redirect: 'error',
      cache: 'no-store',
      signal,
    })
  } catch {
    signal?.throwIfAborted()
    throw new Fault('offline')
  }
  if (!response.ok) {
    const problem = await response.json().catch(() => ({ code: 'network_error' }))
    throw new Fault(problem.code ?? 'network_error', response.status)
  }
  return response
}
export async function uploadAttachment(space: Target, file: File): Promise<Attachment> {
  let response: Response
  const { global, headers } = target(space)
  const query = new URLSearchParams({
    name: file.name || t('common.attachment.default'),
    mime: file.type || 'application/octet-stream',
  })
  try {
    response = await fetch((global ? '/v1/global' : '/v1') + '/attachments?' + query, {
      mode: 'same-origin',
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/octet-stream',
      },
      body: file,
      redirect: 'error',
      cache: 'no-store',
    })
  } catch {
    throw new Fault('offline')
  }
  if (!response.ok) {
    const problem = await response.json().catch(() => ({ code: 'network_error' }))
    throw new Fault(problem.code ?? 'network_error', response.status)
  }
  try {
    return (await response.json()) as Attachment
  } catch {
    throw new Fault('incomplete_reply')
  }
}
export async function attachmentBlob(space: Target, id: string): Promise<Blob> {
  const response = await call(
    space,
    '/attachments/' + encodeURIComponent(id),
    undefined,
    undefined,
    'GET',
  )
  try {
    return await response.blob()
  } catch {
    throw new Fault('incomplete_reply')
  }
}
export async function request<T>(
  workspace: Target,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  method?: string,
): Promise<T> {
  const response = await call(workspace, path, body, signal, method)
  try {
    return (await response.json()) as T
  } catch {
    throw new Fault('incomplete_reply')
  }
}
const globalPaths = [
  '/appearance',
  '/language',
  '/presets',
  '/credentials',
  '/credentials/forget',
  '/connections',
  '/connections/batch',
  '/connections/model',
  '/connections/local-models',
  '/connections/models',
  '/connections/probe',
  '/default',
  '/retry',
  '/mcp',
  '/mcp/preview',
  '/mcp/export',
  '/plugins',
] as const
type GlobalPath = (typeof globalPaths)[number]
// Keep the path and body paired even when the caller specifies the reply type.
type GlobalRequestArgs = {
  [P in GlobalPath]: P extends keyof GlobalMcpRoutes
    ? [path: P, body: GlobalMcpRoutes[P]['body'], signal?: AbortSignal, method?: 'POST']
    : P extends '/plugins'
      ? [path: P, body: GlobalPluginChange, signal?: AbortSignal, method?: 'POST']
      : [path: P, body?: unknown, signal?: AbortSignal, method?: string]
}[GlobalPath]

export function globalRequest<T>(
  global: Pick<GlobalSettings, 'scope' | 'grant'>,
  ...args:
    | GlobalRequestArgs
    | [path: '/mcp' | '/plugins', body?: undefined, signal?: AbortSignal, method?: 'GET']
): Promise<T>
export async function globalRequest<T>(
  global: Pick<GlobalSettings, 'scope' | 'grant'>,
  path: GlobalPath,
  body?: unknown,
  signal?: AbortSignal,
  method?: string,
): Promise<T> {
  if (global.scope !== 'global' || !global.grant || !globalPaths.includes(path))
    throw new Fault('access_denied', 403)
  return request<T>({ scope: 'global', grant: global.grant }, path, body, signal, method)
}
export function sessionPath(id: string) {
  return '/sessions/' + encodeURIComponent(id)
}
export const command = (
  space: Target,
  s: Snapshot,
  body: CommandBody,
  operationId = crypto.randomUUID() as string,
  epoch?: string,
) =>
  request<Accepted>(space, sessionPath(s.sessionId) + '/commands', {
    sessionId: s.sessionId,
    epoch: epoch ?? s.epoch,
    operationId,
    modelGuard:
      body.kind === 'send'
        ? s.branches.find((b) => b.id === body.to)?.actions.find((a) => a.kind === 'model')?.guard
        : undefined,
    body,
  })
export async function events<T>(
  workspace: string,
  path: string,
  signal: AbortSignal,
  accept: (frame: T) => void,
) {
  const res = await call(workspace, path, undefined, signal)
  if (!res.body) throw new Fault('offline')
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let carry = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) throw new Fault('offline')
      const lines = (carry + value).split('\n')
      carry = lines.pop() ?? ''
      for (const line of lines) if (line.startsWith('data:')) accept(JSON.parse(line.slice(5)))
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
export function describe(error: unknown) {
  const code = error instanceof Error ? error.message : String(error)
  return describeCode(code)
}
