import { checkTool } from './events.ts'
import { add, at } from './history.ts'
import { type Draft, type Ledger, requireThat } from './ledger.ts'
import { savePage } from './pages.ts'
import { checkPluginValue } from './plugin-state.ts'
import type { Execution, Options, Turn } from './types.ts'

export function activeCall(d: Draft, e: Execution, callId: string) {
  requireThat(e.record && !e.finished, 'inactive_execution')
  const call = d.edit('records', e.record).calls?.find((c) => c.id === callId)
  requireThat(call, 'unknown_call')
  return call
}
export function replacementResult(d: Draft, id: string) {
  const x = d.get('replacements', id)
  return { record: x.record, source: x.after, mode: x.mode, original: x.range.source }
}
// A replaced running response survives on other paths. The committed replacement
// is the receipt, including when shutdown wins the race with normal write-back.
export function writeReplacement(d: Draft, key: string) {
  const e = d.get('executions', key)
  const link = e.pendingReplacement
  if (!link) return
  const call = activeCall(d, e, link.callId)
  requireThat(call.state === 'running' && call.name === 'compress_context', 'corrupt_replacement_call')
  call.state = 'done'
  call.text = JSON.stringify(replacementResult(d, link.replacement))
  delete d.edit('executions', key).pendingReplacement
}
export function output(
  db: Ledger,
  key: string,
  signal: AbortSignal,
  options: Options,
): Pick<Turn, 'progress' | 'respond' | 'startCall' | 'checkTool' | 'finishCall' | 'retry'> {
  function update<T>(apply: (d: Draft, e: Execution) => T) {
    if (signal.aborted) return Promise.resolve(false as const)
    return db.write((d) => {
      const e = d.get('executions', key)
      if (e.finished || signal.aborted) return false as const
      if (e.record && at(d, d.get('branches', e.owner)).record !== e.record) return false as const
      return apply(d, e)
    })
  }
  // Pi can dispatch a batch in parallel. Keep later calls from the same
  // plugin pending until the preceding result is durably visible.
  function waitForEarlier(callId: string) {
    const record = db.state.get('executions', key).record
    if (!record || signal.aborted) return
    const waiting = () => {
      const calls = db.state.get('records', record).calls ?? []
      const index = calls.findIndex((call) => call.id === callId)
      const plugin = calls[index]?.pluginId
      return (
        plugin &&
        calls.some(
          (call, i) =>
            i < index &&
            call.pluginId === plugin &&
            (call.state === 'pending' || call.state === 'running'),
        )
      )
    }
    if (!waiting()) return
    return new Promise<void>((resolve) => {
      function done() {
        off()
        signal.removeEventListener('abort', done)
        resolve()
      }
      const off = db.subscribe(() => {
        if (!waiting()) done()
      })
      signal.addEventListener('abort', done, { once: true })
    })
  }
  return {
    retry(waiting) {
      return update((d) => {
        const e = d.edit('executions', key)
        if (waiting) e.retry = { ...waiting }
        else delete e.retry
        return true
      })
    },
    progress(callId, text, authorization) {
      const decision = authorization && { ...authorization }
      return update((d, e) => {
        const c = activeCall(d, e, callId)
        if (c.state !== 'running') return false
        c.progress = text.slice(-1024)
        if (decision) c.authorization = decision
        return true
      })
    },
    respond(text, requests = [], activity) {
      const calls = structuredClone(requests)
      return update((d, execution) => {
        requireThat(activity || text || calls.length, 'empty_response')
        const e = execution.record ? execution : d.edit('executions', key)
        if (!e.record)
          e.record = add(d, d.edit('branches', e.owner), {
            kind: 'response',
            executionId: key,
            text: '',
          })
        const r = d.edit('records', e.record)
        if (activity) r.activity = activity
        if (calls.length) delete r.activity
        r.text += text
        for (const call of calls) {
          requireThat(call.id && call.name && !r.calls?.some((c) => c.id === call.id), 'invalid_call')
          r.calls ??= []
          r.calls.push({ ...call, state: 'pending' })
        }
        return e.record
      })
    },
    async startCall(callId, needsCheck) {
      const prior = waitForEarlier(callId)
      if (prior) await prior
      return update((d, e) => {
        const call = activeCall(d, e, callId)
        requireThat(call.state === 'pending', 'already_started')
        call.state = 'running'
        if (needsCheck && options.beforeTool) call.checking = true
        return true
      })
    },
    checkTool: (id, args) => checkTool(db, options, key, id, args, signal),
    finishCall(callId, outcome) {
      const { snapshot, ...value } = structuredClone(outcome)
      return update((d, e) => {
        const call = activeCall(d, e, callId)
        // Missing tools and invalid arguments fail during preparation, before
        // a function has started or a plugin check could be requested.
        requireThat(
          call.state === 'running' || (call.state === 'pending' && value.state === 'error'),
          'not_running',
        )
        delete call.progress
        delete call.checking
        Object.assign(call, savePage(d, options, e, call, value))
        if (call.pluginId && snapshot !== undefined) {
          checkPluginValue(snapshot)
          call.snapshot = snapshot
        }
        return true
      })
    },
  }
}
