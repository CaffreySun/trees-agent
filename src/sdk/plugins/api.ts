import type { BranchSummary } from '../../core/branches.ts'
import type { CoreEvent, PluginState, ToolCheck } from '../../core/index.ts'
import type {
  PluginBranch,
  PluginCard,
  PluginCommand,
  PluginMessageKind,
  PluginSource,
  PluginTarget,
  PluginView,
  TaskReceipt,
} from '../../protocol/plugins.ts'

type Maybe<T> = T | Promise<T>
export type PluginResult = { text?: string; card?: PluginCard; view?: string }
export type MessageExcerpt = {
  kind: PluginMessageKind
  origin: PluginSource
  text: string
  complete: boolean
  selection: boolean
}
export type ViewContext = PluginTarget & {
  project: string
  state: PluginState
  readOnly: boolean
  signal: AbortSignal
}
export type ChangeContext = ViewContext & {
  save(value: unknown): Promise<{ status: 'saved' | 'unchanged'; version: string | null }>
}
type Opened = { opened: boolean; reason?: string }
export type ActionContext = ChangeContext & {
  message?: MessageExcerpt
  confirm(title: string, text: string): Promise<boolean>
  input(title: string, initial?: string, text?: string): Promise<string | undefined>
  choose(title: string, items: { id: string; label: string }[]): Promise<string | undefined>
  insert(text: string): Promise<{ inserted: boolean; reason?: string }>
  task(text: string, target?: { session: string; branch: string }): Promise<TaskReceipt>
  suggest(text: string): Promise<string | undefined>
  open(view: string): Promise<Opened>
  source(origin: PluginSource): Promise<Opened>
  enter(
    target: PluginBranch,
    options?: { item?: string; directory?: string; origin?: PluginSource },
  ): Promise<Opened & { project?: string; session?: string; branch?: string; readOnly?: boolean }>
  notify(text: string): Promise<void>
}
export type ToolContext = ChangeContext & {
  executionId: string
  callId: string
  progress(text: string): Promise<boolean>
}
export type PluginTool = {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Maybe<{ text: string; card?: PluginCard; turn?: PluginCard; error?: boolean }>
}
export type CommandRegistration = PluginCommand & {
  run(args: Record<string, unknown>, ctx: ActionContext): Maybe<PluginResult | string> | Maybe<void>
}
export type ViewRegistration = PluginView & {
  render?(ctx: ViewContext): Maybe<PluginCard | undefined>
  actions?: Record<
    string,
    (data: unknown, ctx: ActionContext) => Maybe<PluginResult | string> | Maybe<void>
  >
  locate?(item: string, ctx: ViewContext): Maybe<PluginCard | undefined>
}
export type PluginEventMap = {
  beforeTool: ToolCheck
  toolResult: Extract<CoreEvent, { type: 'toolResult' }>
  branchCreated: Extract<CoreEvent, { type: 'branchCreated' }>
  deactivate: { type: 'deactivate' }
}
export type EventHandler<K extends keyof PluginEventMap> = (
  event: PluginEventMap[K] & { project: string },
) => Maybe<void> | (K extends 'beforeTool' ? Maybe<string | undefined> : never)
export type PluginAPI = {
  id: string
  project: string
  name: string
  root: string
  signal: AbortSignal
  sessions(archived?: boolean): { id: string; name: string; archived: boolean }[]
  branches(session: string): BranchSummary[]
  stateSchema(schema: string): void
  registerCommand(command: CommandRegistration): void
  registerView(view: ViewRegistration): void
  registerTool(tool: PluginTool): void
  on<K extends keyof PluginEventMap>(event: K, handler: EventHandler<K>): () => void
  publish(view: string, card: PluginCard, target?: PluginTarget): 'accepted' | 'invalid'
  withdraw(view: string, target?: PluginTarget): 'withdrawn' | 'invalid'
  refresh(): void
}
export type PluginEntry = (api: PluginAPI) => Maybe<void> | Maybe<() => Maybe<void>>
