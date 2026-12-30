import { exhausted } from './allowance.ts'
import { activeCall, replacementResult, writeReplacement } from './calls.ts'
import { requestRecords, retained } from './capacity.ts'
import { checkTool } from './events.ts'
import { at, enqueue, fork, history, replace, resolveAttachments, restrict } from './history.ts'
import { language } from './language.ts'
import { type Draft, type Ledger, requireThat, TreesError, type View } from './ledger.ts'
import { generate } from './material.ts'
import { savePage } from './pages.ts'
import { modelCall, modelItem } from './plugin-state.ts'
import { area, locate, read, type Scope, search } from './query.ts'
import { valid } from './schema.ts'
import type {
  Area,
  Call,
  Execution,
  Input,
  Line,
  Options,
  Outcome,
  Point,
  ReadTarget,
  Search,
  Span,
} from './types.ts'

type Effect = (d: Draft) => unknown
type Direct = { text?: string; attachments?: string[] }
function toolInput(message: Direct, options: Options): Input {
  return {
    text: message.text ?? '',
    attachments: message.attachments && resolveAttachments(message.attachments, options),
  }
}
function bound(s: View, key: string, callId: string) {
  const e = s.get('executions', key)
  requireThat(e.record && !e.finished && !e.pendingReplacement, 'inactive_execution')
  const call = s.get('records', e.record).calls?.find((c) => c.id === callId)
  requireThat(call?.state === 'running', 'not_running')
  return { e, call }
}
function branchSummary(s: View, id: string, self: string) {
  const b = s.get('branches', id)
  const owner = b.active ? s.get('executions', b.active).owner : undefined
  return {
    branch: id,
    current: id === self,
    name: b.name,
    model: b.model,
    thinking: b.thinking,
    tip: at(s, b),
    origin: b.origin,
    state: b.stopped ? 'stopped' : !owner ? 'idle' : owner === id ? 'running' : 'waiting',
    queued: b.queue.length,
  }
}
function current(d: Draft, e: Execution) {
  const b = d.get('branches', e.owner)
  requireThat(e.record && at(d, b).record === e.record, 'response_moved')
  return b
}
function rangeSource(d: Draft, source: string, lines: Line[]) {
  return lines.length
    ? restrict(d, { source, first: lines[0].node, last: lines[lines.length - 1].node }).source
    : source
}
async function prepare(
  s: View,
  e: Execution,
  c: Call,
  options: Options,
  signal: AbortSignal,
  textBeforeTools?: string,
): Promise<Effect> {
  const args = c.args,
    scope: Scope = { self: e.owner, execution: e }
  switch (c.name) {
    case 'list_trees_branches': {
      const branches = args.branch ? [String(args.branch)] : s.all('branches').map((b) => b.id)
      return () => branches.map((id) => branchSummary(s, id, e.owner))
    }
    case 'fork_trees_branch': {
      const from = args.from as Point | { start: string } | { response: 'this' }
      const task = args.task as string | Direct | undefined
      const selected =
        'start' in from || 'response' in from
          ? from
          : { source: locate(s, from, scope).source, record: from.record }
      return (d) => {
        const b = current(d, e)
        const result = fork(
          d,
          {
            from: 'response' in selected ? { current: b.id, record: e.record as string } : selected,
            name: args.name as string | undefined,
            task: typeof task === 'object' ? toolInput(task, options) : task,
          },
          options,
          b,
        )
        return {
          ...result,
          origin: d.get('branches', result.branchId).origin,
          ...('messageId' in result ? { state: 'queued' } : {}),
        }
      }
    }
    case 'send_to_trees_branch': {
      const to = String(args.to)
      requireThat(to !== e.owner && s.find('branches', to), 'invalid_target')
      const message = args.message as Direct | { range: Area; focus?: string }
      let content: Direct, reference: import('./types.ts').Interval | undefined
      if ('range' in message) {
        const { branch, source, lines } = area(s, message.range, scope)
        requireThat(branch === e.owner, 'not_own_history')
        requireThat(lines.length && !lines.some((r) => r.inProgress), 'unfinished_range')
        reference = { source, first: lines[0].node, last: lines[lines.length - 1].node }
        const text = await generate(
          options,
          {
            purpose: 'send',
            model: e.model,
            thinking: e.thinking,
            branch: e.owner,
            records: lines,
            selection: lines.map((r) => r.id),
            focus: message.focus,
          },
          signal,
        )
        content = { text }
      } else content = message
      return (d) => {
        const b = current(d, e),
          sentAt = at(d, b)
        return {
          ...enqueue(d, { to, ...toolInput(content, options) }, options, {
            actor: 'agent',
            from: e.owner,
            sentAt,
            reference,
          }),
          state: 'queued',
          sentAt,
        }
      }
    }
    case 'check_delivery': {
      const m = s.find('deliveries', String(args.messageId))
      requireThat(m?.actor === 'agent' && m.from === e.owner, 'not_sender')
      const { messageId, to, state, sentAt, receivedAt, receivedAs } = m
      return () => ({ messageId, to, state, sentAt, receivedAt, receivedAs })
    }
    case 'compress_context': {
      const selection = args.selection as
        | Span
        | { first: string; through: 'this' }
        | { response: 'this' }
      const action = args.operation as { mode?: 'summary' | 'omit'; focus?: string } | undefined
      const mode = action?.mode ?? 'summary'
      const includesCurrent = !('last' in selection)
      let records: ReturnType<typeof history>, part: ReturnType<typeof area>
      if (includesCurrent) {
        const b = s.get('branches', e.owner),
          last = history(s, { current: b.id }).at(-1)
        requireThat(last?.id === e.record && last && last.calls?.length === 1, 'must_be_only_call')
        const first = 'first' in selection ? selection.first : last.id
        if (first !== last.id) {
          const old = locate(s, { source: e.input, record: first }, scope)
          requireThat(
            history(s, { current: b.id }).some((r) => r.node === old.line.node),
            'stale_range',
          )
        }
        part = area(s, { on: { source: b.source }, span: { first, last: last.id } }, scope)
        const prefix = textBeforeTools ?? last.text
        requireThat(last.text.startsWith(prefix), 'inconsistent_stream')
        records = retained(part.lines).map((r) =>
          r.id === last.id ? { ...r, text: prefix, calls: undefined } : r,
        )
      } else {
        part = area(s, { on: { source: e.input }, span: selection }, scope)
        records = requestRecords(s, e.input)
      }
      const range = {
        source: part.source,
        first: part.lines[0].node,
        last: part.lines[part.lines.length - 1].node,
      }
      const summary =
        mode === 'omit'
          ? undefined
          : await generate(
              options,
              {
                purpose: 'summary',
                model: e.model,
                thinking: e.thinking,
                branch: e.owner,
                records,
                selection: part.lines.map((r) => r.id),
                focus: action?.focus,
              },
              signal,
            )
      return (d) => {
        if (includesCurrent)
          requireThat(e.record && d.get('records', e.record).calls?.length === 1, 'must_be_only_call')
        const result = replace(d, e.owner, range, mode, summary, false, language(options))
        if (includesCurrent)
          d.edit('executions', e.id).pendingReplacement = {
            replacement: result.replacement,
            callId: c.id,
          }
        return replacementResult(d, result.replacement)
      }
    }
    case 'ask_context': {
      const { branch, source, lines, compression } = area(s, args.range as Area, scope)
      requireThat(lines.length, 'empty_range')
      const selection = lines.map((r) => r.id)
      const text = await generate(
        options,
        {
          purpose: 'question',
          model: e.model,
          thinking: e.thinking,
          branch: e.owner,
          records: lines,
          selection,
          question: String(args.question),
        },
        signal,
      )
      let data: { answer?: unknown; evidence?: unknown }
      try {
        data = JSON.parse(
          text
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/, ''),
        )
      } catch {
        throw new TreesError('invalid_answer')
      }
      requireThat(
        typeof data?.answer === 'string' &&
          data.answer.trim() &&
          Array.isArray(data.evidence) &&
          data.evidence.every((id) => selection.includes(id)),
        'invalid_evidence',
      )
      const { answer, evidence } = data
      return (d) => {
        const origin = rangeSource(d, source, lines)
        return {
          answer,
          evidence,
          evidencePoints: evidence.map((record) => ({ source: origin, record })),
          branch,
          source: origin,
          compression,
          first: selection[0],
          last: selection.at(-1),
          inProgress: lines.filter((r) => r.inProgress).map((r) => r.id),
        }
      }
    }
    case 'read_tree': {
      if ('cursor' in (args.target as object) || 'message' in (args.target as object)) return () => null
      const result = read(s, args.target as ReadTarget, scope)
      if (result.record) result.record = modelItem(result.record)
      if (result.result) result.result = modelCall(result.result)
      if (result.lines) result.lines = result.lines.map(modelItem)
      return (d) => {
        if (!result.lines || !result.source) return result
        const source = rangeSource(d, result.source, result.lines)
        return { ...result, source, lines: result.lines.map((r) => ({ ...r, source })) }
      }
    }
    case 'search_tree': {
      const query = args as unknown as Search
      const result = search(s, query, scope)
      const part =
        query.scope !== 'session' && 'range' in query.scope
          ? area(s, query.scope.range, scope)
          : undefined
      return (d) => {
        if (part && result.length) {
          const source = rangeSource(d, part.source, part.lines)
          for (const hit of result)
            for (const loc of hit.locations) if (loc.source === part.source) loc.source = source
        }
        return result
      }
    }
    default:
      throw new TreesError('unsupported_tool')
  }
}
function visible(s: View, value: unknown) {
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || !item.id || !item.kind || !('created' in item)) return item
    const { node: _, segment: __, executionId: ___, reference, ...line } = item
    if (reference)
      line.reference = {
        source: reference.source,
        first: s.get('nodes', reference.first).record,
        last: s.get('nodes', reference.last).record,
      }
    if (line.messageId) {
      const m = s.get('deliveries', line.messageId)
      line.sentAt = m.sentAt
      line.receivedAt = m.receivedAt
    }
    return line
  })
}
function toolError(error: unknown) {
  if (!(error instanceof TreesError)) return 'tool_failed'
  if (error.code === 'record_replaced')
    return (
      error.message +
      '. The record was replaced. Use read_tree with target.locations to find its earlier location. Do not substitute the summary or omission notice. If limited to the current conversation, explain that the record was replaced.'
    )
  if (error.code === 'record_not_on_path')
    return (
      error.message +
      '. The record is outside the selected range. Use read_tree with target.locations to find its branch and source, then verify the preceding history.'
    )
  return error.message
}
export async function invoke(
  db: Ledger,
  options: Options,
  key: string,
  callId: string,
  signal: AbortSignal,
  textBeforeTools?: string,
): Promise<Outcome> {
  const { call, e } = bound(db.state, key, callId)
  try {
    requireThat(valid(call.name, call.args), 'invalid_arguments')
    if (['fork_trees_branch', 'send_to_trees_branch'].includes(call.name))
      requireThat(!exhausted(db.state), 'call_limit')
    if (call.checking || options.beforeTool) await checkTool(db, options, key, callId, call.args, signal)
    const effect = await prepare(db.state, e, call, options, signal, textBeforeTools)
    const committed = await db.write((d) => {
      signal.throwIfAborted()
      bound(d, key, callId)
      if (['fork_trees_branch', 'send_to_trees_branch'].includes(call.name))
        requireThat(!exhausted(d), 'call_limit')
      const result = effect(d)
      const target =
        call.name === 'read_tree'
          ? (call.args.target as { cursor?: string; message?: string })
          : undefined
      const raw: Outcome = { state: 'done', text: visible(d, result) }
      const output = ['read_tree', 'search_tree', 'ask_context', 'list_trees_branches'].includes(
        call.name,
      )
        ? savePage(d, options, e, call, raw, target?.cursor, target?.message)
        : raw
      const pending = d.get('executions', key).pendingReplacement?.callId === callId
      if (!pending) Object.assign(activeCall(d, e, callId), output)
      return { output, pending }
    })
    if (committed.pending) await db.write((d) => writeReplacement(d, key))
    return committed.output
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof TreesError && error.code.startsWith('storage_')) throw error
    const output: Outcome = { state: 'error', text: toolError(error) }
    return db.write((d) => {
      signal.throwIfAborted()
      bound(d, key, callId)
      const failed = activeCall(d, e, callId)
      delete failed.checking
      Object.assign(failed, output)
      return output
    })
  }
}
