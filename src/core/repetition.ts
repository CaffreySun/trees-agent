import { sameAttachments } from './attachments.ts'
import { type Draft, fingerprint, type View } from './ledger.ts'
import type { Call, Execution } from './types.ts'

export interface Streak {
  epoch: number
  kind: 'failure' | 'send' | 'reply'
  signature: string
  count: number
}

function sample(d: View, e: Execution, calls: Call[]) {
  if (calls.every((c) => c.state === 'error' && !c.truncated && !c.page && c.text)) {
    return { kind: 'failure' as const, value: calls.map((c) => [c.name, c.args, c.text]) }
  }
  // Only direct deliveries have a stable meaning across requests. Their
  // receipts always have fresh IDs, so compare the actual exchange instead.
  const [call] = calls
  if (calls.length !== 1 || call.name !== 'send_to_trees_branch' || call.state !== 'done') return
  const { to, message } = call.args
  if (!message || typeof message !== 'object' || 'range' in message) return
  if (!e.batch.length) return { kind: 'send' as const, value: [to, message] }
  if (e.batch.length !== 1) return
  const m = d.get('deliveries', e.batch[0])
  if (m.actor === 'agent' && m.from === to && !m.reference && m.receivedAs === 'text')
    return { kind: 'reply' as const, value: [to, m.text, m.attachments, message] }
}

// Called in the same commit as finish. Keep next and all tool results so that
// continuing never needs to replay the actions that just completed.
export function checkRepetition(d: Draft, key: string, previous?: Streak): Streak | undefined {
  const e = d.get('executions', key)
  const b = d.find('branches', e.owner)
  if (!b || e.error || !e.record || b.stopped || !b.epoch || b.jobs?.length) return
  if (previous && previous.epoch + 1 !== b.epoch) previous = undefined
  const calls = d.get('records', e.record).calls
  if (!calls?.length) {
    // A final acknowledgement can come between two automatic replies.
    if (previous?.kind === 'reply' && !e.batch.length) return { ...previous, epoch: b.epoch }
    return
  }
  const action = sample(d, e, calls)
  if (!action) return
  if (b.queue.length) {
    // Prefer new work. The same reply already in flight is part of the echo.
    if (action.kind !== 'reply' || b.queue.length !== 1) return
    const next = d.get('deliveries', b.queue[0])
    const last = d.get('deliveries', e.batch[0])
    if (
      next.actor !== 'agent' ||
      next.reference ||
      next.from !== last.from ||
      next.text !== last.text ||
      !sameAttachments(next.attachments, last.attachments)
    )
      return
  }
  if (action.kind === 'failure' && e.batch.length) previous = undefined
  const signature = fingerprint([e.model, e.modelInfo, e.thinking, action.kind, action.value])
  const count = previous?.signature === signature ? previous.count + 1 : 1
  if (count < 3) return { epoch: b.epoch, kind: action.kind, signature, count }
  d.edit('branches', e.owner).stopped =
    action.kind === 'failure' ? 'repeated_tool_failure' : 'repeated_send'
}
