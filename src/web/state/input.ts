import type { Attachment, AttachmentKind, Input, Thinking } from '../../core/index.ts'
import { skillLocation } from '../../core/skills.ts'
import type { CommandBody } from '../../protocol/index.ts'

export interface LocalFile {
  key: string
  position?: number
  name: string
  size: number
  mime: string
  kind: AttachmentKind
  file: File
  preview?: string
  status: 'uploading' | 'failed'
  error?: string
}
export type PendingCommand = 'replace' | 'customReplace'
export type Draft = Input & { files?: LocalFile[]; command?: PendingCommand; commandId?: string }
export type LocalTarget = { branch: string } | { workspace: string }
type Outgoing = { branch: string; draft: Input; state: 'posting' | 'checking' | 'failed' }
export type CompressionFinding = 'running' | 'absent' | 'foreign' | 'stale' | 'rejected'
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
  checkAt?: number
  querying?: boolean
  problem?: string
}
export type Opening = {
  name: string
  task: string
  operationId?: string
  model?: string
  thinking?: Thinking
  skills?: string[]
  mentions?: Input['mentions']
  attachments?: Attachment[]
  files?: LocalFile[]
}
interface Local {
  openings: Record<string, Opening>
  drafts: Record<string, Draft>
  outbox: Record<string, Outgoing>
  compressions: Record<string, Compression>
}
export const initial: Local = { openings: {}, drafts: {}, outbox: {}, compressions: {} }
export type AttachmentChange =
  | { type: 'attach'; files: LocalFile[] }
  | { type: 'upload-failed'; key: string; error: string }
  | { type: 'upload-retry'; key: string }
  | { type: 'uploaded'; key: string; attachment: Attachment }
  | { type: 'remove-file'; key: string }
  | { type: 'remove-attachment'; id: string }
type AttachmentEvent = AttachmentChange & { target: LocalTarget }
type Event =
  | { type: 'prepare'; workspace: string; value: Opening }
  | { type: 'created'; workspace: string; branch: string; operationId: string; check: boolean }
  | { type: 'edit'; branch: string; draft: Draft }
  | { type: 'insert'; branch: string; at: number; text: string }
  | { type: 'begin'; branch: string; operationId: string; draft?: Input }
  | { type: 'removed'; branches: string[] }
  | { type: 'ack' | 'uncertain' | 'failed'; operationId: string }
  | AttachmentEvent
  | CompressionEvent
type CompressionEvent =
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
  | {
      type: 'compressFinding'
      branch: string
      operationId: string
      finding: CompressionFinding
      checkAt?: number
    }
  | { type: 'compressProblem'; branch: string; operationId: string; problem: string }
  | { type: 'compressAck' | 'compressFail' | 'compressDrop'; branch: string; operationId: string }
