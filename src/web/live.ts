import { useEffect, useRef, useState } from 'react'
import { type Frame, receive, type Snapshot } from '../protocol/index.ts'
import { describe, events, expired, Fault, request, sessionPath } from './client.ts'
import { projectLabels } from './state/projects.ts'
import type {
  Appearance,
  GlobalSettings,
  Language,
  Listing,
  LocalFolder,
  Position,
  Space,
} from './types.ts'

export function useLoad<T>(
  key: string | undefined,
  get: (signal: AbortSignal) => Promise<T>,
  revision?: string | number,
) {
  type Query = { get: typeof get; revision?: string | number }
  const fn = useRef(get)
  fn.current = get
  const refresh = useRef<(q: Query) => void>(() => {})
  const [state, set] = useState<{
    key?: string
    revision?: string | number
    value?: T
    error?: string
    code?: string
  }>({})
  useEffect(() => {
    if (!key) return
    const abort = new AbortController()
    // A newer revision does not invalidate the page. Keep one in-flight read
    // and one request for the latest version, cancelling only on navigation.
    let busy = false,
      queued: Query | undefined
    refresh.current = async (query) => {
      queued = query
      if (busy || abort.signal.aborted) return
      busy = true
      do {
        const request: Query = queued
        queued = undefined
        try {
          const value = await request.get(abort.signal)
          if (!abort.signal.aborted) set({ key, revision: request.revision, value })
        } catch (e) {
          if (!abort.signal.aborted)
            set((old) => ({
              key,
              value: old.key === key ? old.value : undefined,
              error: describe(e),
              code: e instanceof Fault ? e.message : undefined,
            }))
        }
      } while (queued && !abort.signal.aborted)
      busy = false
    }
    return () => abort.abort()
  }, [key])
  useEffect(() => {
    if (key) refresh.current({ get: fn.current, revision })
  }, [key, revision])
  return key === state.key ? state : {}
}
export interface Directory {
  serviceVersion?: string
  workbench?: { location?: Position; unavailable: boolean }
  folders: LocalFolder[]
  firstRun: boolean
  global?: GlobalSettings
  appearance: Appearance
  language: Language
  managed: boolean
  canChooseDirectory: boolean
  single: boolean
  recent: string[]
  recentUnavailable: boolean
  unavailable: { id: string; grant: string; directory: string }[]
}
async function directory(signal: AbortSignal): Promise<Directory> {
  const { spaces, ...desktop } = await request<
    Omit<Directory, 'folders' | 'appearance' | 'language'> & { spaces: Space[] }
  >('', '/desktop', undefined, signal)
  // An older trusted host can still supply display preferences. Untrusted
  // workspaces cannot read them, so use the browser defaults there.
  const appearance: Appearance =
    desktop.global?.appearance ??
    (spaces[0]?.trusted
      ? await request<Appearance>(spaces[0], '/appearance', undefined, signal)
      : {
          revision: 0,
          value: {
            theme: 'auto',
            text: { font: 'system', px: 15 },
            code: { font: 'monospace', px: 14 },
          },
        })
  const language: Language =
    desktop.global?.language ??
    (spaces[0]?.trusted
      ? await request<Language>(spaces[0], '/language', undefined, signal)
      : { revision: 0, value: 'auto' })
  async function list(id: string, archived = false) {
    const rows: Listing['items'] = []
    let cursor = ''
    do {
      const data: Listing = await request(
        id,
        '/sessions?limit=500&archived=' +
          archived +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
        undefined,
        signal,
      )
      rows.push(...data.items)
      cursor = data.cursor ?? ''
    } while (cursor)
    return rows
  }
  const labels = projectLabels(spaces.map((space) => space.root))
  const folders = await Promise.all(
    spaces.map(async (space, i) => ({
      space: { ...space, label: labels[i] },
      active: await list(space.id),
      archive: await list(space.id, true),
    })),
  )
  return { folders, appearance, language, ...desktop }
}

