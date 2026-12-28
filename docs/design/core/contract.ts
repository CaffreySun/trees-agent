// Design contract only. No Pi types or runtime implementation.
// Tree IDs are scoped by session. Attachment IDs refer to the host workspace.
// Sources, guards and cursors are opaque to the caller.
type Id = string
type Source = string
type Model = string
type Json = boolean | number | string | null | Json[] | { [k: string]: Json }
type Caller = { operationId?: Id }
export type Attachment = {
  id: Id, name: string, mime: string, size: number, kind: 'image' | 'text' | 'binary'
}
type Input = {
  text: string
  attachments?: Attachment[]
  skills?: Id[]
  mentions?: (({ kind: 'branch', branch: Id } | { kind: 'path', path: string }) &
    { span?: [number,number] })[]
}
type Selection =
  | { current: Id, source?: never }
  | { source: Source, current?: never }
type Point = Selection & { record: Id }
type Span = Selection & { first: Id, last: Id }
type Start = Point | { start: Id } // source branch at the conversation root
type Mode = { mode: 'summary', focus?: string } | { mode: 'omit', focus?: never }
type Guard = { branch: Id, guard: string }
type ManualRange = { view: Source, firstSegment: Id, lastSegment: Id }
type Reply = { operationId: Id, version: number }
type Delivery = { messageId: Id, to: Id }
type Task = string | Input
type NewBranch = { from: Start, name?: string, model?: Model }
type Route = { branch: Id, record: Id | null, source: Source }
type Status = 'idle' | 'running' | 'waiting' | 'stopped'
export type Branch = {
  id: Id, name: string, model: Model, state: Status, origin?: Route,
  tip: Route, executionId?: Id, initiator?: Id, blockedBy?: string,
  task: 'none' | 'written' | 'afterTools' | 'interrupted', interruptedExecutionId?: Id,
  queueMode: 'normal' | 'paused' | 'afterContinue',
  actions: { kind: Control['kind'], guard: string, target?: Id }[], queue: Id[], pending: Id[]
}
type Transfer = Delivery & {
  actor: 'user' | 'agent', from?: Id, sentAt?: Route, selected?: Source
} & (
  | { state: 'queued' | 'cancelled', receivedAt?: never }
  | { state: 'written', receivedAt: Route, receivedAs?: 'text' | 'reference' }
)
type Outcome = {
  operationId: Id, version: number, phase: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled',
  attempt: number, result?: Json, error?: { code: string, reason: string, actions: string[] }
}
type Observation =
  | { type: 'toolStarted', branchId: Id, executionId: Id, recordId: Id, callId: Id, source: Source, tool: string }
  | { type: 'executionChanged', branchId: Id, executionId: Id, phase: 'registered' | 'responding' | 'finished' | 'interrupted' }
  | { type: 'branchChanged', branch: Branch }
  | { type: 'recordChanged', recordId: Id }
  | { type: 'deliveryChanged', delivery: Transfer }
  | { type: 'operationChanged', operation: Outcome }
export type Change = { sessionId: Id, version: number, changeId: Id, events: Observation[] }
type Snapshot = { sessionId: Id, version: number, branches: Branch[] }
type Read =
  | { kind: 'record', record: Id, result?: Id }
  | { kind: 'execution', executionId: Id }
  | { kind: 'relations' }
  | { kind: 'locations', record: Id, branch?: Id }
  | { kind: 'range', span: Span }
  | { kind: 'segments', view: Source }
  | { kind: 'search', term: string, scope: 'session' | Selection | Span, references?: boolean }
  | { kind: 'history', branch: Id, before?: Id, summariesOnly?: boolean }
  | { kind: 'queue', branch: Id }
  | { kind: 'page', cursor: string }
type Control =
  | ({ kind: 'stop' | 'continue' | 'drain' | 'resume' } & Guard)
  | ({ kind: 'rename', name: string } & Guard)
  | ({ kind: 'model', model: Model } & Guard)
  | ({ kind: 'cancelDelivery', messageId: Id } & Guard)
  | ({ kind: 'processPrefix', messages: Id[] } & Guard)
  | ({ kind: 'acceptReference', messageId: Id, confirmed: true } & Guard)
  | ({ kind: 'retry' | 'cancelReplacement', targetOperationId: Id, attempt: number } & Guard)
  | ({ kind: 'replace', range: ManualRange } & Mode & Guard)
  | ({ kind: 'sendSummary', range: ManualRange, to: Id, focus?: string } & Guard)
  | ({ kind: 'sendDirect', to: Id, text: string, attachments?: Attachment[] } & Guard)
  | ({ kind: 'forkSegment', at: { view: Source, segment: Id } | 'root',
       task?: Task, name?: string, model?: Model } & Guard)

export interface Tree {
  readonly initialBranchId: Id
  send(request: Caller & { to: Id } & Input): Promise<Reply & Delivery>
  fork(request: Caller & NewBranch & { task: Task }): Promise<Reply & Delivery & { branchId: Id }>
  fork(request: Caller & NewBranch & { task?: never }): Promise<Reply & { branchId: Id }>
  control(request: Caller & Control): Promise<Reply>
  snapshot(): Promise<Snapshot>
  read(query: Read): Promise<{ version: number, items: Json[], cursor?: string }>
  delivery(messageId: Id): Promise<Transfer & Input>
  operation(operationId: Id): Promise<Outcome | undefined>
  subscribe(receive: (change: Change) => void): () => void
  nextEvent(filter: { type: 'toolStarted', branchId: Id, tool?: string },
    signal?: AbortSignal): Promise<Extract<Observation, { type: 'toolStarted' }>>
  close(): Promise<void>
}

// A transaction contains complete new values for changed keys, not a full session.
type Table = 'branches' | 'records' | 'nodes' | 'replacements' | 'deliveries'
  | 'executions' | 'calls' | 'sources' | 'views' | 'operations' | 'artifacts' | 'session'
type Entry = { table: Table, key: Id, value: Json }
export type Saved = { format: number, sessionId: Id, version: number, entries: Entry[] }
export type Commit = Change & {
  format: number, baseVersion: number,
  put: Entry[], remove: Pick<Entry,'table' | 'key'>[]
}
export type Decision =
  | { kind: 'committed', changeId: Id, version: number }
  | { kind: 'rejected', reason: string }
  | { kind: 'unknown' }
export type Storage = {
  sessionId: Id
  initialState: Saved | null // null only for an explicitly provisioned new session
  confirmChange: (c: Commit) => Promise<Decision>
  resolveChange: (sessionId: Id, changeId: Id) => Promise<Decision>
}
export type Tool = {
  name: string, description: string, schema: Json,
  run(args: Json, ctx: { signal: AbortSignal, sessionId: Id, branchId: Id,
    executionId: Id, callId: Id }): Promise<Json>
}
type Options = {
  model: Model, tools?: Tool[], instructions?: string,
  lookupAttachment?: (id: Id) => Attachment | undefined,
  maxBatchBytes?: (model: Model) => number | undefined,
  resolveModel?: (model: Model) => Promise<{ provider: string, model: string, baseUrl?: string, apiKey?: string }>,
  summarize?: (input: { material: Json, first: Id, last: Id, focus?: string, model: Model },
    signal: AbortSignal) => Promise<string>,
  modelFor?: (use: 'summary' | 'question', branchModel: Model) => Model
}
export type CreateTreesCore = (options: Options & (Storage |
  { sessionId?: never, initialState?: never, confirmChange?: never, resolveChange?: never })) => Promise<Tree>
