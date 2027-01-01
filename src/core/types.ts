import type { Locale } from '../i18n/types.ts'

export type Id = string
export type AttachmentKind = 'image' | 'text' | 'binary'
export interface Attachment {
  id: Id
  name: string
  mime: string
  size: number
  kind: AttachmentKind
}
export interface Input {
  text: string
  skills?: string[]
  mentions?: { kind: 'branch' | 'path'; id: string; span?: [number, number] }[]
  attachments?: Attachment[]
}
export interface Message extends Input {
  to: Id
  operationId?: Id
}
export interface Route {
  branch: Id
  record: Id | null
  source: Id
}
export interface Delivery extends Input {
  /** Explicit skill contents captured by the host at acceptance, keyed by version. */
  skillBodies?: Record<string, string>
  messageId: Id
  to: Id
  actor: 'user' | 'agent'
  from?: Id
  sentAt?: Route
  reference?: Interval
  state: 'queued' | 'cancelled' | 'written'
  receivedAs?: 'text' | 'reference'
  receivedAt?: Route
}
export type Thinking = 'off' | 'on' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export interface Branch {
  modelTarget?: string
  id: Id
  name: string
  model: string
  thinking?: Thinking
  tip: Id | null
  queue: Id[]
  origin?: Route
  originVersion?: Id
  source: string
  active?: string
  paused?: boolean
  interrupted?: Id
  continuing?: boolean
  next?: Id
  epoch?: number
  jobs?: Id[]
  acknowledged?: Id
  automatic?: Id
  revision?: number
  take?: { messages: Id[]; basis: string; reference?: boolean }
  stopped?: string
  /** Deleted branches keep their identity for historical references and are hidden from active views. */
  deleted?: boolean
}
export interface Receipt {
  operationId: Id
  version: number
  record?: Id
  source?: Id
  replacement?: Id
  messageId?: Id
  branchId?: Id
  to?: Id
}
export interface Operation extends Receipt {
  digest: string
  phase: 'done' | 'running' | 'failed' | 'cancelled'
  attempt: number
  result?: { record?: string; source?: string; replacement?: string; messageId?: string; to?: string }
  error?: string
}
export interface Rows {
  session: {
    initialBranchId: Id
    allowance?: { used: number; limit: number; guard: string }
  }
  nodes: Node
  replacements: Replacement
  records: Item
  sources: Position
  executions: Execution
  branches: Branch
  deliveries: Delivery
  operations: Operation
  jobs: Job
  results: { text: string; truncated?: boolean }
  cursors: { origin: string; offset: number }
  pluginVersions: PluginRevision
}
export type Table = keyof Rows
export interface Options {
  model: string
  thinking?: Thinking
  sessionId?: string
  storage?: Storage
  initialState?: Saved | null
  maxCalls?: number
  pageChars?: number
  measure?: (projection: Projection) => Capacity
  /** Opaque binding for the destination authorized for this branch. */
  modelTarget?: (model: string) => string | undefined
  /** Current interface language for generated names and notices; defaults to Chinese. */
  locale?: () => Locale
  modelInfo?: (model: string) => { provider: string; model: string }
  defaultThinking?: (model: string) => Thinking | undefined
  maxBatchBytes?: (model: string) => number | undefined
  selectSkills?: (keys: string[]) => Record<string, string>
  /** Resolve an existing file in this session's workspace. Required for agent forwarding. */
  lookupAttachment?: (id: Id) => Attachment | undefined
  generate?: (material: Material, signal: AbortSignal) => Promise<string>
  execute?: (turn: Turn) => Promise<void>
  /** The host checks its own permissions before asking listeners for a veto. */
  beforeTool?: (
    event: ToolCheck,
    signal: AbortSignal,
  ) => string | void | Promise<string | undefined> | Promise<void>
  onEvent?: (event: CoreEvent) => void
}

type StoredTable = Exclude<Table, 'jobs'>
export type Entry = { table: StoredTable; key: Id; value: Rows[StoredTable] }
export interface Change {
  sessionId: Id
  changeId: Id
  version: number
  events: { table: Table; key: Id }[]
}
export interface Saved {
  sessionId: Id
  version: number
  format: number
  entries: Entry[]
}
export interface Commit extends Change {
  baseVersion: number
  format: number
  put: Entry[]
  remove: Pick<Entry, 'table' | 'key'>[]
}
export type Decision =
  | { kind: 'committed'; changeId: Id; version: number }
  | { kind: 'unknown' }
  | { kind: 'rejected'; reason: string }