type ConnectionState = 'pending' | 'ready' | 'offline' | 'expired' | 'missing'
type Feed<T> = { value?: T; status: ConnectionState; error?: string; key: string }
type Listen<T> = (value: T, signal: AbortSignal, update: () => void, ready: () => void) => Promise<void>
// Tabs on one loopback origin share the browser's HTTP/1 connection pool.
// Reserve capacity for ordinary requests. A lock carries no token or session data.
async function subscribe(
  signal: AbortSignal,
  stream: () => Promise<void>,
  update: () => void,
  ready: () => void,
) {
  const locks = navigator.locks
  if (locks) {
    for (let i = 0; i < 4; i++) {
      if (signal.aborted) return
      const used = await locks.request('trees:stream:' + i, { ifAvailable: true }, async (lock) => {
        if (!lock) return false
        if (!signal.aborted) await stream()
        return true
      })
      if (used) return
    }
  }
  if (signal.aborted) return
  // The initial snapshot has already succeeded. Only re-read it, never submit a command.
  ready()
  update()
  const timer = window.setInterval(update, 1000)
  signal.addEventListener('abort', () => window.clearInterval(timer), { once: true })
}
// One read at a time per subscription. A changed version during a read schedules one more read.
function useFeed<T>(
  key: string,
  auth: number,
  read: (signal: AbortSignal) => Promise<T>,
  listen: Listen<T>,
) {
  const source = useRef({ read, listen })
  source.current = { read, listen }
  const [data, set] = useState<Feed<T>>({ key: '', status: 'pending' })
  const refresh = useRef(() => {})
  useEffect(() => {
    if (!key || !auth) return
    const current = source.current
    let stopped = false,
      retry = 250,
      controller: AbortController
    let restart: number | undefined, timer: number | undefined
    function status(value: ConnectionState, error?: string) {
      set((old) => ({
        key,
        value: value !== 'missing' && old.key === key ? old.value : undefined,
        status: value,
        error,
      }))
    }
    function connect() {
      controller = new AbortController()
      const { signal } = controller
      let reading = false,
        dirty = false
      function fail(error: unknown) {
        if (stopped || signal.aborted) return
        controller.abort()
        window.clearTimeout(timer)
        timer = undefined
        if (expired(error)) {
          status('expired')
          return
        }
        if (
          error instanceof Fault &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 409 &&
          error.message !== 'missing_workspace' &&
          error.message !== 'workspace_changed'
        ) {
          status('missing', describe(error))
          return
        }
        if (error instanceof Fault && error.message === 'resync') retry = 0
        else status('offline', describe(error))
        restart = window.setTimeout(connect, retry)
        retry = Math.min(5000, Math.max(250, retry * 2))
      }
      function update() {
        if (stopped || signal.aborted) return
        dirty = true
        if (timer !== undefined || reading) return
        timer = window.setTimeout(async () => {
          timer = undefined
          reading = true
          dirty = false
          try {
            const value = await current.read(signal)
            if (!signal.aborted) set((old) => ({ ...old, key, value }))
          } catch (e) {
            fail(e)
          } finally {
            reading = false
            if (dirty) update()
          }
        }, 55)
      }
      refresh.current = update
      current
        .read(signal)
        .then((value) => {
          if (signal.aborted) return
          set({ value, status: 'pending', key })
          function ready() {
            if (!signal.aborted) {
              status('ready')
              retry = 250
            }
          }
          return subscribe(signal, () => current.listen(value, signal, update, ready), update, ready)
        })
        .catch(fail)
    }
    connect()
    return () => {
      stopped = true
      controller.abort()
      window.clearTimeout(timer)
      window.clearTimeout(restart)
    }
  }, [key, auth])
  const feed: Feed<T> = data.key === key ? data : { key, status: 'pending' }
  return { ...feed, refresh: () => refresh.current() }
}
type WindowEvent =
  | { type: 'connected'; window: string }
  | { type: 'catalog' }
  | { type: 'activate'; workspace?: string; request: string }
export function useDirectory(auth: number, activate: (workspace: string) => void) {
  const select = useRef(activate)
  select.current = activate
  return useFeed('directory', auth, directory, (_, signal, update, ready) => {
    let handle = ''
    function focus() {
      if (handle) request('', '/windows/focus', { window: handle }, signal).catch(() => {})
    }
    window.addEventListener('focus', focus, { signal })
    return events<WindowEvent>('', '/events', signal, (frame) => {
      if (frame.type === 'connected') {
        handle = frame.window
        if (document.hasFocus()) focus()
        ready()
      } else if (frame.type === 'activate') {
        const accept = !frame.workspace || !document.querySelector('dialog[open]')
        request('', '/windows/ack', { window: handle, request: frame.request, accept }, signal)
          .then(() => {
            if (!signal.aborted && accept) {
              if (frame.workspace) select.current(frame.workspace)
              update()
              window.focus()
            }
          })
          .catch(() => {})
      }
      update()
    })
  })
}
export function useSnapshot(workspace: string, session: string, auth: number, grant?: string) {
  const base = sessionPath(session)
  return useFeed<Snapshot>(
    session ? workspace + '/' + session + '/' + (grant ?? '') : '',
    auth,
    (signal) => request(workspace, base + '/snapshot', undefined, signal),
    (value, signal, update, ready) => {
      const cursor = { sessionId: session, epoch: value.epoch, version: value.version }
      return events<Frame>(
        workspace,
        base + '/events?epoch=' + cursor.epoch + '&version=' + cursor.version,
        signal,
        (f) => {
          const decision = receive(cursor, f)
          if (decision === 'reload') throw new Fault('resync')
          if (decision === 'live') ready()
          if (decision === 'apply' && f.type === 'change') {
            cursor.version = f.change.version
            update()
          }
        },
      )
    },
  )
}
