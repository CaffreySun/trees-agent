import type { Branch, Operation } from './types.ts'

export function branchState(b: Branch, owner?: string) {
  return b.stopped ? 'stopped' : !b.active ? 'idle' : owner === b.id ? 'running' : 'waiting'
}

// Work that stopping a branch would affect. A stopped branch is already paused,
// so deleting it does not need the running confirmation even if a queue remains.
export function branchBusy(b: Branch) {
  return (
    !b.deleted &&
    !b.stopped &&
    Boolean(
      b.active ||
        b.queue.length ||
        b.jobs?.length ||
        b.automatic ||
        b.next ||
        b.continuing ||
        b.interrupted,
    )
  )
}

// Both a live view and the directory's read-only projection can answer these
// two lookups without reading the conversation, job inputs or queued messages.
export function branchSummary(
  b: Branch,
  owner: (execution: string) => string,
  phase: (job: string) => Operation['phase'],
) {
  const state = branchState(b, b.active ? owner(b.active) : undefined)
  const jobs = b.jobs?.map(phase)
  // Stopping an execution leaves a continuation point. By itself that is
  // neither queued work nor an error, even if recovery also marked it paused.
  const pending = !!(
    b.queue.length ||
    b.automatic ||
    jobs?.includes('running') ||
    (!b.stopped && !b.paused && (b.next || b.continuing || b.interrupted))
  )
  const attention = !!(
    (b.stopped !== 'user_stop' && (b.stopped || b.paused)) ||
    jobs?.includes('failed')
  )
  return {
    id: b.id,
    name: b.name,
    state,
    pending,
    attention,
    ...(b.origin && { origin: { ...b.origin } }),
  }
}

export type BranchSummary = ReturnType<typeof branchSummary>
