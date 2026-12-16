import { type Draft, id, type Ledger, requireThat, type View } from './ledger.ts'
import type { Options } from './types.ts'
export function allowance(limit?: number) {
  if (limit === undefined) return
  requireThat(Number.isSafeInteger(limit) && limit > 0, 'invalid_call_limit')
  return { limit, used: 0, guard: id() }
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
