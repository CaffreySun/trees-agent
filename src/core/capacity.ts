import { history, move, replace } from './history.ts'
import { language } from './language.ts'
import { type Draft, id, requireThat, TreesError, type View } from './ledger.ts'
import { modelItem } from './plugin-state.ts'
import { batch, checkTarget, messages, overflow, project, tooLarge } from './queue.ts'
import type { Branch, Capacity, Interval, Line, Material, Options } from './types.ts'

export interface Plan {
  id: string
  material: Material
  range: Interval
}
export interface Prepared {
  keys: string[]
  capacity: Capacity
}
function usage(c: Capacity) {
  if (c.limit === undefined || c.input === undefined) return 0
  return Math.max(0, c.input - (c.fixed ?? 0)) / Math.max(1, c.limit - (c.fixed ?? 0))
}
export function budget(options: Options, b: Branch, lines: Line[]) {
  const task = project(options, b, lines)
  const summary = project(options, b, lines, 'automatic')
  return { task, summary, ratio: Math.max(usage(task), usage(summary)) }
}
function acknowledged(s: View, b: Branch) {
  return new Set(b.acknowledged ? history(s, { source: b.acknowledged }).map((r) => r.id) : [])
}
export function freeOldResults(d: Draft, b: Branch, needsSpace: (records: Line[]) => boolean) {
  const seen = acknowledged(d, b)
  if (!seen.size) return
  const source = d.get('sources', b.source),
    omitted = [...source.omitted]
  const records = requestRecords(d, b.source)
  if (!needsSpace(records)) return
  for (const record of records) {
    if (record.interrupted || !seen.has(record.id)) continue
    for (const c of record.calls ?? []) {
      if (
        c.state !== 'done' ||
        c.omitted ||
        !['read', 'bash', 'read_tree', 'search_tree', 'list_trees_branches'].includes(c.name)
      )
        continue
      const key = record.id + '/' + c.id,
        hint = notice(record.id, c.id)
      if ((c.text?.length ?? 0) <= hint.length) continue
      c.text = hint
      c.omitted = true
      omitted.push(key)
      if (!needsSpace(records)) break
    }
    if (omitted.length > source.omitted.length && !needsSpace(records)) break
  }
  if (omitted.length !== source.omitted.length) move(d, b, b.tip, omitted, source.pluginVersion)
}
function notice(record: string, call: string) {
  return (
    'Successful result omitted. Retrieve this page with read_tree ' +
    JSON.stringify({ target: { record, result: call } }) +
    '.'
  )
}
export function requestRecords(s: View, source: string) {
  const lines = retained(history(s, { source }).map(modelItem))
  for (const line of lines) {
    if (line.messageId && line.skills?.length)
      line.skillBodies = s.get('deliveries', line.messageId).skillBodies
  }
  return lines
}
export function retained(records: Line[]) {
  return records.map((r) =>
    !r.calls
      ? r
      : { ...r, calls: r.calls.map((c) => (c.omitted ? { ...c, text: notice(r.id, c.id) } : { ...c })) },
  )
}
function chooseRange(d: Draft, b: Branch, options: Options, lines: Line[], queue: Line[]) {
  const seen = acknowledged(d, b)
  let max = 0
  for (const r of lines) {
    if (
      r.inProgress ||
      (!seen.has(r.id) &&
        ((r.kind === 'message' && r.branch === b.id) || r.calls?.some((c) => !c.omitted)))
    )
      break
    max++
  }
  if (max === 0) return
  const first = lines[0]
  const min = first.kind === 'summary' || first.kind === 'omit' ? 2 : 1
  if (max < min) return
  const previous = lines.filter((r) => r.kind === 'summary')
  const length = previous.length
    ? Math.ceil(previous.reduce((n, r) => n + r.text.length, 0) / previous.length)
    : Math.min(640, Math.ceil(lines.slice(0, max).reduce((n, r) => n + r.text.length, 0) / 8))
  const mock: Line = {
    id: first.id,
    node: first.node,
    source: first.source,
    created: 0,
    branch: b.id,
    segment: first.segment,
    kind: 'summary',
    text: '摘'.repeat(Math.min(length, 8192)),
  }
  let left = min,
    right = max
  while (left < right) {
    const mid = Math.floor((left + right) / 2)
    if (budget(options, b, [mock, ...lines.slice(mid), ...queue]).ratio <= 0.7) right = mid
    else left = mid + 1
  }
  return lines.slice(0, left)
}
export function stopForCapacity(b: Branch, err: unknown) {
  b.stopped = err instanceof TreesError ? err.code : 'capacity_unknown'
  delete b.automatic
  delete b.take
  delete b.continuing
}
export function prepare(
  d: Draft,
  b: Branch,
  options: Options,
  answer?: { plan: Plan; text?: string; error?: string },
): Prepared | Plan | undefined {
  try {
    checkTarget(options, b)
    const keys = batch(d, b, options).slice()
    if (!options.measure) return { keys, capacity: {} }
    const queue = messages(d, b, keys, b.take?.reference)
    if (queue.length) requireThat(!tooLarge(project(options, b, queue)), 'capacity_exceeded')
    if (!answer) freeOldResults(d, b, (lines) => budget(options, b, [...lines, ...queue]).ratio >= 0.9)
    if (b.take && !answer) {
      const proof = overflow(d, b, options)
      requireThat(proof, 'queue_changed')
      b.take.basis = proof.basis
    }
    const lines = requestRecords(d, b.source)
    const initial = budget(options, b, [...lines, ...queue])
    const ok = () => {
      requireThat(!tooLarge(initial.task), 'capacity_exceeded')
      return { keys, capacity: initial.task }
    }
    if (initial.ratio < 0.9) return ok()
    if (!answer) {
      const part = chooseRange(d, b, options, lines, queue)
      if (!part) return ok()
      const material: Material = {
        purpose: 'automatic',
        model: b.model,
        thinking: b.thinking,
        branch: b.id,
        selection: part.map((r) => r.id),
        records: lines,
      }
      const range = { first: part[0].node, last: part[part.length - 1].node, source: b.source }
      b.automatic = id()
      return { id: b.automatic, material, range }
    }
    const { plan, text, error } = answer
    requireThat(text, error ?? 'summary_failed')
    requireThat(
      plan.range.source === b.source &&
        b.model === plan.material.model &&
        b.thinking === plan.material.thinking,
      'stale_range',
    )
    const remaining = lines.slice(plan.material.selection.length),
      start = lines[0]
    const summary: Line = {
      id: start.id,
      created: 0,
      branch: b.id,
      node: start.node,
      source: start.source,
      segment: start.segment,
      kind: 'summary',
      text,
    }
    const after = budget(options, b, [summary, ...remaining, ...queue])
    const old = initial.task.input ?? initial.summary.input,
      now = after.task.input ?? after.summary.input
    requireThat(old !== undefined && now !== undefined && now < old, 'no_savings')
    requireThat(!tooLarge(after.task), 'capacity_exceeded')
    replace(d, b.id, plan.range, 'summary', text, true, language(options))
    return { keys, capacity: after.task }
  } catch (e) {
    stopForCapacity(b, e)
  }
}
