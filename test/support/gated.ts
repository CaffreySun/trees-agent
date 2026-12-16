import { setTimeout as pause } from 'node:timers/promises'
import type { Session } from '../../src/sdk/index.ts'

// Preserve each real SSE line, holding only the remainder of the stream after
// the first visible text or tool request. No mock content or replay.
export function gated(transport: typeof fetch) {
  const queue = new Map<string, PromiseWithResolvers<void>>()
  function hold(branch: string) {
    const lock = Promise.withResolvers<void>()
    queue.set(branch, lock)
    return () => lock.resolve()
  }
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const { messages } = JSON.parse(String(init?.body))
    const branch = [...queue.keys()].find((id) => messages[0].content.includes(id))
    const lock = branch ? queue.get(branch) : undefined
    if (!lock || !branch) return transport(url, init)
    queue.delete(branch)
    const response = await transport(url, init)
    if (!response.body || !response.ok) return response
    let fragment = '',
      paused = false
    init?.signal?.addEventListener('abort', () => lock.resolve(), { once: true })
    const body = response.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(
        new TransformStream<string, string>({
          async transform(data, controller) {
            const lines = (fragment + data).split(/(?<=\n)\r?\n/)
            fragment = lines.pop() ?? ''
            for (const line of lines) {
              if (!line.trim()) continue
              controller.enqueue(line + '\n')
              if (paused || !line.startsWith('data:') || line.includes('[DONE]')) continue
              const delta = JSON.parse(line.slice(5)).choices?.[0]?.delta
              if (delta?.tool_calls?.length || delta?.content) {
                paused = true
                if (!init?.signal?.aborted) await lock.promise
              }
            }
          },
          flush(controller) {
            if (fragment) controller.enqueue(fragment)
          },
        }),
      )
      .pipeThrough(new TextEncoderStream())
    return new Response(body, { headers: response.headers, status: response.status })
  }
  return { fetch, hold }
}
export async function until<T>(read: () => Promise<T | undefined | false>, label: string) {
  const start = Date.now()
  for (;;) {
    const result = await read()
    if (result) return result
    if (Date.now() - start > 90000) throw Error('等候超时 ' + label)
    await pause(20)
  }
}
export function active(s: Session, branch: string) {
  return until(async () => {
    const last = (await s.history({ current: branch })).at(-1)
    return last?.inProgress && last
  }, '首段输出')
}
