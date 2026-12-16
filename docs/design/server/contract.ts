// Design types for one session. The transport never takes a raw Core fork request.
import type { Tree, Change } from '../core/contract.ts'
type Body<T> = T extends unknown ? Omit<T,'operationId'> : never
type Path = { sessionId: string, epoch: string }
export type Command = Path & {
  operationId: string
  body: ({ kind: 'send' } & Body<Parameters<Tree['send']>[0]>) | Body<Parameters<Tree['control']>[0]>
}
export type Accepted = Path & {
  operationId: string, version: number, messageId?: string,
  current?: Awaited<ReturnType<Tree['operation']>>
}
export type Snapshot = Path & Awaited<ReturnType<Tree['snapshot']>>
export type Frame = (Path & (
  | { type: 'change', change: Change }
  | { type: 'ready', version: number }
  | { type: 'reset', reason: 'epoch' | 'expired' | 'gap' }
  | { type: 'preview', executionId: string, recordId: string, sequence: number, text: string }
))
export type Cursor = Path & { version: number }

// One decision for a whole commit. The caller discards all frames from obsolete connections.
export function receive(cursor: Cursor, frame: Frame) {
  if (cursor.sessionId!==frame.sessionId) return 'discard'
  if (cursor.epoch!==frame.epoch || frame.type==='reset') return 'reload'
  if (frame.type==='ready') return frame.version===cursor.version ? 'live' : 'reload'
  if (frame.type==='preview') return 'preview'
  const {change}=frame
  if (change.sessionId!==cursor.sessionId) return 'reload'
  if (change.version<=cursor.version) return 'discard'
  return change.version===cursor.version+1 ? 'apply' : 'reload'
}
