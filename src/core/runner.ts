import { exhausted, reserve } from './allowance.ts'
import { interruptible } from './async.ts'
import { output, writeReplacement } from './calls.ts'
import { type Plan, prepare, requestRecords } from './capacity.ts'
import { add, at } from './history.ts'
import { cancelJobs, hasReplacement, manualWork } from './jobs.ts'
import { type Draft, id, type Ledger, requireThat, TreesError } from './ledger.ts'
import { generate } from './material.ts'
import { referenceBody } from './queue.ts'
import { checkRepetition, type Streak } from './repetition.ts'
import { invoke } from './tools.ts'
import type { Branch, Options } from './types.ts'

function ready(b: Branch) {
  return !b.active && !b.stopped && !b.paused && (b.queue.length > 0 || b.continuing || b.next)
}
function register(
  d: Draft,
  branch: string,
  options: Options,
  answer?: { plan: Plan; text?: string; error?: string },
) {
  if (answer) {
    if (d.get('branches', branch).automatic !== answer.plan.id) return
    delete d.edit('branches', branch).automatic
  }
  if (!ready(d.get('branches', branch)) || hasReplacement(d, d.get('branches', branch))) return
  const b = d.edit('branches', branch)
  if (exhausted(d)) {
    b.stopped = 'call_limit'
    delete b.take
    delete b.continuing
    return
  }
  const plan = prepare(d, b, options, answer)
  if (!plan || 'material' in plan) return plan
  const { keys: batch, capacity } = plan
  reserve(d)
  const byReference = b.take?.reference
  b.queue.splice(0, batch.length)
  delete b.take
  delete b.next
  delete b.continuing
  delete b.interrupted
  b.epoch = (b.epoch ?? 0) + 1
  for (const key of batch) {
    const m = d.edit('deliveries', key)
    requireThat(m.to === branch && m.state === 'queued', 'invalid_queue')
    const { to: _, receivedAt: __, state: ___, sentAt: ____, skillBodies: _skills, ...input } = m
    add(d, b, { ...input, ...(byReference ? referenceBody(m.text) : {}), kind: 'message' })
    m.receivedAs = byReference ? 'reference' : 'text'
    m.receivedAt = at(d, b)
    m.state = 'written'
  }
  const executionId = id()
  const info = options.modelInfo?.(b.model)
  b.active = executionId
  return d.put('executions', executionId, {
    id: executionId,
    owner: branch,
    input: b.source,
    batch,
    capacity,
    finished: false,
    model: b.model,
    ...(info
      ? { modelInfo: { provider: info.provider, model: info.model, target: b.modelTarget } }
      : {}),
    thinking: b.thinking ?? options.defaultThinking?.(b.model),
  })
}
export function finish(d: Draft, key: string, error?: string) {
  if (d.get('executions', key).finished) return
  writeReplacement(d, key)
  const e = d.edit('executions', key)
  e.finished = true
  delete e.retry
  const calls = e.record ? d.get('records', e.record).calls : undefined
  if (!error && !e.record) error = 'empty_response'
  if (calls?.length && e.record) {
    if (calls.some((c) => c.state === 'running' || c.state === 'pending')) {
      error ??= 'unfinished_calls'
      for (const c of d.edit('records', e.record).calls ?? []) {
        delete c.progress
        if (c.state === 'running') c.state = c.checking ? 'aborted' : 'unknown'
        delete c.checking
        if (c.state === 'pending') c.state = 'skipped'
      }
    }
    if (!error) d.edit('branches', e.owner).next = key
  }
  if (!error) d.edit('branches', e.owner).acknowledged = e.input
  if (error) {
    e.error = error
    const b = d.edit('branches', e.owner)
    if (error !== 'process_exit') b.stopped = error
    b.interrupted = key
    if (e.record) {
      const r = d.edit('records', e.record)
      r.interrupted = true
      if (error === 'output_limit') r.truncated = true
    }
  }
  for (const b of d.all('branches')) if (b.active === key) delete d.edit('branches', b.id).active
}
export function recover(d: Draft, pauseQueues = true) {
  for (const e of d.all('executions')) if (!e.finished) finish(d, e.id, 'process_exit')
  for (const b of d.all('branches')) {
    cancelJobs(d, b)
    if (b.automatic) delete d.edit('branches', b.id).automatic
    if (((b.queue.length && pauseQueues) || b.interrupted || b.next) && !b.paused) {
      const branch = d.edit('branches', b.id)
      branch.paused = true
      delete branch.take
      delete branch.continuing
    }
  }
}
export function schedule(db: Ledger, options: Options) {
  const manual = manualWork(db, options)
  const autos = new Map<string, { id: string; controller: AbortController }>()
  const controllers = new Map<string, AbortController>()
  const pending = new Map<string, Promise<void>>()
  const streaks = new Map<string, Streak>()
  let closed = false
  const failures = new Map<string, unknown>()
  async function settle() {
    if (db.blocked || !failures.size) return
    const ids = [...failures.keys()]
    await db.write((d) => {
      for (const key of ids) {
        const b = d.find('branches', key)
        if (!b) continue
        if (b.active && d.get('executions', b.active).owner === key)
          finish(d, b.active, 'storage_interrupted')
        else if (ready(b)) d.edit('branches', key).stopped = 'storage_interrupted'
      }
    })
    for (const key of ids) failures.delete(key)
  }
  async function run(branch: string) {
    if (!options.execute || closed) return
    const start = await db.write((d) =>
      closed || !d.find('branches', branch) ? undefined : register(d, branch, options),
    )
    if (!start) return
    let execution: import('./types.ts').Execution | undefined
    if ('material' in start) {
      if (closed || db.state.find('branches', branch)?.automatic !== start.id) return
      const c = new AbortController()
      autos.set(branch, { id: start.id, controller: c })
      const result: { plan: Plan; text?: string; error?: string } = { plan: start }
      try {
        result.text = await interruptible(c, () => generate(options, start.material, c.signal))
      } catch (err) {
        result.error = err instanceof TreesError ? err.code : 'summary_failed'
      } finally {
        autos.delete(branch)
      }
      const next = await db.write((d) =>
        closed || !d.find('branches', branch) ? undefined : register(d, branch, options, result),
      )
      if (next && 'material' in next) throw new TreesError('unexpected_auto_loop')
      execution = next
    } else execution = start
    if (!execution) return
    const key = execution.id
    const controller = new AbortController()
    if (closed || db.state.get('executions', key).finished) return
    const branchRow = db.state.find('branches', branch)
    if (!branchRow) return
    controllers.set(key, controller)
    const execute = options.execute
    try {
      await interruptible(controller, () =>
        execute({
          sessionId: db.sessionId,
          branch,
          branchName: branchRow.name,
          executionId: key,
          model: execution.model,
          thinking: execution.thinking,
          signal: controller.signal,
          capacity: execution.capacity,
          records: structuredClone(requestRecords(db.state, execution.input)),
          ...output(db, key, controller.signal, options),
          invoke: (callId, textBeforeTools) =>
            invoke(db, options, key, callId, controller.signal, textBeforeTools),
        }),
      )
      const streak = await db.write((d) => {
        finish(d, key)
        return checkRepetition(d, key, streaks.get(branch))
      })
      if (streak) streaks.set(branch, streak)
      else streaks.delete(branch)
    } catch (e) {
      // A failed save can interrupt a batch while sibling tools are still awaiting permission.
      controller.abort()
      await db.write((d) => finish(d, key, e instanceof TreesError ? e.code : 'execution_failed'))
    } finally {
      controllers.delete(key)
    }
  }
  function wake() {
    for (const [branch, handle] of autos)
      if (db.state.find('branches', branch)?.automatic !== handle.id) handle.controller.abort()
    for (const [key, c] of controllers) if (db.state.get('executions', key).finished) c.abort()
    if (closed || db.blocked) return
    manual.wake(pending, wake)
    if (!options.execute) return
    for (const b of db.state.all('branches')) {
      if (hasReplacement(db.state, b) || !ready(b) || pending.has(b.id) || failures.has(b.id)) continue
      const work = Promise.resolve()
        .then(() => run(b.id))
        .catch(async (e) => {
          failures.set(b.id, e)
          try {
            await settle()
          } catch {
            /* A later reconcile can retry the interrupted save. */
          }
        })
        .finally(() => {
          pending.delete(b.id)
          wake()
        })
      pending.set(b.id, work)
    }
  }
  const off = db.subscribe(wake)
  async function idle() {
    do {
      await db.tail
      wake()
      await Promise.all([...pending.values()])
    } while (pending.size)
    if (manual.failures.size) throw manual.failures.values().next().value
    if (failures.size) throw failures.values().next().value
  }
  const saveProblem = () => db.blocked || !!failures.size || !!manual.failures.size
  return {
    idle,
    busy: (includeStorage = false) =>
      pending.size > 0 || controllers.size > 0 || autos.size > 0 || (includeStorage && saveProblem()),
    async reconcile() {
      try {
        await db.reconcile()
      } finally {
        await settle()
        await manual.reconcile()
        wake()
      }
    },
    get saveProblem() {
      return saveProblem()
    },
    interrupt(branch: string) {
      manual.abort(branch)
      autos.get(branch)?.controller.abort()
      // The branch may already be hidden by a deletion commit, so look up
      // executions by owner instead of reading its active pointer afterwards.
      for (const [key, controller] of controllers) {
        if (db.state.find('executions', key)?.owner === branch) controller.abort()
      }
    },
    async close() {
      closed = true
      if (!db.closed && !db.blocked && (controllers.size || pending.size))
        await db.write((d) => recover(d))
      manual.abort()
      for (const handle of autos.values()) handle.controller.abort()
      for (const c of controllers.values()) c.abort()
      off()
      await idle()
      db.closed = true
    },
  }
}