export interface Storage {
  confirmChange(change: Commit): Promise<Decision>
  resolveChange(sessionId: Id, changeId: Id): Promise<Decision>
}

export type Selection = { current: Id; source?: never } | { source: Id; current?: never }
export type Point = Selection & { record: Id }
export interface Fork {
  operationId?: Id
  from: Point | { start: Id }
  name?: string
  model?: Id
  task?: Input | string
}
export interface Position {
  bounds?: { first: Id; context: Id }
  branch: Id
  tip: Id | null
  omitted: string[]
  /** Explicit state at this tip, e.g. after a local edit without a new record. */
  pluginVersion?: Id
}
export interface Node {
  id: Id
  record: Id
  prev: Id | null
  /** State on this path immediately before the record was appended. */
  previousVersion?: Id
}
export interface Item extends Input {
  id: Id
  kind: 'message' | 'response' | 'summary' | 'omit'
  branch: Id
  created: number
  messageId?: Id
  actor?: 'agent' | 'user'
  from?: Id
  executionId?: Id
  automatic?: boolean
  attachment?: { characters: number; bytes: number }
  calls?: Call[]
  activity?: string
  interrupted?: boolean
  /** The response stopped at the output limit; its tool calls did not run. */
  truncated?: boolean
  reference?: Interval
  /** Number of records a manual omit record replaced. */
  omittedRecords?: number
}
export interface Line extends Item {
  skillBodies?: Delivery['skillBodies']
  inProgress?: boolean
  node: Id
  source: Id
  segment: Id
}
export interface Execution {
  retry?: { attempt: number; count: number; seconds: number }
  id: Id
  owner: Id
  input: Id
  batch: Id[]
  capacity?: Capacity
  record?: Id
  finished: boolean
  /** All paths waiting on this response see the same tool commits. */
  pluginVersion?: Id
  pendingReplacement?: { replacement: Id; callId: Id }
  model: string
  modelInfo?: { provider: string; model: string; target?: string }
  thinking?: Thinking
  error?: string
}
export interface Invocation {
  id: Id
  name: string
  args: Record<string, unknown>
  pluginId?: Id
}
export interface Page {
  origin: string
  start: number
  end: number
  total: number
  cursor?: string
  reason?: 'batch_limit' | 'no_space'
  expired?: boolean
}
export interface Outcome {
  state: 'done' | 'error' | 'aborted'
  text: string
  exitCode?: number
  truncated?: boolean
  page?: Page
  snapshot?: unknown
}
export interface Call extends Invocation {
  snapshot?: unknown
  /** The adapter is still authorizing the call, so no effect has been dispatched. */
  checking?: true
  progress?: string
  /** Host decision, saved before dispatch and independent of the external result. */
  authorization?: {
    target: string
    revision: string
    policy: string
    decision: 'approved' | 'automatic' | 'denied' | 'cancelled'
  }
  exitCode?: number
  omitted?: boolean
  state: Outcome['state'] | 'pending' | 'running' | 'unknown' | 'skipped'
  text?: string
  truncated?: boolean
  page?: Page
}
export interface Capacity {
  input?: number
  window?: number
  reserve?: number
  limit?: number
  exact?: boolean
  localBytes?: { input: number; limit: number }
  fixed?: number
}
export type Projection = Omit<Material, 'purpose'> & { purpose: 'task' | Material['purpose'] }
export interface Turn {
  retry?(waiting: Execution['retry']): Promise<boolean>
  sessionId?: string
  capacity?: Capacity
  branch: string
  /** Current display name of the branch, for the model-visible identity line. */
  branchName?: string
  model: string
  thinking?: Thinking
  executionId: string
  signal: AbortSignal
  records: Line[]
  progress(callId: string, text: string, authorization?: Call['authorization']): Promise<boolean>
  respond(text: string, calls?: Invocation[], activity?: string): Promise<string | false>
  invoke(id: string, textBeforeTools?: string): Promise<Outcome>
  startCall(id: string, needsCheck?: boolean): Promise<boolean>
  checkTool?(id: string, args: Record<string, unknown>): Promise<void>
  finishCall(id: string, outcome: Outcome): Promise<boolean>
}

export interface ToolIdentity {
  sessionId: Id
  branch: Id
  executionId: Id
  callId: Id
  name: string
  source: 'builtin' | 'plugin' | 'mcp'
  pluginId?: Id
}
export interface ToolCheck extends ToolIdentity {
  args: Record<string, unknown>
}
export type CoreEvent =
  | (ToolIdentity & {
      type: 'toolResult'
      state: Exclude<Call['state'], 'pending' | 'running'>
    })
  | {
      type: 'branchCreated'
      sessionId: Id
      branch: Id
      origin?: Route
      version?: Id
      executionId?: Id
    }

