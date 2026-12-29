// Data crossing the authenticated workbench boundary. Never put callbacks,
// credentials, arbitrary conversation contents or a browser draft on these types.
export type PluginTarget = { session?: string; branch?: string }
export type PluginBranch = { project: string; session: string; branch: string }
export type PluginSource = PluginBranch & { writer: string; record: string; source: string }
export type PluginMessageKind = 'user' | 'branch' | 'response' | 'summary'
export type PluginSlot =
  | 'project'
  | 'session'
  | 'sessionRow'
  | 'branchRow'
  | 'message'
  | 'selection'
  | 'turn'
  | 'toolbar'
  | 'status'
  | 'header'
  | 'above'
  | 'panel'
  | 'result'
export type PluginButton = {
  id: string
  label: string
  data?: unknown
  disabled?: boolean
  command?: string
}
export type PluginCard = {
  title?: string
  text?: string
  items?: { text: string; detail?: string; done?: boolean; actions?: PluginButton[] }[]
  progress?: { value: number; total: number }
  actions?: PluginButton[]
  component?: string
  style?: string
  data?: unknown
}
export type PluginView = {
  id: string
  title: string
  slot: PluginSlot
  scope?: 'project' | 'session' | 'branch'
  icon?: string
  messages?: PluginMessageKind[]
  readOnly?: boolean
  action?: string
  command?: string
  card?: PluginCard
}
export type PluginCommand = {
  name: string
  title: string
  description?: string
  usage?: string
  fields?: {
    name: string
    label: string
    required?: boolean
    type?: 'text' | 'number' | 'select'
    options?: string[]
  }[]
}
export type PluginDisplay = PluginView & PluginTarget & { version?: string | null }
export type PluginDescriptor = {
  id: string
  name: string
  instance: string
  version: string
  stateVersion?: string | null
  commands: PluginCommand[]
  views: PluginDisplay[]
}
export type PluginWarning = { pluginId: string; name: string; code?: string }
export type PluginViews = { revision: number; plugins: PluginDescriptor[]; warnings: PluginWarning[] }
export type PluginSnapshot = {
  pluginId: string
  version: string
  name: string
  card: PluginCard
  turn?: PluginCard
}
export type PluginRevision = {
  version: string
  branch: string
  source: string
  record: string | null
  created: number
}
export type PluginRequest =
  | { kind: 'confirm'; title: string; text: string }
  | { kind: 'input'; title: string; text?: string; initial?: string }
  | { kind: 'choose'; title: string; items: { id: string; label: string }[] }
  | { kind: 'insert'; text: string }
  | { kind: 'task'; text: string; session?: string; branch?: string }
  | { kind: 'suggest'; text: string; provider: string; model: string }
  | { kind: 'open'; view: string }
  | { kind: 'source'; origin: PluginSource; text: string }
  | { kind: 'enter'; target: PluginBranch; origin?: PluginSource; item?: string; directory?: string }
  | { kind: 'notify'; text: string }
export type PluginStep =
  | { kind: 'prompt'; token: string; request: PluginRequest }
  | { kind: 'done'; text?: string; card?: PluginCard; view?: string; version?: string | null }
  | { kind: 'versions'; versions: PluginRevision[] }
  | { kind: 'forked'; branch: string }
export type PluginInvocation = PluginTarget & {
  pluginId: string
  instance: string
  requestId: string
  version?: string | null
}
export type PluginAction = PluginInvocation &
  (
    | { kind: 'command'; name: string; args?: Record<string, unknown> }
    | {
        kind: 'action'
        view: string
        action: string
        data?: unknown
        message?: { record: string; source: string; selection?: string }
      }
    | { kind: 'reply'; token: string; value?: unknown; cancelled?: boolean }
    | { kind: 'cancel' }
    | { kind: 'versions' }
    | { kind: 'fork'; from: string; name?: string }
    | { kind: 'locate'; item: string }
  )
export type TaskReceipt = {
  status: 'queued' | 'written' | 'cancelled' | 'failed' | 'unknown'
  session?: string
  branch?: string
  reason?: string
}