export type AttachmentFields = { files?: LocalFile[]; attachments?: Attachment[] }
// The wire format contains only completed attachments. While uploading, keep
// each local file's place among them, including across retries and removals.
export function orderedAttachments({ files, attachments }: AttachmentFields) {
  const items: (LocalFile | Attachment)[] = [...(attachments ?? [])]
  for (const file of files ?? []) items.splice(file.position ?? items.length, 0, file)
  return items
}
export function updateAttachments<T extends AttachmentFields>(draft: T, event: AttachmentChange): T {
  const items = orderedAttachments(draft)
  if (event.type === 'attach') items.push(...event.files)
  else if (event.type === 'remove-attachment') {
    const at = items.findIndex((x) => 'id' in x && x.id === event.id)
    if (at === -1) return draft
    items.splice(at, 1)
  } else {
    const at = items.findIndex((x) => 'key' in x && x.key === event.key)
    const file = items[at]
    if (!file || !('key' in file)) return draft
    if (event.type === 'remove-file') items.splice(at, 1)
    else if (event.type === 'uploaded') items[at] = event.attachment
    else
      items[at] = {
        ...file,
        status: event.type === 'upload-failed' ? 'failed' : 'uploading',
        error: event.type === 'upload-failed' ? event.error : undefined,
      }
  }
  const files: LocalFile[] = [],
    attachments: Attachment[] = []
  for (const item of items) {
    if ('key' in item) files.push({ ...item, position: files.length + attachments.length })
    else if (!attachments.some((a) => a.id === item.id)) attachments.push(item)
  }
  const next = { ...draft }
  if (files?.length) next.files = files
  else delete next.files
  if (attachments?.length) next.attachments = attachments
  else delete next.attachments
  return next
}
function patchTarget(prev: Local, event: AttachmentEvent): Local {
  if ('branch' in event.target) {
    const current = prev.drafts[event.target.branch] ?? { text: '' }
    return {
      ...prev,
      drafts: { ...prev.drafts, [event.target.branch]: updateAttachments(current, event) },
    }
  }
  const workspace = event.target.workspace
  const current = prev.openings[workspace] ?? { name: '', task: '' }
  const opening = updateAttachments(current, event)
  return { ...prev, openings: { ...prev.openings, [workspace]: opening } }
}
export function outgoing(draft: Pick<Input, 'text' | 'skills' | 'mentions' | 'attachments'>): Input {
  const value: Input = { text: draft.text }
  if (draft.skills?.length) value.skills = draft.skills
  if (draft.mentions?.length) value.mentions = draft.mentions
  if (draft.attachments?.length) value.attachments = draft.attachments
  return value
}
export function hasAttachments(draft: AttachmentFields) {
  return !!(draft.files?.length || draft.attachments?.length)
}
export function hasDraft(draft: AttachmentFields & { text?: string }) {
  return !!draft.text?.trim() || hasAttachments(draft)
}
export function uploadingFiles(draft: { files?: LocalFile[] }) {
  return !!draft.files?.some((x) => x.status === 'uploading')
}
export function failedFiles(draft: { files?: LocalFile[] }) {
  return !!draft.files?.some((x) => x.status === 'failed')
}
export function input(prev: Local, event: Event): Local {
  if (event.type === 'removed') {
    const gone = new Set(event.branches)
    return {
      ...prev,
      drafts: Object.fromEntries(Object.entries(prev.drafts).filter(([branch]) => !gone.has(branch))),
      outbox: Object.fromEntries(
        Object.entries(prev.outbox).filter(([, entry]) => !gone.has(entry.branch)),
      ),
      compressions: Object.fromEntries(
        Object.entries(prev.compressions).filter(([, entry]) => !gone.has(entry.branch)),
      ),
    }
  }
  if (event.type === 'prepare')
    return { ...prev, openings: { ...prev.openings, [event.workspace]: event.value } }
  if (event.type === 'created') {
    const openings = { ...prev.openings }
    const opening = openings[event.workspace]
    if (opening?.operationId !== event.operationId) return prev
    delete openings[event.workspace]
    const outbox = { ...prev.outbox }
    if (opening.task.trim() || opening.attachments?.length) {
      const draft: Input = {
        text: opening.task,
        ...(opening.skills?.length ? { skills: opening.skills } : {}),
        ...(opening.mentions?.length ? { mentions: opening.mentions } : {}),
        ...(opening.attachments?.length ? { attachments: opening.attachments } : {}),
      }
      outbox[event.operationId + '.first'] = {
        branch: event.branch,
        draft,
        state: event.check ? 'checking' : 'posting',
      }
    }
    return { ...prev, openings, outbox }
  }
  if (
    event.type === 'attach' ||
    event.type === 'upload-failed' ||
    event.type === 'upload-retry' ||
    event.type === 'uploaded' ||
    event.type === 'remove-file' ||
    event.type === 'remove-attachment'
  )
    return patchTarget(prev, event)
  if (event.type === 'edit') return { ...prev, drafts: { ...prev.drafts, [event.branch]: event.draft } }
  if (event.type === 'insert') {
    // Attachments and receipts may have arrived while the user reviewed the preview.
    const draft = prev.drafts[event.branch] ?? { text: '' }
    const next = patch(draft, event.at, event.at, event.text)
    return { ...prev, drafts: { ...prev.drafts, [event.branch]: next } }
  }
  if ('branch' in event && event.type !== 'begin') return updateCompression(prev, event)
  const key = event.operationId,
    outbox = { ...prev.outbox },
    sent = outbox[key]
  if (event.type === 'begin') {
    const draft = event.draft ?? prev.drafts[event.branch]
    if (sent || !draft || !(draft.text.trim() || draft.attachments?.length)) return prev
    outbox[key] = { branch: event.branch, draft: outgoing(draft), state: 'posting' }
    return { ...prev, drafts: { ...prev.drafts, [event.branch]: { text: '' } }, outbox }
  }
  if (!sent) return prev
  if (event.type === 'ack') delete outbox[key]
  else if (event.type === 'failed') {
    const current = prev.drafts[sent.branch]
    if (
      !current?.text &&
      !current?.skills?.length &&
      !current?.mentions?.length &&
      !(current && hasAttachments(current)) &&
      !current?.command
    ) {
      delete outbox[key]
      return { ...prev, drafts: { ...prev.drafts, [sent.branch]: sent.draft }, outbox }
    }
    outbox[key] = { ...sent, state: 'failed' }
  } else outbox[key] = { ...sent, state: 'checking' }
  return { ...prev, outbox }
}

