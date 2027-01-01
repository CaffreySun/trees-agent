import type { Locale } from '../i18n/types.ts'
import { interruptible } from './async.ts'
import { requestRecords } from './capacity.ts'
import { at, enqueue, history, manual, replace } from './history.ts'
import { language } from './language.ts'
import { type Draft, type Ledger, requireThat, TreesError, type View } from './ledger.ts'
import { generate, selected } from './material.ts'
import { checkTarget } from './queue.ts'
import type { Branch, Control, Job, Options } from './types.ts'
export function submitJob(
  d: Draft,
  cmd: Extract<Control, { range: unknown }>,
  id: string,
  options: Options,
  locale?: Locale,
) {
  const b = d.edit('branches', cmd.branch)
  const sending = cmd.kind === 'sendSummary'
  const range = manual(d, b.id, cmd.range, !sending)
  const kind = sending ? 'send' : (cmd.mode ?? 'summary')
  requireThat(kind === 'summary' || kind === 'omit' || (sending && kind === 'send'), 'invalid_mode')
  if (sending) requireThat(cmd.to !== b.id && d.find('branches', cmd.to), 'invalid_target')
  if (!sending) delete b.automatic
  const lang = locale ?? language(options)
  if (kind === 'omit' && !b.active && !hasReplacement(d, b))
    return replace(d, b.id, range, 'omit', undefined, false, lang)
  const job: Job = { id, branch: b.id, kind, focus: cmd.focus, range, language: lang }
  if (sending) {
    job.to = cmd.to
    job.sentAt = at(d, b)
  }
  d.put('jobs', id, job)
  b.jobs ??= []
  b.jobs.push(id)
  return {}
}
export function hasReplacement(s: View, b: Branch) {
  return b.jobs?.some((k) => s.get('jobs', k).kind !== 'send')
}
export function jobImpact(s: View, b: Branch) {
  return (
    b.jobs?.map((id) => {
      const { attempt, phase } = s.get('operations', id)
      return [id, attempt, phase]
    }) ?? []
  )
}
function complete(d: Draft, branch: string, id: string, phase: 'cancelled' | 'done') {
  const op = d.edit('operations', id)
  op.phase = phase
  delete op.error
  const b = d.edit('branches', branch)
  b.jobs = b.jobs?.filter((k) => k !== id)
  d.forgetJob(id)
}
export function cancelJobs(d: Draft, b: Branch) {
  for (const key of b.jobs ?? []) complete(d, b.id, key, 'cancelled')
}
// A branch deletion invalidates manual summary deliveries addressed to it.
export function cancelSendsTo(d: Draft, target: string) {
  for (const branch of d.all('branches'))
    for (const key of branch.jobs ?? []) {
      const job = d.find('jobs', key)
      if (job?.kind === 'send' && job.to === target) complete(d, branch.id, key, 'cancelled')
    }
}
export function reviseJob(d: Draft, id: string, retry: boolean) {
  const op = d.edit('operations', id)
  if (!retry) complete(d, d.get('jobs', id).branch, id, 'cancelled')
  else {
    requireThat(op.phase === 'failed', 'not_failed')
    op.phase = 'running'
    delete op.error
    op.attempt++
  }
}
function eligible(s: View, job: Job) {
  if (s.get('operations', job.id).phase !== 'running') return false
  const b = s.find('branches', job.branch)
  if (!b) return false
  if (job.kind !== 'send')
    return !b.active && b.jobs?.find((k) => s.get('jobs', k).kind !== 'send') === job.id
  const last = s.get('records', s.get('nodes', job.range.last).record)
  return !last.executionId || s.get('executions', last.executionId).finished
}
export function manualWork(db: Ledger, options: Options) {
  const live = new Map<string, { abort: AbortController; attempt: number; branch: string }>()
  const failures = new Map<string, unknown>()
  // A stop interrupts generation immediately, but storage can still reject it.
  // Keep a completed answer only for this job and attempt while that is decided.
  const interrupted = new WeakMap<Job, { attempt: number; summary?: string }>()
  async function run(job: Job, controller: AbortController, attempt: number) {
    const s = db.state
    if (controller.signal.aborted) return db.tail
    if (!eligible(s, job) || s.get('operations', job.id).attempt !== attempt) return
    const b = s.get('branches', job.branch)
    const current = (d: Draft) =>
      !controller.signal.aborted && d.get('operations', job.id).attempt === attempt && eligible(d, job)
    const previous = interrupted.get(job)
    let summary = previous?.attempt === attempt ? previous.summary : undefined
    try {
      if (previous?.attempt === attempt && !summary) {
        await db.write((d) => {
          if (current(d)) d.edit('operations', job.id).attempt++
        })
        return
      }
      if (job.kind !== 'omit' && !summary) checkTarget(options, b)
      const lines =
        job.kind === 'send' ? history(s, { source: job.range.source }) : requestRecords(s, b.source)
      const part = selected(lines, job.range)
      const purpose = job.kind
      summary ??=
        purpose === 'omit'
          ? ''
          : await interruptible(controller, () =>
              generate(
                options,
                {
                  purpose,
                  branch: b.id,
                  model: b.model,
                  thinking: b.thinking,
                  focus: job.focus,
                  records: purpose === 'send' ? part : lines,
                  selection: part.map((r) => r.id),
                },
                controller.signal,
              ),
            )
      const text = summary
      await db.write((d) => {
        if (!current(d)) return
        const op = d.edit('operations', job.id)
        if (job.kind === 'send') {
          requireThat(job.to && job.sentAt, 'invalid_target')
          op.result = enqueue(d, { to: job.to, text }, options, {
            actor: 'user',
            from: b.id,
            sentAt: job.sentAt,
            reference: job.range,
          })
        } else
          op.result = replace(
            d,
            b.id,
            job.range,
            job.kind,
            text,
            false,
            job.language ?? language(options),
          )
        complete(d, job.branch, job.id, 'done')
      })
    } catch (error) {
      if (controller.signal.aborted) return
      await db.write((d) => {
        if (!current(d)) return
        const op = d.edit('operations', job.id)
        op.phase = 'failed'
        op.error = error instanceof TreesError ? error.code : 'generation_failed'
      })
    } finally {
      if (controller.signal.aborted) {
        if (job.kind !== 'omit') interrupted.set(job, { attempt, summary })
        await db.tail
      }
    }
  }
  function abort(branch?: string) {
    for (const handle of live.values()) if (!branch || handle.branch === branch) handle.abort.abort()
  }
  function wake(pending: Map<string, Promise<void>>, again: () => void) {
    for (const [id, handle] of live) {
      const op = db.state.get('operations', id)
      if (op.phase !== 'running' || op.attempt !== handle.attempt) handle.abort.abort()
    }
    for (const b of db.state.all('branches'))
      for (const id of b.jobs ?? []) {
        if (live.has(id) || failures.has(id)) continue
        const job = db.state.get('jobs', id)
        if (!eligible(db.state, job)) continue
        const abort = new AbortController(),
          attempt = db.state.get('operations', id).attempt
        live.set(id, { abort, attempt, branch: b.id })
        const key = 'job:' + id
        pending.set(
          key,
          Promise.resolve()
            .then(() => run(job, abort, attempt))
            .catch((error) => {
              failures.set(id, error)
            })
            .finally(() => {
              live.delete(id)
              pending.delete(key)
              again()
            }),
        )
      }
  }
  async function reconcile() {
    if (!failures.size || db.blocked) return
    const ids = [...failures.keys()]
    await db.write((d) => {
      for (const id of ids)
        if (d.get('operations', id).phase === 'running') {
          const op = d.edit('operations', id)
          op.phase = 'failed'
          op.error = 'storage_interrupted'
        }
    })
    for (const id of ids) failures.delete(id)
  }
  return { abort, wake, reconcile, failures }
}
