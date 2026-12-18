import type { Input, Thinking } from '../../core/index.ts'
import type { CommandBody } from '../../protocol/index.ts'

export type PendingCommand = 'replace' | 'customReplace'
export type Draft = Input & { command?: PendingCommand; commandId?: string }
type Outgoing = { branch: string; draft: Input; state: 'posting' | 'checking' | 'failed' }
export type Compression = {
  branch: string
  operationId: string
  command: PendingCommand
  commandId: string
  state: 'reading' | 'posting' | 'checking'
  body?: CommandBody
}
export type Opening = {
  name: string
  task: string
  operationId?: string
  model?: string
  thinking?: Thinking
}
interface Local {
  openings: Record<string, Opening>
  drafts: Record<string, Draft>
  outbox: Record<string, Outgoing>
  compressions: Record<string, Compression>
}
export const initial: Local = { openings: {}, drafts: {}, outbox: {}, compressions: {} }
type Event =
  | { type: 'prepare'; workspace: string; value: Opening }
  | { type: 'created'; workspace: string; branch: string; operationId: string; check: boolean }
  | { type: 'edit'; branch: string; draft: Draft }
  | { type: 'begin'; branch: string; operationId: string }
  | { type: 'ack' | 'uncertain' | 'failed'; operationId: string }
  | {
      type: 'compressBegin'
      branch: string
      operationId: string
      command: PendingCommand
      commandId: string
    }
  | { type: 'compressSubmit'; branch: string; operationId: string; body: CommandBody }
  | { type: 'compressCheck'; branch: string; operationId: string }
  | { type: 'compressAck' | 'compressFail'; branch: string; operationId: string }
export function input(prev: Local, event: Event): Local {
  if (event.type === 'prepare')
    return { ...prev, openings: { ...prev.openings, [event.workspace]: event.value } }
  if (event.type === 'created') {
    const openings = { ...prev.openings }
    const opening = openings[event.workspace]
    if (opening?.operationId !== event.operationId) return prev
    delete openings[event.workspace]
    const outbox = { ...prev.outbox }
    if (opening.task.trim())
      outbox[event.operationId + '.first'] = {
        branch: event.branch,
        draft: { text: opening.task },
        state: event.check ? 'checking' : 'posting',
      }
    return { ...prev, openings, outbox }
  }
  if (event.type === 'edit') return { ...prev, drafts: { ...prev.drafts, [event.branch]: event.draft } }
  if (event.type === 'compressBegin')
    return {
      ...prev,
      compressions: {
        ...prev.compressions,
        [event.branch]: {
          branch: event.branch,
          operationId: event.operationId,
          command: event.command,
          commandId: event.commandId,
          state: 'reading',
        },
      },
    }
  if (event.type === 'compressSubmit' || event.type === 'compressCheck') {
    const current = prev.compressions[event.branch]
    if (!current || current.operationId !== event.operationId) return prev
    return {
      ...prev,
      compressions: {
        ...prev.compressions,
        [event.branch]: {
          ...current,
          state: event.type === 'compressSubmit' ? 'posting' : 'checking',
          ...(event.type === 'compressSubmit' ? { body: event.body } : {}),
        },
      },
    }
  }
  if (event.type === 'compressAck' || event.type === 'compressFail') {
    const current = prev.compressions[event.branch]
    if (!current || current.operationId !== event.operationId) return prev
    const compressions = { ...prev.compressions }
    delete compressions[event.branch]
    if (event.type === 'compressFail') return { ...prev, compressions }
    const draft = prev.drafts[event.branch]
    const clears =
      draft &&
      (draft.commandId === current.commandId || (!draft.commandId && draft.command === current.command))
    const drafts = clears
      ? { ...prev.drafts, [event.branch]: { ...draft, command: undefined, commandId: undefined } }
      : prev.drafts
    return { ...prev, compressions, drafts }
  }
  const key = event.operationId,
    outbox = { ...prev.outbox },
    sent = outbox[key]
  if (event.type === 'begin') {
    const draft = prev.drafts[event.branch]
    if (sent || !draft?.text.trim()) return prev
    outbox[key] = { branch: event.branch, draft, state: 'posting' }
    return { ...prev, drafts: { ...prev.drafts, [event.branch]: { text: '' } }, outbox }
  }
  if (!sent) return prev
  if (event.type === 'ack') delete outbox[key]
  else if (event.type === 'failed') {
    const current = prev.drafts[sent.branch]
    if (!current?.text && !current?.skills?.length && !current?.mentions?.length && !current?.command) {
      delete outbox[key]
      return { ...prev, drafts: { ...prev.drafts, [sent.branch]: sent.draft }, outbox }
    }
    outbox[key] = { ...sent, state: 'failed' }
  } else outbox[key] = { ...sent, state: 'checking' }
  return { ...prev, outbox }
}

export interface Token {
  symbol: '@' | '/' | '+'
  query: string
  start: number
  end: number
}
export function trigger(draft: Input, caret: number): Token | undefined {
  const text = draft.text.slice(0, caret)
  const found = /(?:^|[\s，。；、：！？（(【\p{Script=Han}])([@/])([^\s/@]*)$/u.exec(text)
  if (!found) return
  const start = caret - found[2].length - 1
  if (draft.mentions?.some((m) => m.span && m.span[0] <= start && start < m.span[1])) return
  return { symbol: found[1] as Token['symbol'], query: found[2], start, end: caret }
}
// Textarea selection positions are UTF-16 offsets. Keep a reference only when its entire text survives.
function patch(draft: Draft, start: number, end: number, insert: string): Draft {
  const text = draft.text.slice(0, start) + insert + draft.text.slice(end)
  const delta = insert.length - (end - start)
  const mentions: Input['mentions'] = []
  for (const ref of draft.mentions ?? []) {
    if (!ref.span) continue
    const [a, b] = ref.span
    if (b <= start) mentions.push(ref)
    else if (a >= end) mentions.push({ ...ref, span: [a + delta, b + delta] })
  }
  return { ...draft, text, mentions }
}
export function edit(draft: Draft, text: string): Draft {
  const old = draft.text
  if (text === old) return draft
  let start = 0,
    tail = 0
  const length = Math.min(text.length, old.length)
  while (start < length && text[start] === old[start]) start++
  while (tail < length - start && text.at(-tail - 1) === old.at(-tail - 1)) tail++
  return patch(draft, start, old.length - tail, text.slice(start, text.length - tail))
}
export type Choice = { kind: 'path' | 'branch' | 'skill' | 'command'; id: string; label: string }
export function replaceToken(draft: Draft, token: Token, choice?: Choice): Draft {
  const target = choice?.kind === 'path' || choice?.kind === 'branch'
  const insert = target ? '@' + choice.label + ' ' : ''
  const next = patch(draft, token.start, token.end, insert)
  if (choice?.kind === 'skill') next.skills = [...new Set([...(next.skills ?? []), choice.id])]
  if (choice && (choice.kind === 'path' || choice.kind === 'branch')) {
    next.mentions?.push({
      kind: choice.kind,
      id: choice.id,
      span: [token.start, token.start + insert.length - 1],
    })
    next.mentions?.sort((a, b) => (a.span?.[0] ?? 0) - (b.span?.[0] ?? 0))
  }
  return next
}
