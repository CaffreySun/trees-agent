import { interruptible } from '../../core/async.ts'
import { fingerprint, id, requireThat, TreesError } from '../../core/ledger.ts'
import type { PluginAction, PluginRequest, PluginStep, PluginTarget } from '../../protocol/plugins.ts'

export type Ask = (request: PluginRequest) => Promise<unknown>
type Output = ReturnType<typeof Promise.withResolvers<PluginStep>>
type Operation = {
  key: string
  digest: string
  stop: AbortController
  result: Promise<PluginStep>
  answer?: { token: string; reply: (value: unknown) => void }
  previous?: string
  finished?: boolean
}
export const noWindow: Ask = async () => {
  throw new TreesError('interaction_required')
}

// Serialize the full branch handler, including effects made before ctx.save().
// An interaction may return multiple prompt steps. Hold its place until the
// handler finishes, while replies, cancellation and read-only views stay live.
export function pluginWork() {
  const tails = new Map<string, Promise<void>>()
  let running = 0
  async function run<T>(
    instance: string,
    target: PluginTarget,
    signal: AbortSignal,
    handler: () => Promise<T>,
  ) {
    const key = target.branch ? JSON.stringify([instance, target.session, target.branch]) : undefined
    const prior = key ? tails.get(key) : undefined
    const done = Promise.withResolvers<void>()
    if (key) {
      // Cancelling the middle of a queue must not let later work overtake the head.
      const tail = prior ? prior.then(() => done.promise) : done.promise
      tails.set(key, tail)
      void tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key)
      })
    }
    running++
    try {
      return await interruptible({ signal }, async () => {
        if (prior) await prior
        signal.throwIfAborted()
        return handler()
      })
    } finally {
      done.resolve()
      running--
    }
  }
  return { run, busy: () => running > 0 }
}

// The plugin awaits a normal promise. Only the initiating client receives its
// prompt and token. A repeated request observes the same step, never a second run.
export function interactions() {
  const active = new Map<string, Operation>()
  function run(
    action: PluginAction,
    lifetime: AbortSignal,
    start: (ask: Ask, signal: AbortSignal) => Promise<PluginStep>,
  ): Promise<PluginStep> {
    const key = JSON.stringify([action.pluginId, action.instance, action.session, action.branch])
    const previous = active.get(action.requestId)
    requireThat(!previous || previous.key === key, 'stale_plugin')
    if (action.kind === 'cancel') {
      previous?.stop.abort()
      return Promise.resolve({ kind: 'done' })
    }
    if (action.kind === 'reply') {
      requireThat(previous, 'stale_plugin')
      if (previous.previous !== action.token) {
        requireThat(previous.answer?.token === action.token, 'stale_plugin')
        previous.previous = action.token
        const { reply } = previous.answer
        delete previous.answer
        reply(action.cancelled ? undefined : action.value)
      }
      return previous.result
    }
    const digest = fingerprint(action)
    if (previous) {
      requireThat(previous.digest === digest, 'stale_plugin')
      return previous.result
    }
    // Keep completed receipts bounded without evicting an unanswered question.
    if (active.size >= 128) {
      for (const [requestId, item] of active) {
        if (item.finished) active.delete(requestId)
        if (active.size < 96) break
      }
    }
    requireThat(active.size < 256, 'plugin_busy')
    let output: Output = Promise.withResolvers<PluginStep>()
    const stop = new AbortController()
    const signal = AbortSignal.any([lifetime, stop.signal])
    const op: Operation = { key, digest, stop, result: output.promise }
    active.set(action.requestId, op)
    let timer: NodeJS.Timeout | undefined
    const abort = () => {
      if (op.finished) return
      op.finished = true
      clearTimeout(timer)
      op.answer?.reply(undefined)
      delete op.answer
      output.reject(new TreesError('stale_plugin'))
    }
    signal.addEventListener('abort', abort, { once: true })
    async function ask(request: PluginRequest) {
      signal.throwIfAborted()
      requireThat(!op.answer && !op.finished, 'plugin_busy')
      const answer = Promise.withResolvers<unknown>()
      const token = id()
      timer = setTimeout(() => stop.abort(), 30 * 60_000)
      timer.unref()
      op.answer = {
        token,
        reply(value) {
          clearTimeout(timer)
          if (!signal.aborted) {
            output = Promise.withResolvers<PluginStep>()
            op.result = output.promise
          }
          answer.resolve(value)
        },
      }
      output.resolve({ kind: 'prompt', token, request: structuredClone(request) })
      const value = await answer.promise
      signal.throwIfAborted()
      return value
    }
    start(ask, signal)
      .then(
        (result) => output.resolve(result),
        (error) => output.reject(error),
      )
      .finally(() => {
        op.finished = true
        signal.removeEventListener('abort', abort)
        clearTimeout(timer)
      })
    return op.result
  }
  return { run }
}
