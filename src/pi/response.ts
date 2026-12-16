import { requireThat, TreesError } from '../core/ledger.ts'

export interface ResponseLimits {
  maxBytes?: number
  idleMs?: number
}

// Per provider request. Measure the decoded byte stream, not the advertised size.
// Only time waits for headers or a chunk. Queue, tool and UI time do not count.
export function responseGuard(
  fetcher: typeof fetch,
  { maxBytes = 32 * 1024 * 1024, idleMs = 300_000 }: ResponseLimits = {},
) {
  requireThat(
    Number.isSafeInteger(maxBytes) &&
      maxBytes > 0 &&
      Number.isSafeInteger(idleMs) &&
      idleMs > 0 &&
      idleMs <= 2147483647,
    'invalid_limit',
  )
  let problem: string | undefined
  const request: typeof fetch = async (input, init) => {
    const abort = new AbortController()
    const signal = init?.signal ? AbortSignal.any([init.signal, abort.signal]) : abort.signal
    function stop(code: string) {
      problem = code
      const error = new TreesError(code)
      abort.abort(error)
      return error
    }
    function wait<T>(read: () => Promise<T>) {
      signal.throwIfAborted()
      return new Promise<T>((resolve, reject) => {
        function cancelled() {
          reject(signal.reason)
          clearTimeout(timer)
        }
        const timer = setTimeout(() => stop('provider_timeout'), idleMs)
        signal.addEventListener('abort', cancelled, { once: true })
        function cleanup() {
          clearTimeout(timer)
          signal.removeEventListener('abort', cancelled)
        }
        try {
          read().then(resolve, reject).finally(cleanup)
        } catch (e) {
          cleanup()
          reject(e)
        }
      })
    }
    const response = await wait(() => fetcher(input, { ...init, signal }))
    if (!response.body) return response
    const reader = response.body.getReader()
    let received = 0
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await wait(() => reader.read())
          if (done) {
            controller.close()
            return
          }
          received += value.length
          if (received > maxBytes) throw stop('provider_too_large')
          controller.enqueue(value)
        } catch (e) {
          controller.error(e)
          void reader.cancel(e).catch(() => {})
        }
      },
      cancel(reason) {
        return reader.cancel(reason)
      },
    })
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
  return { request, problem: () => problem }
}
