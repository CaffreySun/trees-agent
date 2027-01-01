import { createHash, randomUUID } from 'node:crypto'
import { sameAttachments, validAttachments } from './attachments.ts'
import { validSkillSnapshot } from './skills.ts'
import type {
  Branch,
  Change,
  Commit,
  Decision,
  Entry,
  Operation,
  Receipt,
  Rows,
  Saved,
  Storage,
  Table,
} from './types.ts'
export const id = (): string => randomUUID()
export function fingerprint(value: unknown) {
  const data = JSON.stringify(value, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
  return createHash('sha256').update(data).digest('hex')
}
export class TreesError extends Error {
  readonly code: string
  readonly detail?: string
  constructor(code: string, detail?: string) {
    super(detail ? code + ': ' + detail : code)
    this.code = code
    this.detail = detail
  }
}
export function requireThat(condition: unknown, code: string, detail?: string): asserts condition {
  if (!condition) throw new TreesError(code, detail)
}
export class View {
  readonly version: number
  protected rows: Map<Table, Map<string, Rows[Table]>>
  constructor(version = 0, rows = new Map<Table, Map<string, Rows[Table]>>()) {
    this.version = version
    this.rows = rows
  }
  find<K extends Table>(table: K, key: string) {
    const row = this.rows.get(table)?.get(key)
    if (table === 'branches' && row && (row as Branch).deleted) return undefined
    return row as Rows[K] | undefined
  }
  get<K extends Table>(table: K, key: string): Rows[K] {
    const row = this.find(table, key)
    requireThat(row, 'missing_' + table, key)
    return row
  }
  raw<K extends Table>(table: K, key: string) {
    return this.rows.get(table)?.get(key) as Rows[K] | undefined
  }
  all<K extends Table>(table: K) {
    const rows = Array.from(this.rows.get(table)?.values() ?? []) as Rows[K][]
    return table === 'branches' ? rows.filter((row) => !(row as Branch).deleted) : rows
  }
  // Deleted branches keep their ids and names for historical references, but
  // active lookups and listings treat them as absent.
  deletedBranches(): Branch[] {
    return Array.from(this.rows.get('branches')?.values() ?? []).filter((row) =>
      Boolean((row as Branch).deleted),
    ) as Branch[]
  }
  pageSource(origin: string): Rows['results'] {
    if (!origin.startsWith('message/')) {
      const cached = this.find('results', origin)
      requireThat(cached, 'page_expired')
      return cached
    }
    const m = this.find('deliveries', origin.slice('message/'.length))
    requireThat(
      m?.actor === 'agent' && m.state === 'written' && m.receivedAs === 'reference',
      'not_received_reference',
    )
    return { text: m.text }
  }
  next() {
    return new Draft(this.version + 1, new Map(this.rows))
  }
}
export class Draft extends View {
  readonly touched = new Map<Table, Set<string>>()
  private touch(table: Table, key: string) {
    if (!this.touched.has(table)) {
      this.rows.set(table, new Map(this.rows.get(table)))
      this.touched.set(table, new Set())
    }
    this.touched.get(table)?.add(key)
  }
  forgetJob(key: string) {
    if (!this.find('jobs', key)) return
    this.touch('jobs', key)
    this.rows.get('jobs')?.delete(key)
  }
  put<K extends Table>(table: K, key: string, value: Rows[K]) {
    this.touch(table, key)
    this.rows.get(table)?.set(key, value)
    return value
  }
  edit<K extends Table>(table: K, key: string) {
    const value = this.get(table, key)
    return this.touched.get(table)?.has(key) ? value : this.put(table, key, structuredClone(value))
  }
}
// Job inputs are process-local. Branches keep the operation IDs needed to
// cancel unfinished work after a restart.
function persistent(row: Change['events'][number]): row is Pick<Entry, 'table' | 'key'> {
  return row.table !== 'jobs'
}
export class Ledger {
  state: View = new View()
  readonly sessionId: string
  readonly storage?: Storage
  private listeners = new Set<(change: Change) => void>()
  private pending?: { change: Commit; draft: Draft }
  constructor(sessionId: string, storage?: Storage) {
    this.sessionId = sessionId
    this.storage = storage
  }
  restore(saved: Saved) {
    requireThat(
      saved.sessionId === this.sessionId &&
        saved.format === 1 &&
        Number.isSafeInteger(saved.version) &&
        saved.version > 0,
      'incompatible',
    )
    const state = new Draft(saved.version)
    for (const row of saved.entries) {
      const { table, key, value } = row
      requireThat(persistent(row) && value && !state.raw(table, key), 'corrupt_store')
      state.put(table, key, structuredClone(value))
    }
    const root = state.get('session', 'main')
    requireThat(state.find('branches', root.initialBranchId), 'corrupt_root')
    validate(state)
    this.state = state
    return root.initialBranchId
  }
  subscribe(listener: (change: Change) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  get blocked() {
    return Boolean(this.pending)
  }
  private publish(draft: Draft, { sessionId, version, changeId, events }: Commit) {
    this.state = draft
    for (const listen of this.listeners) {
      Promise.resolve()
        .then(() => listen(structuredClone({ sessionId, version, changeId, events })))
        .catch(() => {})
    }
  }
  private async confirm(draft: Draft) {
    const events = Array.from(draft.touched, ([table, keys]) =>
      Array.from(keys, (key) => ({ table, key })),
    ).flat()
    const change: Commit = {
      sessionId: this.sessionId,
      version: draft.version,
      format: 1,
      baseVersion: this.state.version,
      changeId: id(),
      put: events.filter(persistent).map((row) => {
        const value = draft.raw(row.table, row.key)
        requireThat(value, 'missing_' + row.table, row.key)
        return { ...row, value }
      }),
      remove: [],
      events,
    }
    if (!this.storage) {
      this.publish(draft, change)
      return
    }
    let result: Decision | undefined
    try {
      result = await this.storage.confirmChange(structuredClone(change))
    } catch {}
    if (result?.kind === 'rejected') throw new TreesError('storage_rejected', result.reason)
    if (
      result?.kind === 'committed' &&
      result.changeId === change.changeId &&
      result.version === change.version
    ) {
      this.publish(draft, change)
      return
    }
    this.pending = { draft, change }
    await this.resolve()
  }
  private async resolve() {
    const slot = this.pending
    if (!slot || !this.storage) return
    const { draft, change } = slot
    let result: Decision | undefined
    try {
      result = await this.storage.resolveChange(this.sessionId, change.changeId)
    } catch {}
    if (result?.kind === 'rejected') {
      this.pending = undefined
      throw new TreesError('storage_rejected', result.reason)
    }
    requireThat(
      result?.kind === 'committed' &&
        result.changeId === change.changeId &&
        result.version === change.version,
      'storage_unknown',
    )
    this.pending = undefined
    this.publish(draft, change)
  }
  reconcile() {
    const work = this.tail.then(() => this.resolve())
    this.tail = work.catch(() => {})
    return work
  }
  tail: Promise<void> = Promise.resolve()
  closed = false
  write<T>(apply: (d: Draft) => T): Promise<T> {
    const work = this.tail.then(async () => {
      requireThat(!this.closed, 'closed')
      requireThat(!this.blocked, 'storage_unknown')
      const draft = this.state.next()
      const result = apply(draft)
      if (draft.touched.size) await this.confirm(draft)
      return structuredClone(result)
    })
    this.tail = work.then(
      () => {},
      () => {},
    )
    return work
  }
  command<T extends Partial<Receipt>>(
    operationId: string | undefined,
    body: unknown,
    action: (d: Draft, op: string) => T,
  ) {
    const op = operationId ?? id(),
      digest = fingerprint(body)
    requireThat(typeof op === 'string' && op.trim() && op.length <= 256, 'invalid_id')
    return this.write((d) => {
      const old = d.find('operations', op)
      if (old) {
        requireThat(old.digest === digest, 'id_conflict')
        return receipt(old) as Receipt & T
      }
      const value = action(d, op)
      const result = { ...value, operationId: op, version: d.version }
      d.put('operations', op, {
        ...result,
        digest,
        phase: d.find('jobs', op) ? 'running' : 'done',
        attempt: 1,
      })
      return result
    })
  }
}
export function receipt({
  digest: _,
  phase: __,
  attempt: ___,
  result: ____,
  error: _____,
  ...result
}: Operation) {
  return result
}

// Validate through the owning references before a restored session is writable.
function validate(s: Draft) {
  const gone = new Set(s.deletedBranches().map((b) => b.id))
  const hasBranch = (id: string) => !!s.find('branches', id) || gone.has(id)
  const checked = new Set<string>()
  for (const n of s.all('nodes')) {
    requireThat(s.find('records', n.record), 'corrupt_record', n.id)
    const trail = new Set<string>()
    for (let p: string | null = n.id; p && !checked.has(p); ) {
      const prev: Rows['nodes'] | undefined = s.find('nodes', p)
      requireThat(prev && !trail.has(p), 'corrupt_path', p)
      trail.add(p)
      p = prev.prev
    }
    for (const key of trail) checked.add(key)
  }
  function contains(tip: string | null, point: string) {
    for (let p = tip; p; p = s.get('nodes', p).prev) if (p === point) return true
    return false
  }
  for (const p of s.all('sources')) {
    requireThat(
      (!p.tip || s.find('nodes', p.tip)) && hasBranch(p.branch) && Array.isArray(p.omitted),
      'corrupt_source',
    )
    if (!p.bounds) continue
    const original = s.find('sources', p.bounds.context)
    requireThat(
      original &&
        !original.bounds &&
        original.branch === p.branch &&
        p.tip &&
        contains(original.tip, p.tip) &&
        contains(p.tip, p.bounds.first),
      'corrupt_source_range',
    )
  }
  function checkReference(ref: Rows['records']['reference'], branch?: string) {
    if (!ref) return
    const position = s.find('sources', ref.source)
    requireThat(
      position &&
        position.branch === branch &&
        contains(position.tip, ref.last) &&
        contains(ref.last, ref.first) &&
        (!position.bounds || (position.bounds.first === ref.first && position.tip === ref.last)),
      'corrupt_reference',
    )
  }
  const pending = new Set<string>()
  const pendingJobs = new Set<string>()
  for (const b of s.all('branches')) {
    const src = s.find('sources', b.source)
    requireThat(src && !src.bounds && src.branch === b.id && src.tip === b.tip, 'corrupt_branch', b.id)
    if (b.active) requireThat(s.find('executions', b.active)?.finished === false, 'corrupt_execution')
    // A fork may share an active execution. Only its owner can retain the
    // finished execution to resume after an interruption or a tool call.
    if (b.interrupted !== undefined) {
      const e = s.find('executions', b.interrupted)
      requireThat(e?.finished && e.owner === b.id && e.error, 'corrupt_execution', b.id)
    }
    if (b.next !== undefined) {
      const e = s.find('executions', b.next)
      requireThat(
        e?.finished &&
          e.owner === b.id &&
          !e.error &&
          e.record &&
          s.find('records', e.record)?.calls?.length,
        'corrupt_execution',
        b.id,
      )
    }
    if (b.acknowledged)
      requireThat(s.get('sources', b.acknowledged).branch === b.id, 'corrupt_acknowledgement')
    for (const job of b.jobs ?? []) {
      requireThat(
        !pendingJobs.has(job) && ['running', 'failed'].includes(s.get('operations', job).phase),
        'corrupt_job',
      )
      pendingJobs.add(job)
    }
    for (const key of b.queue) {
      const m = s.find('deliveries', key)
      requireThat(m?.to === b.id && m.state === 'queued' && !pending.has(key), 'corrupt_queue')
      pending.add(key)
    }
  }
  for (const b of s.deletedBranches()) {
    const src = s.find('sources', b.source)
    requireThat(
      b.deleted === true &&
        b.name &&
        src &&
        !src.bounds &&
        src.branch === b.id &&
        src.tip === b.tip &&
        !b.active &&
        !b.queue.length &&
        !b.jobs?.length &&
        !b.automatic &&
        !b.next &&
        !b.interrupted &&
        !b.continuing &&
        !b.take &&
        !b.paused &&
        !b.acknowledged &&
        !b.stopped,
      'corrupt_branch',
      b.id,
    )
  }
  for (const op of s.all('operations')) {
    if (op.phase === 'running' || op.phase === 'failed')
      requireThat(pendingJobs.has(op.operationId), 'corrupt_job')
    // A cancelled delivery leaves the queue but its receipt is still readable.
    // Sending a summary stores the receipt in the completed job's result.
    for (const receipt of [op, op.result]) {
      if (!receipt || (receipt.messageId === undefined && receipt.to === undefined)) continue
      const m = receipt.messageId && s.find('deliveries', receipt.messageId)
      requireThat(
        m && m.messageId === receipt.messageId && m.to === receipt.to,
        'corrupt_delivery',
        op.operationId,
      )
    }
  }
  for (const e of s.all('executions')) {
    requireThat(s.find('executions', e.id) === e, 'corrupt_execution', e.id)
    requireThat(s.find('sources', e.input)?.branch === e.owner && hasBranch(e.owner), 'corrupt_input')
    if (!e.finished) requireThat(s.find('branches', e.owner)?.active === e.id, 'corrupt_owner')
    if (e.record) requireThat(s.find('records', e.record)?.executionId === e.id, 'corrupt_response')
    for (const id of e.batch) {
      const m = s.find('deliveries', id)
      requireThat(m?.state === 'written' && m.to === e.owner, 'corrupt_delivery', id)
    }
    if (e.pendingReplacement) {
      const { replacement, callId } = e.pendingReplacement
      const effect = s.get('replacements', replacement)
      const calls = e.record ? s.get('records', e.record).calls : undefined
      requireThat(
        !e.finished &&
          effect.branch === e.owner &&
          effect.after === s.get('branches', e.owner).source &&
          s.get('nodes', effect.range.last).record === e.record &&
          calls?.length === 1 &&
          calls[0].id === callId &&
          calls[0].state === 'running' &&
          calls[0].name === 'compress_context',
        'corrupt_replacement_call',
      )
    }
  }
  for (const r of s.all('records')) {
    requireThat(!('skillBodies' in r), 'corrupt_skill', r.id)
    if (r.kind === 'response') {
      const e = r.executionId && s.find('executions', r.executionId)
      requireThat(e && e.owner === r.branch && e.record === r.id, 'corrupt_response', r.id)
    }
    if (r.kind === 'message') {
      const m = r.messageId && s.find('deliveries', r.messageId)
      requireThat(
        m && m.state === 'written' && m.to === r.branch && m.receivedAt?.record === r.id,
        'corrupt_delivery',
        r.id,
      )
      requireThat(JSON.stringify(r.skills) === JSON.stringify(m.skills), 'corrupt_skill', r.id)
    }
    requireThat(validAttachments(r.attachments), 'corrupt_attachment')
  }
  for (const m of s.all('deliveries')) {
    requireThat(validSkillSnapshot(m.skills, m.skillBodies), 'corrupt_skill', m.messageId)
    requireThat(
      hasBranch(m.to) && pending.has(m.messageId) === (m.state === 'queued'),
      'corrupt_delivery',
    )
    requireThat(['written', 'queued', 'cancelled'].includes(m.state), 'corrupt_delivery_state')
    requireThat(validAttachments(m.attachments), 'corrupt_attachment')
    checkReference(m.reference, m.from)
    if (m.receivedAs === 'reference') {
      requireThat(
        m.actor === 'agent' && m.state === 'written' && m.receivedAt?.record,
        'corrupt_reference',
      )
      const line = s.get('records', m.receivedAt.record)
      requireThat(
        line.attachment?.characters === Array.from(m.text).length &&
          line.attachment.bytes === new TextEncoder().encode(m.text).length &&
          line.actor === m.actor &&
          line.text === '原文引用',
        'corrupt_reference',
      )
    }
    if (m.state === 'cancelled')
      requireThat(m.actor === 'user' || gone.has(m.to), 'corrupt_cancellation')
    if (m.state === 'written') {
      const route = m.receivedAt
      requireThat(
        route?.record &&
          route.branch === m.to &&
          s.find('records', route.record)?.messageId === m.messageId,
        'corrupt_receipt',
      )
      const line = s.get('records', route.record)
      requireThat(sameAttachments(line.attachments, m.attachments), 'corrupt_attachment')
      requireThat(!!line.attachment === (m.receivedAs === 'reference'), 'corrupt_reference')
      const pos = s.find('sources', route.source)
      requireThat(pos?.tip && s.find('nodes', pos.tip)?.record === route.record, 'corrupt_location')
    } else requireThat(!m.receivedAt, 'corrupt_location')
  }
  for (const r of s.all('records')) {
    checkReference(r.reference, r.kind === 'message' ? r.from : r.branch)
    for (const c of r.calls ?? []) {
      // Older snapshots may have kept a progress string on an interrupted call.
      if (c.state !== 'running') delete c.progress
      if (c.page) {
        const { origin, start, end, total, cursor } = c.page
        requireThat(
          typeof origin === 'string' &&
            typeof c.text === 'string' &&
            [start, end, total].every(Number.isSafeInteger) &&
            start >= 0 &&
            end >= start &&
            end <= total &&
            Array.from(c.text).length === end - start,
          'corrupt_page',
        )
        // The temporary unread suffix may be gone. The original call and its
        // returned page are history and must still agree with their source.
        if (!origin.startsWith('message/')) {
          const index = origin.indexOf('/')
          const initial = s
            .find('records', origin.slice(0, index))
            ?.calls?.find((x) => x.id === origin.slice(index + 1))
          requireThat(
            index > 0 &&
              initial?.page?.origin === origin &&
              initial.page.start === 0 &&
              initial.page.total === total,
            'corrupt_page',
          )
        }
        if (origin.startsWith('message/') || s.find('results', origin)) {
          const chars = Array.from(s.pageSource(origin).text)
          requireThat(
            chars.length === total && c.text === chars.slice(start, end).join(''),
            'corrupt_page',
          )
          delete c.page.expired
        } else c.page.expired = true
        if (cursor) {
          const target = s.find('cursors', cursor)
          if (target) requireThat(target.origin === origin && target.offset === end, 'corrupt_cursor')
          else s.put('cursors', cursor, { origin, offset: end })
        } else requireThat(end === total, 'incomplete_page')
      }
    }
  }
  for (const x of s.all('replacements')) {
    checkReference(x.range, x.branch)
    requireThat(
      s.find('records', x.record)?.kind === x.mode &&
        s.find('sources', x.before) &&
        s.find('sources', x.after) &&
        s.find('nodes', x.range.first) &&
        s.find('nodes', x.range.last),
      'corrupt_replacement',
    )
  }
}
