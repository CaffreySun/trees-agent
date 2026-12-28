import { type Draft, fingerprint, requireThat, type View } from './ledger.ts'
import type { Branch, Capacity, Control, Line, Options, Projection } from './types.ts'

export function checkTarget(options: Options, b: Branch) {
  if (!options.modelTarget) return
  const target = options.modelTarget(b.model)
  requireThat(target, 'unknown_model')
  requireThat(target === b.modelTarget, 'model_target_changed')
}
export function measure(options: Options, projection: Projection): Capacity {
  const c = options.measure?.(structuredClone(projection)) ?? {}
  const { window, reserve, limit } = c
  const available =
    window !== undefined && reserve !== undefined ? Math.max(0, window - reserve) : undefined
  return { ...c, limit: available !== undefined ? Math.min(limit ?? available, available) : limit }
}
export function tooLarge(c: Capacity) {
  return c.input !== undefined && c.limit !== undefined && c.input > c.limit
}
export function referenceBody(text: string) {
  return {
    text: '原文引用',
    attachment: { characters: Array.from(text).length, bytes: new TextEncoder().encode(text).length },
  }
}
export function messages(s: View, b: Branch, keys: string[], asReference = false): Line[] {
  return keys.map((key) => {
    const { actor, from, text, mentions, skills, skillBodies, messageId, reference, attachments } =
      s.get('deliveries', key)
    return {
      id: key,
      branch: b.id,
      node: key,
      source: b.source,
      segment: keys[0],
      kind: 'message',
      actor,
      from,
      ...(asReference ? referenceBody(text) : { text }),
      ...(attachments?.length ? { attachments } : {}),
      mentions,
      skills,
      skillBodies,
      messageId,
      reference,
      created: 0,
    }
  })
}
export function project(
  options: Options,
  b: Branch,
  records: Line[],
  purpose: Projection['purpose'] = 'task',
) {
  return measure(options, {
    purpose,
    branch: b.id,
    branchName: b.name,
    model: b.model,
    thinking: b.thinking,
    records,
    selection: purpose === 'task' ? [] : records.map((r) => r.id),
  })
}
function fileBytes(line: Line) {
  return line.attachments?.reduce((sum, file) => sum + file.size, 0) ?? 0
}
function fitsInput(part: Capacity) {
  return !tooLarge(part) && (!part.localBytes || part.localBytes.input <= part.localBytes.limit)
}
export function overflow(s: View, b: Branch, options: Options) {
  if (!b.queue.length || (!options.measure && !options.maxBatchBytes)) return
  checkTarget(options, b)
  const lines = messages(s, b, b.queue)
  const maxBytes = options.maxBatchBytes?.(b.model)
  const encoded =
    maxBytes === undefined
      ? []
      : lines.map((r) => new TextEncoder().encode(r.text).length + fileBytes(r))
  const sum = (n: number) => encoded.slice(0, n).reduce((x, y) => x + y, 0)
  const full = project(options, b, lines)
  const policy = maxBytes !== undefined && sum(lines.length) > maxBytes
  const bytes = full.localBytes
  const local = bytes && bytes.input > bytes.limit
  const known = !!(full.exact && tooLarge(full)) || !!local
  if (known && !policy && tooLarge(project(options, b, []))) return
  if (!policy && !known) return
  const fits = (n: number) => {
    if (maxBytes !== undefined && sum(n) > maxBytes) return false
    return !known || fitsInput(project(options, b, lines.slice(0, n)))
  }
  let low = 0,
    hi = lines.length
  while (hi - low > 1) {
    const mid = Math.floor((low + hi) / 2)
    if (fits(mid)) low = mid
    else hi = mid
  }
  const prefix = b.queue.slice(0, low)
  // A reference pages only the text. Never offer to drop files to make it fit.
  const first = lines[0]
  let referenceId: string | undefined
  if (!low && first.actor === 'agent' && first.text.trim()) {
    const filesFit =
      !first.attachments?.length ||
      ((maxBytes === undefined || fileBytes(first) <= maxBytes) &&
        fitsInput(project(options, b, messages(s, b, [b.queue[0]], true))))
    if (filesFit) referenceId = first.messageId
  }
  const basis = fingerprint([
    b.model,
    b.thinking,
    b.queue,
    b.revision,
    b.source,
    full,
    maxBytes,
    prefix,
    referenceId,
  ])
  return {
    prefix,
    basis,
    unit: policy || local ? 'bytes' : 'tokens',
    budget: policy ? 'body' : local ? 'serialized' : 'model',
    input: policy ? sum(lines.length) : local ? bytes.input : full.input,
    limit: policy ? maxBytes : local ? bytes.limit : full.limit,
    referenceId,
  }
}
export function resolveQueue(
  d: Draft,
  b: Branch,
  cmd: Extract<Control, { kind: 'processPrefix' | 'acceptReference' }>,
  options: Options,
) {
  const preview = overflow(d, b, options)
  requireThat(preview && b.stopped, 'stale_action')
  const target = d.edit('branches', b.id)
  target.epoch = (b.epoch ?? 0) + 1
  if (cmd.kind === 'acceptReference') {
    requireThat(cmd.confirmed === true && cmd.messageId === preview.referenceId, 'confirmation_required')
    const m = d.get('deliveries', cmd.messageId)
    requireThat(m.actor === 'agent' && m.to === b.id && m.state === 'queued', 'stale_delivery')
    target.take = { messages: [m.messageId], basis: preview.basis, reference: true }
  } else {
    const keys = cmd.messages
    requireThat(
      Array.isArray(keys) && keys.length && keys.every((key, i) => key === preview.prefix[i]),
      'not_prefix',
    )
    target.take = { messages: keys, basis: preview.basis }
  }
  delete target.paused
  delete target.stopped
  delete target.continuing
  return {}
}
export function batch(s: View, b: Branch, options: Options) {
  if (b.continuing) return []
  const preview = overflow(s, b, options)
  if (b.take) {
    requireThat(preview && preview.basis === b.take.basis, 'queue_changed')
    return b.take.messages
  }
  requireThat(!preview, 'queue_overflow')
  return b.queue
}
