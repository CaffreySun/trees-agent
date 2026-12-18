import { z } from 'zod'
import { id, requireThat } from '../core/ledger.ts'
import { key, parse } from './validate.ts'

type Outcome = 'switched' | 'busy' | 'missing'
type WindowLink = { client: string; send: (event: unknown) => void; order: number }
export function windows(active: (client: string) => boolean) {
  const connected = new Map<string, WindowLink>()
  const pending = new Map<string, { window: string; finish: (result: Outcome) => void }>()
  let order = 0
  function owned(client: string, window: string) {
    const entry = connected.get(window)
    requireThat(entry?.client === client && active(client), 'stale_window')
    return entry
  }
  return {
    connect(client: string, send: WindowLink['send']) {
      const window = id()
      connected.set(window, { client, send, order: ++order })
      send({ type: 'connected', window })
      return () => {
        connected.delete(window)
        for (const wait of pending.values()) if (wait.window === window) wait.finish('missing')
      }
    },
    focus(client: string, input: unknown) {
      const { window } = parse(z.strictObject({ window: key }), input)
      owned(client, window).order = ++order
      return { ok: true }
    },
    ack(client: string, input: unknown) {
      const { window, request, accept } = parse(
        z.strictObject({ window: key, request: key, accept: z.boolean() }),
        input,
      )
      owned(client, window)
      const wait = pending.get(request)
      requireThat(wait?.window === window, 'stale_window')
      wait.finish(accept ? 'switched' : 'busy')
      return { ok: true }
    },
    async activate(workspace?: string): Promise<Outcome> {
      const destination = [...connected]
        .filter(([, w]) => active(w.client))
        .sort((a, b) => b[1].order - a[1].order)[0]
      if (!destination) return 'missing'
      const [window, link] = destination
      const request = id()
      return new Promise((resolve) => {
        const timer = setTimeout(() => finish('missing'), 1800)
        function finish(result: Outcome) {
          clearTimeout(timer)
          pending.delete(request)
          resolve(result)
        }
        pending.set(request, { window, finish })
        link.send({ type: 'activate', workspace, request })
      })
    },
  }
}
