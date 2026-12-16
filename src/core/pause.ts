import { cancelJobs } from './jobs.ts'
import { type Draft, fingerprint, requireThat, type View } from './ledger.ts'
import { finish } from './runner.ts'
export function impact(s: View) {
  const branches = s.all('branches')
  const running: string[] = [],
    waiting: string[] = [],
    queued: string[] = [],
    pending: string[] = []
  for (const b of branches) {
    if (b.active) {
      const e = s.get('executions', b.active)
      if (e.owner === b.id) running.push(b.id)
      else waiting.push(b.id)
    }
    queued.push(...b.queue)
    if (b.automatic || b.next || b.interrupted || b.jobs?.length) pending.push(b.id)
  }
  const basis = branches.map((b) => [
    b.id,
    b.source,
    b.model,
    b.thinking,
    b.queue,
    b.active,
    b.epoch,
    b.stopped,
    b.automatic,
    b.interrupted,
    b.next,
    b.jobs?.map((k) => s.get('operations', k).attempt),
  ])
  return { running, waiting, queued: queued.length, pending, guard: fingerprint(basis) }
}
export function pause(d: Draft, expected: string | undefined, all = false) {
  if (expected) requireThat(impact(d).guard === expected, 'impact_changed')
  const branches = d.all('branches')
  for (const b of branches) {
    if (
      !all &&
      !b.jobs?.length &&
      !b.queue.length &&
      !b.active &&
      !b.automatic &&
      !b.next &&
      !b.interrupted
    )
      continue
    const branch = d.edit('branches', b.id)
    cancelJobs(d, branch)
    branch.stopped ??= 'user_stop'
    branch.epoch = (b.epoch ?? 0) + 1
    delete branch.continuing
    delete branch.automatic
    delete branch.take
  }
  for (const e of d.all('executions')) if (!e.finished) finish(d, e.id, 'user_stop')
  return {}
}
