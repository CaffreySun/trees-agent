import { z } from 'zod'
import type { ReadTarget, Search } from '../core/index.ts'
import { requireThat, TreesError } from '../core/ledger.ts'
import { valid } from '../core/schema.ts'
import { translate } from '../i18n/index.ts'
import type { Locale } from '../i18n/types.ts'
import type { Segment } from '../protocol/index.ts'
import type { Session } from '../sdk/index.ts'
import { key, parse } from './validate.ts'

const selection = z.union([
  z.strictObject({ current: key }),
  z.strictObject({ source: key }),
  z.strictObject({ contextOf: key }),
])
const limit = z.number().int().min(1).max(500).optional()
const previewLimit = 120
const commands = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('history'),
    selection,
    segment: key.optional(),
    before: key.optional(),
    after: key.optional(),
    limit,
    around: key.optional(),
  }),
  z.strictObject({ kind: z.literal('queue'), branch: key }),
  z.strictObject({ kind: z.literal('contextUsage'), branch: key }),
  z.strictObject({ kind: z.literal('replacements'), branch: key }),
  z.strictObject({
    kind: z.literal('search'),
    query: z.record(z.string(), z.unknown()),
    branch: key.optional(),
  }),
  z.strictObject({
    kind: z.literal('read'),
    target: z.record(z.string(), z.unknown()),
    branch: key.optional(),
  }),
  z.strictObject({
    kind: z.literal('result'),
    record: key,
    result: key,
    offset: z.number().int().nonnegative().optional(),
    length: z.number().int().positive().max(65536).optional(),
  }),
  z.strictObject({ kind: z.literal('referenceProgress'), messageId: key }),
  z.strictObject({ kind: z.literal('turn'), record: key }),
  z.strictObject({ kind: z.literal('segments'), source: key }),
  z.strictObject({ kind: z.literal('impact') }),
])
export async function read(session: Session, request: unknown, locale: Locale = 'zh-CN') {
  const q = parse(commands, request)
  const snapshot = await session.snapshot()
  const envelope = { epoch: session.epoch, sessionId: session.id, version: snapshot.version }
  switch (q.kind) {
    case 'history': {
      const b =
        'current' in q.selection
          ? snapshot.branches.find(
              (b) => b.id === ('current' in q.selection ? q.selection.current : undefined),
            )
          : undefined
      const full = 'contextOf' in q.selection ? await session.read({ path: q.selection }) : undefined
      const source = 'source' in q.selection ? q.selection.source : (full?.source ?? b?.source)
      requireThat(source, 'missing_branches')
      const lines = full?.lines ?? (await session.history({ source }))
      // Page within the selected card, including when the page starts mid-response.
      const records = q.segment ? lines.filter((r) => r.segment === q.segment) : lines
      requireThat(!q.segment || records.length > 0, 'stale_point')
      const index = q.around ? records.findIndex((x) => x.id === q.around) : undefined
      const size = q.limit ?? 80
      const after = q.after ? records.findIndex((x) => x.id === q.after) : undefined
      requireThat(after === undefined || after >= 0, 'stale_point')
      const end =
        after !== undefined
          ? Math.min(records.length, after + 1 + size)
          : q.before
            ? records.findIndex((x) => x.id === q.before)
            : index !== undefined
              ? Math.min(records.length, Math.max(size, index + Math.ceil(size / 2)))
              : records.length
      requireThat(end >= 0 && (index === undefined || index >= 0), 'stale_point')
      const start = after !== undefined ? after + 1 : Math.max(0, end - size)
      return { ...envelope, source, lines: records.slice(start, end), total: records.length, start, end }
    }
    case 'contextUsage':
      return { ...envelope, ...(await session.contextUsage(q.branch)) }
    case 'queue': {
      const b = snapshot.branches.find((b) => b.id === q.branch)
      requireThat(b, 'missing_branches')
      return { ...envelope, items: await Promise.all(b.queue.map((k) => session.delivery(k))) }
    }
    case 'search': {
      requireThat(valid('search_tree', q.query), 'invalid_request')
      return { ...envelope, hits: await session.search(q.query as Search, q.branch) }
    }
    case 'read': {
      requireThat(
        !('cursor' in q.target) && !('message' in q.target) && valid('read_tree', { target: q.target }),
        'invalid_request',
      )
      return { ...envelope, ...(await session.read(q.target as ReadTarget, q.branch)) }
    }
    case 'referenceProgress':
      return { ...envelope, ...(await session.referenceProgress(q.messageId)) }
    case 'result':
      return { ...envelope, ...(await session.savedResult(q.record, q.result, q.offset, q.length)) }
    case 'replacements':
      return { ...envelope, items: await session.replacements(q.branch) }
    case 'turn':
      return { ...envelope, ...(await session.turn(q.record)) }
    case 'segments': {
      const lines = await session.history({ source: q.source })
      const segments: Segment[] = []
      for (const r of lines) {
        const previous = segments.at(-1)
        if (!previous || previous.id !== r.segment) {
          const text =
            r.text.trim() ||
            (r.attachments?.length
              ? translate(locale, 'server.segments.attachments', {
                  names: r.attachments.map((x) => x.name).join(translate(locale, 'server.list.join')),
                })
              : '') ||
            r.calls?.[0]?.name ||
            translate(locale, 'server.segments.response')
          const preview = Array.from(text.slice(0, previewLimit * 2))
          segments.push({
            id: r.segment,
            first: r.id,
            last: r.id,
            kind: r.kind,
            from: r.from,
            automatic: r.automatic,
            preview:
              preview.length > previewLimit ? preview.slice(0, previewLimit - 1).join('') + '…' : text,
            count: 1,
            running: !!r.inProgress,
          })
        } else {
          previous.last = r.id
          previous.count++
          previous.running = !!r.inProgress
        }
      }
      return { ...envelope, source: q.source, segments }
    }
    case 'impact':
      return { ...envelope, ...(await session.impact()) }
    default:
      throw new TreesError('invalid_request')
  }
}
