import { history } from './history.ts'
import { requireThat, type View } from './ledger.ts'
import { selected } from './material.ts'
import type {
  Area,
  Execution,
  Hit,
  Line,
  Path,
  Place,
  Point,
  ReadResult,
  ReadTarget,
  Search,
  Span,
} from './types.ts'
export interface Scope {
  self: string
  execution?: Execution
}
interface Section {
  source: string
  branch: string
  lines: Line[]
  compression?: string
}
export function sourceOf(s: View, path: Path, scope: Scope) {
  if ('contextOf' in path) return s.get('sources', path.contextOf).bounds?.context ?? path.contextOf
  if (path.current)
    return path.current === scope.self && scope.execution
      ? scope.execution.input
      : s.get('branches', path.current).source
  requireThat(path.source, 'invalid_source')
  return path.source
}
function whole(s: View, source: string): Section {
  return { source, branch: s.get('sources', source).branch, lines: history(s, { source }) }
}
function within(part: Section, span?: Span) {
  if (!span) return part
  const first = part.lines.findIndex((r) => r.id === span.first),
    last = part.lines.findIndex((r) => r.id === span.last)
  requireThat(first >= 0 && last >= first, 'outside_range')
  return { ...part, lines: part.lines.slice(first, last + 1) }
}
export function area(s: View, a: Area, scope: Scope): Section {
  if ('source' in a) return whole(s, a.source)
  if ('on' in a) {
    const part = whole(s, sourceOf(s, a.on, scope))
    if ('span' in a) return within(part, a.span)
    const limit = s.get('sources', part.source).bounds
    requireThat(part.lines.length && (!limit || !s.get('nodes', limit.first).prev), 'outside_range')
    return within(part, { first: part.lines[0].id, last: a.through })
  }
  if ('originalOf' in a) {
    const ref = s.get('records', a.originalOf).reference
    requireThat(ref, 'not_a_reference')
    const part = whole(s, ref.source)
    return within({ ...part, lines: selected(part.lines, ref) }, a.part)
  }
  const selector = a.compression
  const list = s.all('replacements').filter((r) => r.mode === 'summary' && s.find('branches', r.branch))
  const at =
    'latest' in selector
      ? list.findLast((r) => r.branch === scope.self)
      : list.find((r) => r.id === ('at' in selector ? selector.at : selector.previousOf))
  requireThat(at, 'no_compression')
  const chosen =
    'previousOf' in selector
      ? list.slice(0, list.indexOf(at)).findLast((r) => r.branch === at.branch)
      : at
  requireThat(chosen, 'no_compression')
  const part = whole(s, a.full ? chosen.before : chosen.range.source)
  return within(
    { ...part, compression: chosen.id, lines: a.full ? part.lines : selected(part.lines, chosen.range) },
    a.part,
  )
}
function contexts(s: View, scope: Scope, branch?: string) {
  const parts: Section[] = []
  for (const b of s.all('branches'))
    if (!branch || b.id === branch) parts.push(whole(s, sourceOf(s, { current: b.id }, scope)))
  for (const x of s.all('replacements'))
    if (s.find('branches', x.branch) && (!branch || x.branch === branch)) parts.push(whole(s, x.before))
  return parts
}
function place(s: View, part: Section, record: string, scope: Scope): Place {
  const { source, branch } = part
  const context = sourceOf(s, { contextOf: source }, scope)
  const current = !!s.find('branches', branch) && sourceOf(s, { current: branch }, scope) === context
  const result: Place = { source, branch, record, current }
  if (!result.current)
    result.replacement = s
      .all('replacements')
      .find((r) => s.find('branches', r.branch) && r.before === context)?.id
  return result
}
export function locate(s: View, p: Point, scope: Scope) {
  const part = whole(s, sourceOf(s, p, scope))
  const index = part.lines.findIndex((r) => r.id === p.record)
  if (index < 0 && p.current) {
    const replaced = s
      .all('replacements')
      .some(
        (x) => x.branch === p.current && history(s, { source: x.before }).some((r) => r.id === p.record),
      )
    requireThat(!replaced, 'record_replaced', p.record)
  }
  requireThat(index >= 0, 'record_not_on_path')
  return { ...part, index, line: part.lines[index] }
}
export function read(s: View, target: ReadTarget, scope: Scope): ReadResult {
  if ('range' in target) return area(s, target.range, scope)
  if ('path' in target) return whole(s, sourceOf(s, target.path, scope))
  if ('record' in target) {
    const record = s.get('records', target.record)
    if (!target.result)
      return {
        record:
          record.executionId && !s.get('executions', record.executionId).finished
            ? { ...record, inProgress: true }
            : record,
      }
    const result = record.calls?.find((c) => c.id === target.result)
    requireThat(result, 'missing_result')
    if (target.offset === undefined) return { result }
    const chars = Array.from(result.text ?? '')
    const { offset, length } = target
    requireThat(
      Number.isSafeInteger(offset) &&
        offset >= 0 &&
        offset <= chars.length &&
        length &&
        Number.isSafeInteger(length) &&
        length > 0,
      'outside_result',
    )
    const part = chars.slice(offset, offset + length)
    return {
      result: { ...result, text: part.join('') },
      offset,
      length: part.length,
      total: chars.length,
    }
  }
  if ('locations' in target) {
    s.get('records', target.locations)
    if (target.branch) s.get('branches', target.branch)
    return {
      locations: contexts(s, scope, target.branch)
        .filter((p) => p.lines.some((r) => r.id === target.locations))
        .map((p) => place(s, p, target.locations, scope)),
    }
  }
  if ('sharedAt' in target) {
    const { line } = locate(s, target.sharedAt, scope)
    return {
      branches: s
        .all('branches')
        .filter((b) =>
          history(s, { source: sourceOf(s, { current: b.id }, scope) }).some(
            (r) => r.node === line.node,
          ),
        )
        .map((b) => b.id),
    }
  }
  const { index, branch, source, lines } = locate(
    s,
    'around' in target ? target.around : target.position,
    scope,
  )
  return {
    branch,
    source,
    lines:
      'around' in target
        ? lines.slice(Math.max(0, index - target.before), index + target.after + 1)
        : lines.slice(0, index + 1),
  }
}
function matchRecord(s: View, r: Line, needle: string): Hit | undefined {
  const matches: Hit['matches'] = []
  let preview: string | undefined
  function check(body: string | undefined, match: Hit['matches'][number]) {
    if (!body) return false
    const at = body.toLowerCase().indexOf(needle)
    if (at < 0) return false
    matches.push(match)
    preview ??= body.slice(Math.max(0, at - 60), at + 160)
    return true
  }
  const original = r.attachment && r.messageId ? s.get('deliveries', r.messageId).text : undefined
  if (r.id === needle) matches.push({ field: 'record' })
  check(original, { field: 'reference' })
  check(r.text, { field: 'text' })
  for (const c of r.calls ?? []) {
    check(c.name, { field: 'toolName', callId: c.id })
    check(JSON.stringify(c.args), { field: 'toolArgs', callId: c.id })
    const result = { field: 'toolResult', callId: c.id } as const
    // Match the exit code label in either language so search doesn’t depend
    // on the interface language that produced the record.
    if (
      !check(c.text, result) &&
      c.page &&
      c.exitCode !== undefined &&
      !check('退出码 ' + c.exitCode, result)
    )
      check('exit code ' + c.exitCode, result)
  }
  if (!matches.length) return
  preview ??= (
    original ||
    r.text.trim() ||
    r.attachments?.map((a) => a.name).join('、') ||
    r.calls?.[0]?.name ||
    ''
  ).slice(0, 160)
  return { record: r.id, kind: r.kind, matches, preview, locations: [] }
}
export function search(s: View, query: Search, scope: Scope) {
  const { term, scope: where } = query
  requireThat(typeof term === 'string' && term.trim(), 'empty_search')
  const needle = term.trim().toLowerCase()
  const parts =
    where === 'session'
      ? contexts(s, scope)
      : ['range' in where ? area(s, where.range, scope) : whole(s, sourceOf(s, where, scope))]
  const hits = new Map<string, Hit>(),
    seen = new Set<string>()
  for (const part of parts) {
    for (const r of part.lines) {
      const key = part.source + '/' + r.id
      if (seen.has(key)) continue
      seen.add(key)
      if (query.references && where !== 'session' && r.reference)
        parts.push(area(s, { originalOf: r.id }, scope))
      let hit = hits.get(r.id)
      if (!hit) {
        hit = matchRecord(s, r, needle)
        if (!hit) continue
        hits.set(r.id, hit)
      }
      hit.locations.push(place(s, part, r.id, scope))
    }
  }
  return [...hits.values()]
}
