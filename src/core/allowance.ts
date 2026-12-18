import { type Draft, id, type Ledger, requireThat, type View } from './ledger.ts'
import type { Options } from './types.ts'
export function allowance(limit?: number) {
  if (limit === undefined) return
  requireThat(Number.isSafeInteger(limit) && limit > 0, 'invalid_call_limit')
  return { limit, used: 0, guard: id(), explicit: true as const }
}

export function restoreAllowance(d: Draft, limit?: number) {
  const old = d.get('session', 'main').allowance
  if (!old) {
    if (limit !== undefined) d.edit('session', 'main').allowance = allowance(limit)
    return
  }
  // Up to 0.4.3 there was no way to distinguish --calls 64 from the SDK default.
  if (old.explicit || old.limit !== 64) return
  if (limit === old.limit) {
    d.edit('session', 'main').allowance = { ...old, explicit: true }
    return
  }
  d.edit('session', 'main').allowance = allowance(limit)
  for (const branch of d.all('branches')) {
    if (branch.stopped !== 'call_limit') continue
    const b = d.edit('branches', branch.id)
    delete b.stopped
    if (b.next || b.interrupted || b.queue.length) b.paused = true
  }
}
export function exhausted(s: View) {
  const quota = s.get('session', 'main').allowance
  return !!quota && quota.used >= quota.limit
}
export function reserve(d: Draft) {
  if (!d.get('session', 'main').allowance) return
  requireThat(!exhausted(d), 'call_limit')
  const quota = d.edit('session', 'main').allowance
  if (quota) quota.used++
}
export function metered(db: Ledger, options: Options): Options {
  const generate = options.generate
  if (!generate || !db.state.get('session', 'main').allowance) return options
  return {
    ...options,
    async generate(material, signal) {
      await db.write((d) => {
        signal.throwIfAborted()
        reserve(d)
      })
      signal.throwIfAborted()
      return generate(material, signal)
    },
  }
}
