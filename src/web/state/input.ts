import type { Input, Thinking } from '../../core/index.ts'
import type { CommandBody } from '../../protocol/index.ts'

export type PendingCommand = 'replace' | 'customReplace'
export type Draft = Input & { command?: PendingCommand; commandId?: string }
type Outgoing = { branch: string; draft: Input; state: 'posting' | 'checking' | 'failed' }
export type CompressionFinding = 'running' | 'absent' | 'foreign' | 'stale'
export type CompressionSpan = {
  mode: 'summary' | 'omit'
  first: number
  last: number
  records: number
}
export type Compression = {
  branch: string
  operationId: string
  command: PendingCommand
  commandId: string
  epoch: string
  state: 'reading' | 'posting' | 'unknown'
  body?: CommandBody
  span?: CompressionSpan
  finding?: CompressionFinding
  querying?: boolean
  problem?: string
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
      epoch: string
    }
  | {
      type: 'compressSubmit'
      branch: string
      operationId: string
      body: CommandBody
      span?: CompressionSpan
    }
  | { type: 'compressCheck'; branch: string; operationId: string }
  | { type: 'compressQueryStart' | 'compressResend'; branch: string; operationId: string }
  | { type: 'compressFinding'; branch: string; operationId: string; finding: CompressionFinding }
  | { type: 'compressProblem'; branch: string; operationId: string; problem: string }
  | { type: 'compressAck' | 'compressFail' | 'compressDrop'; branch: string; operationId: string }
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
  if (event.type === 'compressBegin') {
    const compressions = { ...prev.compressions }
    // 用户重新发出同一条命令标签时，只清理已经确定无法执行的原记录。
    for (const [key, entry] of Object.entries(compressions)) {
      const dead = entry.finding === 'absent' || entry.finding === 'foreign' || entry.finding === 'stale'
      if (entry.branch === event.branch && entry.commandId === event.commandId && dead)
        delete compressions[key]
    }
    compressions[event.operationId] = {
      branch: event.branch,
      operationId: event.operationId,
      command: event.command,
      commandId: event.commandId,
      epoch: event.epoch,
      state: 'reading',
    }
    return { ...prev, compressions }
  }
  if (
    event.type === 'compressSubmit' ||
    event.type === 'compressCheck' ||
    event.type === 'compressQueryStart' ||
    event.type === 'compressResend' ||
    event.type === 'compressFinding' ||
    event.type === 'compressProblem' ||
    event.type === 'compressAck' ||
    event.type === 'compressFail' ||
    event.type === 'compressDrop'
  ) {
    const current = prev.compressions[event.operationId]
    if (!current || current.branch !== event.branch) return prev
    if (event.type === 'compressSubmit' || event.type === 'compressCheck') {
      const reset =
        event.type === 'compressSubmit'
          ? { state: 'posting' as const, body: event.body, span: event.span }
          : { state: 'unknown' as const }
      return {
        ...prev,
        compressions: {
          ...prev.compressions,
          [event.operationId]: {
            ...current,
            ...reset,
            finding: undefined,
            querying: false,
            problem: undefined,
          },
        },
      }
    }
    if (event.type === 'compressQueryStart') {
      return {
        ...prev,
        compressions: {
          ...prev.compressions,
          [event.operationId]: { ...current, querying: true, problem: undefined },
        },
      }
    }
    if (event.type === 'compressResend') {
      return {
        ...prev,
        compressions: {
          ...prev.compressions,
          [event.operationId]: {
            ...current,
            state: 'posting',
            querying: false,
            finding: undefined,
            problem: undefined,
          },
        },
      }
    }
    if (event.type === 'compressFinding') {
      return {
        ...prev,
        compressions: {
          ...prev.compressions,
          [event.operationId]: {
            ...current,
            state: 'unknown',
            querying: false,
            problem: undefined,
            finding: event.finding,
          },
        },
      }
    }
    if (event.type === 'compressProblem') {
      return {
        ...prev,
        compressions: {
          ...prev.compressions,
          [event.operationId]: {
            ...current,
            state: 'unknown',
            querying: false,
            finding: undefined,
            problem: event.problem,
          },
        },
      }
    }
    if (event.type === 'compressAck' || event.type === 'compressFail' || event.type === 'compressDrop') {
      const compressions = { ...prev.compressions }
      delete compressions[event.operationId]
      if (event.type === 'compressFail') return { ...prev, compressions }
      const draft = prev.drafts[event.branch]
      const clears =
        draft &&
        (draft.commandId === current.commandId ||
          (!draft.commandId && draft.command === current.command))
      const drafts = clears
        ? { ...prev.drafts, [event.branch]: { ...draft, command: undefined, commandId: undefined } }
        : prev.drafts
      return { ...prev, compressions, drafts }
    }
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

export function compressionsOf(local: Local, branch: string) {
  return Object.values(local.compressions).filter((entry) => entry.branch === branch)
}
// 同分支、同服务实例下与完整请求一致的待确认或提交中记录，用于避免重复登记。
export function activeCompression(local: Local, branch: string, epoch: string, body: CommandBody) {
  const key = JSON.stringify(body)
  return Object.values(local.compressions).find(
    (entry) =>
      entry.branch === branch &&
      entry.epoch === epoch &&
      (entry.state === 'unknown' || entry.state === 'posting') &&
      entry.body &&
      JSON.stringify(entry.body) === key,
  )
}
// 命令标签与哪次压缩提交绑定，用于禁用重复发送并显示待确认说明。
export function pendingCompression(local: Local, branch: string, draft: Draft) {
  return Object.values(local.compressions).find(
    (entry) =>
      entry.branch === branch &&
      (draft.commandId
        ? entry.commandId === draft.commandId
        : !!draft.command && entry.command === draft.command),
  )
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
