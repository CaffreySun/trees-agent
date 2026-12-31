export type McpScope = 'project' | 'global'
export type McpReference = { kind: 'env'; name: string } | { kind: 'secret' }
export type McpFields = Record<string, McpReference | { kind: 'literal'; value: string }>

// Saved definitions contain references only for sensitive fields. A secret slot
// is identified by its field name within the project's binding to this target.
export type McpTarget =
  | { transport: 'stdio'; command: string; args: string[]; cwd?: string; env?: McpFields }
  | { transport: 'http'; url: string; legacySse?: true; headers?: McpFields; bearer?: McpReference }

export type McpConfig = McpTarget & { name: string }

export type McpPermission = 'ask' | 'allow' | 'deny' | 'ask-write'
export type McpPolicy = {
  default: McpPermission
  tools: Record<string, McpPermission>
  // Only the user can classify tools as read-only for ask-write.
  readOnly: string[]
}

export type McpToolSummary = { name: string; description?: string; readOnlyHint?: boolean }
export type McpArgument = { name: string; description?: string; required?: boolean }
export type McpResource = { name: string; uri: string; description?: string; mimeType?: string }
export type McpResourceTemplate = Omit<McpResource, 'uri'> & {
  uriTemplate: string
  arguments: McpArgument[]
}
export type McpPrompt = { name: string; description?: string; arguments: McpArgument[] }
export type McpCatalog = {
  resources: McpResource[]
  templates: McpResourceTemplate[]
  prompts: McpPrompt[]
}

export type McpAuthView = {
  remembered?: { locked: boolean }
  oauth?:
    | { status: 'pending'; flowId: string }
    | { status: 'authorized'; remembered: boolean; flowId?: string }
    | { status: 'failed'; error: string; flowId: string }
}

// Missing scope denotes a project entry from the original protocol. An edit
// creates a new id. A revision also changes on refresh, policy or link changes.
export type McpServer = McpConfig & {
  id: string
  /** A quarantined saved entry. Only edit or remove by id. Target fields are empty. */
  invalidDefinition?: true
  scope?: McpScope
  shadowedBy?: string
  overrides?: string
  revision?: string
  auth?: McpAuthView
  policy?: McpPolicy
  status: 'disabled' | 'connecting' | 'tested' | 'enabled' | 'failed'
  tools: McpToolSummary[]
  catalog?: McpCatalog
  error?: string
  errorDetail?: string
}

export type McpView = { servers: McpServer[] }

export type McpFormat = 'claude' | 'vscode' | 'codex'
export type McpImportIssue = {
  code: 'invalid' | 'unsupported' | 'secret' | 'variable' | 'duplicate'
  field?: string
}
export type McpImportItem = {
  name?: string
  config?: McpConfig
  issues: McpImportIssue[]
  conflictId?: string
  otherScopeId?: string
}
export type McpImportPreview = { format: McpFormat; items: McpImportItem[] }
export type McpDefinition = { config: McpConfig; otherScopeId?: string }

// Write-only. The token is a raw Bearer token, secrets are keyed by env/header name.
export type McpRemember = { remember?: false } | { remember: true; passphrase: string }
export type McpCredentials = McpRemember & { token?: string; secrets?: Record<string, string> }
export type McpAction =
  | ({ kind: 'add'; scope?: McpScope; confirmed: true } & McpDefinition)
  | ({ kind: 'test' | 'enable'; id: string; revision?: string; confirmed: true } & McpCredentials)
  | { kind: 'disable' | 'remove'; id: string; revision?: string; confirmed: true }

// Shared definitions have their own revision. They never take credentials,
// project override ids, connection actions or tool permissions.
export type GlobalMcpChange = { scope: 'global'; confirmed: true } & (
  | { kind: 'add'; config: McpConfig }
  | { kind: 'import'; items: { config: McpConfig; replaceId?: string }[] }
  | { kind: 'edit'; id: string; revision: string; config: McpConfig }
  | { kind: 'remove'; id: string; revision: string }
)

// The SDK and older /v1/mcp clients may still manage shared definitions
// through an authorized project. The workbench uses /v1/global/mcp instead.
export type LegacyMcpChange =
  | McpAction
  | ({ kind: 'edit'; id: string; confirmed: true } & McpDefinition)
  | {
      kind: 'import'
      scope: McpScope
      items: (McpDefinition & { replaceId?: string })[]
      confirmed: true
    }
  | { kind: 'policy'; id: string; revision: string; policy: McpPolicy; confirmed: true }
  | { kind: 'unlock'; id: string; revision: string; passphrase: string; confirmed: true }
  | { kind: 'refresh' | 'forget' | 'logout'; id: string; revision: string; confirmed: true }
  | { kind: 'cancelOAuth'; id: string; flowId: string; confirmed: true }

// For id-based actions, forbid a scope even on an already typed variable.
type ProjectRequest<T> = T extends { kind: 'add' | 'import' }
  ? T & { scope?: 'project' }
  : T & { scope?: never }

export type ProjectMcpChange = ProjectRequest<LegacyMcpChange>
export type McpChange = ProjectMcpChange | GlobalMcpChange

export type McpOAuthRequest = McpRemember & {
  id: string
  revision: string
  flowId: string
  confirmed: true
  clientId?: string
  /** Exact authorization server issuer, including its path. Required with a client secret. */
  issuer?: string
  clientSecret?: string
  scopes?: string[]
}

export type McpSelection =
  | { kind: 'resource'; uri: string }
  | { kind: 'template'; uriTemplate: string; arguments: Record<string, string> }
  | { kind: 'prompt'; name: string; arguments: Record<string, string> }
export type McpContent = { name: string; uri?: string; text: string }
export type McpDestination = {
  id: string
  revision: string
  sessionId: string
  branch: string
  requestId: string
}
export type McpContentRequest = McpDestination & { selection: McpSelection; confirmed: true }
export type McpPreview = McpDestination & McpContent & { server: string; kind: McpSelection['kind'] }

// Paths are relative to /v1/global for a global grant. GET /mcp returns
// McpView with disabled definitions and no project state.
export type GlobalMcpRoutes = {
  '/mcp': { body: GlobalMcpChange; reply: McpView }
  '/mcp/preview': { body: { scope: 'global'; text: string }; reply: McpImportPreview }
  '/mcp/export': { body: { format: McpFormat; ids: string[] }; reply: { text: string } }
}

// Paths relative to /v1 use the workspace grant.
type WorkspaceMcpRoutes<Change, Scope extends McpScope> = {
  '/mcp': { body: Change; reply: McpView }
  '/mcp/preview': { body: { scope: Scope; text: string }; reply: McpImportPreview }
  '/mcp/export': { body: { format: McpFormat; ids: string[] }; reply: { text: string } }
  '/mcp/oauth': { body: McpOAuthRequest; reply: { flowId: string; authorizationUrl: string } }
  '/mcp/content': { body: McpContentRequest; reply: McpPreview }
  '/mcp/cancel': { body: { id: string; requestId: string }; reply: { ok: true } }
}

export type McpRoutes = WorkspaceMcpRoutes<ProjectMcpChange, 'project'>
export type LegacyMcpRoutes = WorkspaceMcpRoutes<LegacyMcpChange, McpScope>

export type McpApproval = {
  server: string
  tool: string
}
