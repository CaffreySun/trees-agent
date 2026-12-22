import { budget, freeOldResults, requestRecords } from './capacity.ts'
import { type Draft, id, requireThat, type View } from './ledger.ts'
import { tooLarge } from './queue.ts'
import type { Call, Execution, Line, Options, Outcome, Page } from './types.ts'
export function savedResult(s: View, record: string, result: string, offset: number, length: number) {
  const c = s.get('records', record).calls?.find((c) => c.id === result)
  requireThat(c, 'missing_result')
  const local = c.page?.expired ? c.page : undefined
  const saved = c.page && !local ? s.pageSource(c.page.origin) : c
  const chars = Array.from(saved.text ?? '')
  const index = offset - (local?.start ?? 0)
  if (local) requireThat(index >= 0 && index < chars.length, 'page_expired')
  requireThat(
    Number.isSafeInteger(offset) &&
      offset >= 0 &&
      index <= chars.length &&
      Number.isSafeInteger(length) &&
      length > 0 &&
      length <= 65536,
    'outside_result',
  )
  const part = chars.slice(index, index + length)
  return {
    text: part.join(''),
    start: offset,
    end: offset + part.length,
    total: local?.total ?? chars.length,
    ...(local ? { expired: true } : {}),
    truncated: saved.truncated,
  }
}
export function savePage(
  d: Draft,
  options: Options,
  e: Execution,
  c: Call,
  output: Outcome,
  cursor?: string,
  message?: string,
): Outcome {
  requireThat(e.record, 'missing_response')
  const prev = cursor ? d.get('cursors', cursor) : undefined
  const origin = prev?.origin ?? (message ? 'message/' + message : e.record + '/' + c.id)
  const from = prev?.offset ?? 0,
    source = prev || message ? d.pageSource(origin) : output
  const chars = Array.from(source.text)
  const pending = d.get('records', e.record).calls ?? []
  const unresolved = pending.filter((x) => x.state === 'running' || x.state === 'pending').length
  const used = pending.reduce((n, x) => n + Array.from(x.text ?? '').length, 0)
  const space = Math.max(0, (options.pageChars ?? 16384) - used)
  const limit = Math.min(chars.length - from, Math.floor(space / Math.max(unresolved, 1)))
  const handle = id()
  function slice(take: number): Outcome {
    if (!prev && !message && take === chars.length) return output
    const end = from + take
    const page: Page = { origin, start: from, end, total: chars.length }
    if (end < chars.length) {
      page.cursor = take === 0 && cursor ? cursor : handle
      page.reason = take ? 'batch_limit' : 'no_space'
    }
    return {
      text: chars.slice(from, end).join(''),
      page,
      state: output.state,
      ...(output.exitCode === undefined ? {} : { exitCode: output.exitCode }),
      truncated: source.truncated,
    }
  }
  const b = d.get('branches', e.owner)
  const fits = (lines: Line[], count: number) => {
    const projected = lines.map((r) =>
      r.id !== e.record
        ? r
        : {
            ...r,
            calls: r.calls?.map((x) => {
              if (x.id === c.id) return { ...x, ...slice(count) }
              if (x.state === 'pending' || x.state === 'running') return { ...x, text: ' '.repeat(160) }
              return x
            }),
          },
    )
    const measured = budget(options, b, projected)
    return !tooLarge(measured.task) && !tooLarge(measured.summary)
  }
  let size = limit
  if (options.measure) {
    freeOldResults(d, d.edit('branches', b.id), (lines) => !fits(lines, limit))
    const lines = requestRecords(d, d.get('branches', b.id).source)
    if (!fits(lines, size)) {
      let low = 0,
        high = limit
      while (high - low > 1) {
        const mid = Math.floor((low + high) / 2)
        if (fits(lines, mid)) low = mid
        else high = mid
      }
      size = low
    }
  }
  const result = slice(size)
  if (result.page) {
    if (!prev && !message) d.put('results', origin, { text: source.text, truncated: source.truncated })
    if (result.page.cursor === handle) d.put('cursors', handle, { origin, offset: result.page.end })
  }
  return result
}

type Portion = { record: string; result: string; start: number; end: number; confirmed: boolean }
function countCharacters(pages: Portion[]) {
  let end = 0,
    total = 0
  for (const part of pages.toSorted((a, b) => a.start - b.start)) {
    total += Math.max(0, part.end - Math.max(end, part.start))
    end = Math.max(end, part.end)
  }
  return total
}

// Account for actual tool returns by the recipient. A fork, a retry or a user opening the
// original in a dialog cannot by itself establish that the recipient model got the text.
export function referenceProgress(s: View, messageId: string) {
  const m = s.get('deliveries', messageId)
  requireThat(m.receivedAs === 'reference' && m.receivedAt?.record, 'not_received_reference')
  const total = s.get('records', m.receivedAt.record).attachment?.characters ?? Array.from(m.text).length
  const pages: Portion[] = []
  const pending = new Map<string, Portion[]>()
  for (const record of s.all('records')) {
    if (record.branch !== m.to) continue
    const parts: Portion[] = []
    for (const call of record.calls ?? []) {
      const page = call.page
      if (
        call.name !== 'read_tree' ||
        call.state !== 'done' ||
        page?.origin !== 'message/' + messageId ||
        page.end === page.start
      )
        continue
      parts.push({
        record: record.id,
        result: call.id,
        start: page.start,
        end: page.end,
        confirmed: false,
      })
    }
    if (parts.length) {
      pages.push(...parts)
      pending.set(record.id, parts)
    }
  }
  for (const e of s.all('executions').reverse()) {
    if (!pending.size) break
    if (e.owner !== m.to || !e.finished || e.error || !e.record) continue
    const input = s.get('sources', e.input)
    const omitted = new Set(input.omitted)
    for (let node = input.tip; node && pending.size; ) {
      const row = s.get('nodes', node)
      const parts = pending.get(row.record)
      if (parts) {
        for (const part of parts) if (!omitted.has(row.record + '/' + part.result)) part.confirmed = true
        if (parts.every((p) => p.confirmed)) pending.delete(row.record)
      }
      node = row.prev
    }
  }
  return {
    pages,
    returned: countCharacters(pages),
    confirmed: countCharacters(pages.filter((p) => p.confirmed)),
    total,
  }
}
