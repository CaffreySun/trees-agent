import type { AssistantMessageEventStream } from '@earendil-works/pi-ai'
import { TreesError } from '../core/index.ts'
// A slot belongs to a model stream. Keeping it until the end of a tool batch
// would deadlock an ask_context call in a workspace with parallelism one.
export function limiter(max: number) {
  if (!Number.isSafeInteger(max) || max < 1) throw new TreesError('invalid_parallelism')
  let available = max
  const waiting = new Set<() => void>()
  function release() {
    const next = waiting.values().next().value
    if (next) next()
    else available++
  }
  function acquire(signal: AbortSignal) {
    signal.throwIfAborted()
    if (available > 0) {
      available--
      return
    }
    return new Promise<void>((resolve, reject) => {
      function granted() {
        waiting.delete(granted)
        signal.removeEventListener('abort', abort)
        resolve()
      }
      function abort() {
        waiting.delete(granted)
        reject(new TreesError('aborted'))
      }
      waiting.add(granted)
      signal.addEventListener('abort', abort, { once: true })
    })
  }
  return async (signal: AbortSignal, send: () => AssistantMessageEventStream) => {
    await acquire(signal)
    let done = false
    function finish() {
      if (done) return
      done = true
      signal.removeEventListener('abort', finish)
      release()
    }
    try {
      signal.throwIfAborted()
      signal.addEventListener('abort', finish, { once: true })
      const response = send()
      response.result().then(finish, finish)
      return response
    } catch (error) {
      finish()
      throw error
    }
  }
}
