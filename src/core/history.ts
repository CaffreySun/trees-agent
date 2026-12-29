import { translate } from '../i18n/index.ts'
import type { Locale } from '../i18n/types.ts'
import { sameAttachments, validAttachments } from './attachments.ts'
import { language } from './language.ts'
import { type Draft, id, requireThat, type View } from './ledger.ts'
import { versionAt } from './plugin-state.ts'
import { validSkillSnapshot } from './skills.ts'
import type {
  Branch,
  Delivery,
  Fork,
  Interval,
  Item,
  Line,
  ManualRange,
  Message,
  MessagePoint,
  MessageSource,
  Options,
  PluginVersion,
  Position,
  Route,
  Selection,
} from './types.ts'
export function resolveAttachments(ids: string[], options: Options) {
  return ids.map((id) => {
    const item = options.lookupAttachment?.(id)
    requireThat(item && item.id === id, 'invalid_attachment')
    const { name, mime, size, kind } = item
    return { id, name, mime, size, kind }
  })
}
export function enqueue(
  d: Draft,
  message: Message,
  options: Options,
  source?: {
    actor: 'user' | 'agent'
    from: string
    sentAt: Route
    reference?: import('./types.ts').Interval
  },
) {
  const { to, text, skills, mentions, attachments } = message
  requireThat(validAttachments(attachments), 'invalid_attachment')
  requireThat(typeof text === 'string' && (text.trim() || !!attachments?.length), 'empty_message')
  const messageId = id()
  const delivery: Delivery = { messageId, actor: 'user', to, text, state: 'queued', ...source }
  if (delivery.reference) delivery.reference = restrict(d, delivery.reference)
  if (skills?.length) {
    const bodies = options.selectSkills?.(skills)
    requireThat(bodies, 'missing_skill')
    const ids = Object.keys(bodies)
    requireThat(validSkillSnapshot(ids, bodies, skills), 'missing_skill')
    delivery.skills = ids
    delivery.skillBodies = { ...bodies }
  }
  if (mentions) delivery.mentions = structuredClone(mentions)
  if (attachments?.length) {
    // Agent inputs have already been resolved from IDs in this transaction.
    // For user inputs, compare the supplied metadata and keep the host's copy.
    let files = attachments
    if (options.lookupAttachment && source?.actor !== 'agent') {
      const ids = attachments.map((a) => a.id)
      files = resolveAttachments(ids, options)
      requireThat(sameAttachments(attachments, files), 'invalid_attachment')
    }
    delivery.attachments = structuredClone(files)
  }
  d.put('deliveries', messageId, delivery)
  const b = d.edit('branches', to)
  b.queue.push(messageId)
  b.revision = (b.revision ?? 0) + 1
  delete b.paused
  return { messageId, to }
}
export function at(s: View, b: Branch): Route {
  return { branch: b.id, source: b.source, record: b.tip ? s.get('nodes', b.tip).record : null }
}
export function position(s: View, selection: Selection): Position {
  requireThat(
    (typeof selection?.current === 'string') !== (typeof selection?.source === 'string'),
    'invalid_source',
  )
  return s.get(
    'sources',
    selection.current ? s.get('branches', selection.current).source : (selection.source ?? ''),
  )
}
export function nodes(s: View, tip: string | null) {
  const reverse: string[] = [],
    seen = new Set<string>()
  for (let p = tip; p; p = s.get('nodes', p).prev) {
    requireThat(!seen.has(p), 'cycle')
    seen.add(p)
    reverse.push(p)
  }
  return reverse.reverse()
}
// The next node remembers the last local edit at the cut. At the tip, keep
// the raw pointer so an unfinished response can still acquire tool updates.
function versionBefore(s: View, pos: Position, next: string | undefined) {
  return next ? s.get('nodes', next).previousVersion : pos.pluginVersion
}
// A reusable reference names only its original interval. Its context is a different, full path.
export function restrict(d: Draft, range: Interval): Interval {
  const pos = d.get('sources', range.source)
  const path = nodes(d, pos.tip)
  const start = path.indexOf(range.first),
    end = path.indexOf(range.last)
  const low = pos.bounds ? path.indexOf(pos.bounds.first) : 0
  requireThat(low >= 0 && start >= low && end >= start, 'outside_range')
  if (low === start && pos.tip === range.last) return range
  const source = id()
  d.put('sources', source, {
    ...pos,
    tip: range.last,
    pluginVersion: versionBefore(d, pos, path[end + 1]),
    bounds: { first: range.first, context: pos.bounds?.context ?? range.source },
  })
  return { ...range, source }
}
export function history(s: View, selection: Selection): Line[] {
  const pos = position(s, selection)
  const source = selection.source ?? s.get('branches', pos.branch).source
  let segment = '',
    previous = ''
  const path = nodes(s, pos.tip)
  const first = pos.bounds ? path.indexOf(pos.bounds.first) : 0
  requireThat(first >= 0, 'corrupt_source')
  return path.slice(first).map((node) => {
    const record = s.get('records', s.get('nodes', node).record)
    if (
      !segment ||
      ['omit', 'summary'].includes(record.kind) ||
      ['summary', 'omit'].includes(previous) ||
      (record.kind === 'message' &&
        (previous !== 'message' ||
          record.branch !== s.get('records', s.get('nodes', segment).record).branch))
    )
      segment = node
    previous = record.kind
    const active = record.executionId && !s.get('executions', record.executionId).finished
    const calls = record.calls?.map((c) =>
      pos.omitted.includes(record.id + '/' + c.id) ? { ...c, omitted: true } : c,
    )
    return {
      ...record,
      node,
      source,
      segment,
      ...(calls ? { calls } : {}),
      ...(active ? { inProgress: true } : {}),
    }
  })
}
// Internal host lookup for a user-selected message. A record ID alone is
// insufficient: the same record can appear on distinct paths and branches.
export function messageSource(s: View, point: MessagePoint): MessageSource {
  const { branch, record, source, writer } = point
  const pos = s.find('sources', source)
  requireThat(pos && pos.branch === branch && s.find('branches', branch), 'invalid_plugin_source')
  const line = history(s, { source }).find((r) => r.id === record)
  requireThat(
    line && line.kind !== 'omit' && (writer === undefined || writer === line.branch),
    'invalid_plugin_source',
  )
  const text = line.attachment && line.messageId ? s.get('deliveries', line.messageId).text : line.text
  const execution = line.executionId ? s.get('executions', line.executionId) : undefined
  let reason: string | undefined
  if (line.inProgress || line.calls?.some((c) => c.state === 'pending' || c.state === 'running'))
    reason = 'in_progress'
  else if (line.truncated) reason = 'output_limit'
  else if (execution?.error) reason = execution.error
  else if (line.interrupted) reason = 'execution_failed'
  else if (!text.trim()) reason = 'empty_message'
  return {
    branch,
    record,
    source,
    writer: line.branch,
    kind: line.kind === 'message' ? (line.from ? 'branch' : 'user') : line.kind,
    text,
    complete: !reason,
    ...(reason && { reason }),
  }
}
export function move(
  d: Draft,
  b: Branch,
  tip: string | null,
  omitted: string[] = [],
  pluginVersion?: string,
) {
  b.tip = tip
  b.source = id()
  d.put('sources', b.source, { branch: b.id, tip, omitted, ...(pluginVersion && { pluginVersion }) })
}
export function add(
  d: Draft,
  b: Branch,
  body: Omit<Item, 'id' | 'branch' | 'created'>,
  replacing?: { before?: string; after?: string },
) {
  const record = id(),
    node = id()
  d.put('records', record, { ...body, id: record, branch: b.id, created: Date.now() })
  const current = d.get('sources', b.source)
  const previousVersion = replacing ? replacing.before : versionAt(d, current)
  d.put('nodes', node, { id: node, prev: b.tip, record, ...(previousVersion && { previousVersion }) })
  move(d, b, node, current.omitted, replacing?.after)
  return record
}
export function fork(
  d: Draft,
  request: Fork,
  options: Options,
  sender?: Branch,
  locale?: Locale,
  local?: PluginVersion,
): { branchId: string; messageId?: string; to?: string } {
  const { from, task } = request
  const pos: Position = local
    ? d.get('sources', local.source)
    : 'start' in from
      ? { branch: from.start, tip: null, omitted: [] }
      : position(d, from)
  const parent = d.get('branches', pos.branch)
  const path = nodes(d, pos.tip)
  const tip = 'start' in from ? null : history(d, from).find((r) => r.id === from.record)?.node
  requireThat(tip !== undefined, 'stale_point')
  const record = tip ? d.get('nodes', tip).record : null
  const branchId = id()
  const base = local?.source ?? ('start' in from ? parent.source : (from.source ?? parent.source))
  const end = tip ? path.indexOf(tip) + 1 : 0
  const pluginVersion = local?.version ?? (tip ? versionBefore(d, pos, path[end]) : undefined)
  const included = new Set(path.slice(0, end).map((p) => d.get('nodes', p).record))
  const omitted = pos.omitted.filter((k) => included.has(k.split('/')[0]))
  const whole = d.get('sources', base)
  const source =
    !whole.bounds && whole.tip === tip && whole.pluginVersion === pluginVersion ? base : id()
  if (source !== base)
    d.put('sources', source, {
      branch: parent.id,
      tip,
      omitted,
      ...(pluginVersion && { pluginVersion }),
    })
  const origin = { branch: parent.id, source, record }
  const model = request.model ?? parent.model
  const inherit = model === parent.model
  const b: Branch = {
    id: branchId,
    origin,
    ...(local && { originVersion: local.version }),
    name:
      request.name?.trim() ||
      translate(locale ?? language(options), 'server.branch.default', {
        count: d.all('branches').length + 1,
      }),
    model,
    modelTarget: inherit ? parent.modelTarget : options.modelTarget?.(model),
    thinking: inherit ? parent.thinking : undefined,
    tip,
    source: '',
    queue: [],
  }
  move(d, b, tip, omitted, pluginVersion)
  const active = record ? d.get('records', record).executionId : undefined
  if (active && !d.get('executions', active).finished) b.active = active
  d.put('branches', branchId, b)
  const sent =
    task !== undefined
      ? enqueue(
          d,
          { ...(typeof task === 'string' ? { text: task } : task), to: branchId },
          options,
          sender ? { actor: 'agent', from: sender.id, sentAt: at(d, sender) } : undefined,
        )
      : {}
  return { branchId, ...sent }
}

