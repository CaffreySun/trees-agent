import type { Change, Control, Line, Message, Operation, Receipt } from '../core/index.ts'
import type { Session } from '../sdk/index.ts'

type Body<T> = T extends unknown ? Omit<T, 'operationId'> : never
export type ControlBody =
  | Body<Exclude<Control, { kind: 'replace' }>>
  | (Body<Extract<Control, { kind: 'replace' }>> & { range: { confirmed: true } })
export type CommandBody =
  | ControlBody
  | ({ kind: 'send' } & Body<Message>)
  | { kind: 'pauseAll'; expected: string }
  | { kind: 'grant'; guard: string }
export interface Route {
  sessionId: string
  epoch: string
}
export type Command = Route & { body: CommandBody; operationId: string; modelGuard?: string }
export type Accepted = Route & Receipt & { current?: Omit<Operation, 'digest'> }
export type Snapshot = Awaited<ReturnType<Session['snapshot']>>
export type Segment = Pick<Line, 'kind' | 'from' | 'automatic'> & {
  id: string
  first: string
  last: string
  preview: string
  count: number
  running: boolean
}
export type Cursor = Route & { version: number }
export type Frame = Route &
  (
    | { type: 'ready'; version: number }
    | { type: 'change'; change: Change }
    | { type: 'reset'; reason: 'epoch' | 'expired' | 'gap' }
  )
export function receive(cursor: Cursor, frame: Frame) {
  if (cursor.sessionId !== frame.sessionId) return 'discard'
  if (cursor.epoch !== frame.epoch || frame.type === 'reset') return 'reload'
  if (frame.type === 'ready') return frame.version === cursor.version ? 'live' : 'reload'
  if (frame.change.sessionId !== cursor.sessionId) return 'discard'
  if (frame.change.version <= cursor.version) return 'discard'
  return frame.change.version === cursor.version + 1 ? 'apply' : 'reload'
}