function updateCompression(prev: Local, event: CompressionEvent): Local {
  const { branch, operationId } = event
  const compressions = { ...prev.compressions }
  if (event.type === 'compressBegin') {
    for (const [key, entry] of Object.entries(compressions)) {
      if (
        entry.branch === branch &&
        entry.commandId === event.commandId &&
        entry.finding &&
        entry.finding !== 'running'
      )
        delete compressions[key]
    }
    const { type: _, ...target } = event
    compressions[operationId] = { ...target, state: 'reading' }
    return { ...prev, compressions }
  }
  const current = compressions[operationId]
  if (!current || current.branch !== branch) return prev
  const change = (patch: Partial<Compression>): Local => {
    compressions[operationId] = {
      ...current,
      querying: false,
      finding: undefined,
      checkAt: undefined,
      problem: undefined,
      ...patch,
    }
    return { ...prev, compressions }
  }
  switch (event.type) {
    case 'compressSubmit':
      return change({ state: 'posting', body: event.body, span: event.span })
    case 'compressResend':
      return change({ state: 'posting' })
    case 'compressCheck':
      return change({ state: 'unknown' })
    case 'compressQueryStart':
      return change({ querying: true, finding: current.finding, checkAt: current.checkAt })
    case 'compressFinding':
      return change({ state: 'unknown', finding: event.finding, checkAt: event.checkAt })
    case 'compressProblem':
      return change({ state: 'unknown', problem: event.problem })
    case 'compressFail':
      // Once sent, a direct command is bound to its original selection. Never
      // turn a server rejection into a fresh "compress everything" shortcut.
      if (current.body && current.command === 'replace')
        return change({ state: 'unknown', finding: 'rejected' })
      delete compressions[operationId]
      return { ...prev, compressions }
    case 'compressAck':
    case 'compressDrop': {
      delete compressions[operationId]
      const draft = prev.drafts[branch]
      const clears =
        draft &&
        (draft.commandId ? draft.commandId === current.commandId : draft.command === current.command)
      const drafts = clears
        ? { ...prev.drafts, [branch]: { ...draft, command: undefined, commandId: undefined } }
        : prev.drafts
      return { ...prev, compressions, drafts }
    }
  }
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
  // Unicode punctuation includes _ and -, which commonly end a directory
  // name or the local part of an address. Keep those separators literal.
  const found = /(?:^|\s|(?![@/\\_-]|\.[/])\p{P})([@/])([^\s/@]*)$/u.exec(text)
  if (!found) return
  const start = caret - found[2].length - 1
  if (found[1] === '/' && /\b[a-z]:$/i.test(text.slice(0, start))) return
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
export function edit(draft: Draft, text: string, caret = text.length): Draft {
  const old = draft.text
  if (text === old) return draft
  let start = 0,
    tail = 0
  const length = Math.min(text.length, old.length)
  // A repeated prefix can extend past the actual edit (e.g. deleting the
  // first of two identical mentions). Anchor the diff at the new caret.
  const prefix = Math.min(length, caret - Math.max(0, text.length - old.length))
  while (start < prefix && text[start] === old[start]) start++
  while (tail < length - start && text.at(-tail - 1) === old.at(-tail - 1)) tail++
  return patch(draft, start, old.length - tail, text.slice(start, text.length - tail))
}
export type Choice = { kind: 'path' | 'branch' | 'skill' | 'command'; id: string; label: string }
export function replaceToken(draft: Draft, token: Token, choice?: Choice): Draft {
  const target = choice?.kind === 'path' || choice?.kind === 'branch'
  const insert = target ? '@' + choice.label + ' ' : ''
  const next = patch(draft, token.start, token.end, insert)
  if (choice?.kind === 'skill') {
    const selected = new Map((next.skills ?? []).map((id) => [skillLocation(id), id]))
    selected.set(skillLocation(choice.id), choice.id)
    next.skills = [...selected.values()]
  }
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