export function manual(s: View, branch: string, range: ManualRange, current = true) {
  const position = s.get('sources', range.view)
  requireThat(!position.bounds && position.branch === branch, 'invalid_source')
  const view = history(s, { source: range.view })
  const start = view.findIndex((r) => r.segment === range.firstSegment)
  const end = view.findLastIndex((r) => r.segment === range.lastSegment)
  requireThat(start !== -1 && end >= start, 'invalid_range')
  const first = view[start].node
  let last = view[end].node
  if (current) {
    const live = history(s, { current: branch })
    const i = live.findIndex((v) => v.node === first),
      j = live.findIndex((v) => v.node === last)
    requireThat(i !== -1 && j >= i, 'stale_range')
    // Direct core callers can confirm at submission. A remote confirmation may
    // already be in transit when the rest of the selected segment arrives.
    if (!range.confirmed) last = live[live.findLastIndex((r) => r.segment === live[j].segment)].node
  }
  return { first, last, source: current ? s.get('branches', branch).source : range.view }
}
export function replace(
  d: Draft,
  branch: string,
  range: import('./types.ts').Interval,
  mode: 'summary' | 'omit',
  summary: string | undefined,
  automatic: boolean,
  locale: Locale,
) {
  const b = d.edit('branches', branch),
    before = b.source
  const path = nodes(d, b.tip)
  const start = path.indexOf(range.first),
    end = path.indexOf(range.last)
  requireThat(start >= 0 && end >= start, 'stale_range')
  const reference = restrict(d, { first: range.first, last: range.last, source: before })
  requireThat(mode === 'omit' || summary?.trim(), 'empty_summary')
  b.tip = d.get('nodes', range.first).prev
  const count = end - start + 1
  const original = d.get('sources', before)
  const after = path[end + 1] ? versionBefore(d, original, path[end + 1]) : versionAt(d, original)
  const record = add(
    d,
    b,
    {
      kind: mode,
      text: mode === 'omit' ? translate(locale, 'server.omit.notice', { count }) : (summary ?? ''),
      reference,
      ...(mode === 'omit' ? { omittedRecords: count } : {}),
      ...(automatic ? { automatic: true } : {}),
    },
    { before: d.get('nodes', range.first).previousVersion, after },
  )
  if (end + 1 < path.length) {
    for (const previous of path.slice(end + 1)) {
      const node = id()
      d.put('nodes', node, { ...d.get('nodes', previous), id: node, prev: b.tip })
      b.tip = node
    }
    move(d, b, b.tip, original.omitted, original.pluginVersion)
  }
  const key = id()
  d.put('replacements', key, {
    id: key,
    branch,
    mode,
    before,
    after: b.source,
    record,
    range: reference,
    automatic,
  })
  return { record, source: b.source, replacement: key }
}