export interface PluginState {
  version: Id | null
  value?: unknown
  schema?: string
}
export interface PluginWrite extends PluginState {
  value: unknown
  branch: Id
  pluginId: Id
  executionId?: Id
  callId?: Id
}
export interface PluginVersion extends Route {
  version: Id
  created: number
}
export interface PluginRevision extends PluginVersion {
  pluginId: Id
  value: unknown
  schema?: string
  previous?: Id
  executionId?: Id
  callId?: Id
}
export interface PluginFork {
  branch: Id
  pluginId: Id
  version: Id
  name?: string
  operationId?: Id
}
export interface MessagePoint {
  branch: Id
  source: Id
  record: Id
  writer?: Id
}
export interface MessageSource extends MessagePoint {
  writer: Id
  kind: 'user' | 'branch' | 'response' | 'summary'
  text: string
  complete: boolean
  reason?: string
}

export interface Job {
  id: Id
  branch: Id
  kind: 'omit' | 'summary' | 'send'
  range: Interval
  focus?: string
  to?: Id
  sentAt?: Route
  /** Interface language when the job was submitted, for generated notice text. */
  language?: Locale
}
export interface Material {
  purpose: 'summary' | 'send' | 'question' | 'automatic'
  model: string
  thinking?: Thinking
  branch: string
  branchName?: string
  selection: string[]
  records: Line[]
  focus?: string
  question?: string
}
export interface ManualRange {
  view: string
  firstSegment: string
  lastSegment: string
  /** The host has already shown and confirmed this exact view. */
  confirmed?: true
}
export interface Interval {
  first: string
  last: string
  source: string
}
export interface Replacement {
  id: string
  branch: string
  mode: 'summary' | 'omit'
  before: Id
  after: Id
  record: string
  range: Interval
  automatic: boolean
}
export type Control = { branch: Id; guard: string; operationId?: string } & (
  | { kind: 'replace'; range: ManualRange; mode?: 'omit' | 'summary'; focus?: string }
  | { kind: 'sendSummary'; range: ManualRange; to: string; focus?: string }
  | { kind: 'cancelJob' | 'retryJob'; jobId: string }
  | { kind: 'processPrefix'; messages: Id[] }
  | { kind: 'acceptReference'; messageId: Id; confirmed: true }
  | { kind: 'stop' | 'continue' | 'resume' | 'drain' }
  | { kind: 'deleteBranch'; confirmed: true; stop?: true }
  | { kind: 'rename'; name: string }
  | { kind: 'model'; model: string; thinking?: Thinking }
  | { kind: 'cancelDelivery'; messageId: Id }
  | { kind: 'sendDirect'; text: string; to: string; attachments?: Attachment[] }
  | {
      kind: 'forkSegment'
      model?: string
      at: { view: string; segment: string } | 'root'
      name?: string
      task?: Input | string
    }
)
export type Action = { kind: Control['kind']; guard: string; target?: string }

export type Span = { first: Id; last: Id }
export type Path = Selection | { contextOf: Id }
export type Area =
  | { on: Path; span: Span }
  | { on: Path; through: Id }
  | { source: Id }
  | { originalOf: Id; part?: Span }
  | { compression: { latest: 'self' } | { at: Id } | { previousOf: Id }; full?: boolean; part?: Span }
export type ReadTarget =
  | { record: Id; result?: string; offset?: number; length?: number }
  | { locations: Id; branch?: Id }
  | { sharedAt: Point }
  | { around: Point; before: number; after: number }
  | { range: Area }
  | { position: Point }
  | { path: Path }
export type Search = { term: string; scope: 'session' | Path | { range: Area }; references?: boolean }
export interface Place extends Route {
  current: boolean
  replacement?: string
}
export interface Hit {
  record: string
  kind: Item['kind']
  preview: string
  matches: (
    | { field: 'record' | 'text' | 'reference' }
    | { field: 'toolName' | 'toolArgs' | 'toolResult'; callId: string }
  )[]
  locations: Place[]
}
export interface ReadResult {
  branch?: string
  source?: string
  lines?: Line[]
  record?: Item & { inProgress?: boolean }
  locations?: Place[]
  branches?: string[]
  compression?: string
  result?: Call
  offset?: number
  length?: number
  total?: number
}
