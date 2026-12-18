import { setTimeout as delay } from 'node:timers/promises'
import { TreesError, type Turn } from '../core/index.ts'
import { checkedRetry } from '../policy/connections.ts'
import { defaultRetry, maxInterval, type RetrySettings } from '../policy/retry.ts'

// One model request, before any message or tool has been published. Each
// attempt uses its own transport and releases its stream slot before waiting.
export function attempts(retry: RetrySettings = defaultRetry) {
  const { count, interval } = checkedRetry(retry)
  let status = 0,
    retryAfter = 0,
    network = false,
    published = false
  function canRetry(error: unknown) {
    if (published || !(error instanceof TreesError)) return false
    if (
      ![
        'provider_failed',
        'provider_busy',
        'provider_timeout',
        'incomplete_stream',
        'rate_limited',
      ].includes(error.code)
    )
      return false
    if (status && status >= 300) return [408, 425, 429, 500, 502, 503, 504, 529].includes(status)
    return network || error.code !== 'provider_failed'
  }
  return {
    response(r: Response) {
      status = r.status
      const header = r.headers.get('retry-after')?.trim()
      if (header) {
        const seconds = /^\d+$/.test(header)
          ? Number(header)
          : Math.ceil((Date.parse(header) - Date.now()) / 1000)
        if (seconds > 0) retryAfter = seconds
      }
    },
    offline(error: unknown) {
      network =
        error instanceof Error &&
        !(error instanceof TreesError) &&
        (error instanceof TypeError ||
          /network|socket|connection|timeout|fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN/i.test(
            error.message,
          ))
    },
    published() {
      published = true
    },
    async run<T>(signal: AbortSignal, send: () => Promise<T>, progress?: Turn['retry']) {
      for (let n = 0; ; n++) {
        signal.throwIfAborted()
        try {
          return await send()
        } catch (error) {
          const wait = Math.max(interval, retryAfter)
          if (signal.aborted || n >= count || wait > maxInterval || !canRetry(error)) throw error
          status = retryAfter = 0
          network = false
          await progress?.({ attempt: n + 1, count, seconds: wait })
          await delay(wait * 1000, undefined, { signal })
          await progress?.(undefined)
        }
      }
    },
  }
}
