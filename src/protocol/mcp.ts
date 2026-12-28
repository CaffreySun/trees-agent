export type McpTarget =
  { transport: 'stdio'; command: string; args: string[] } | { transport: 'http'; url: string }

export type McpConfig = McpTarget & { name: string }

export type McpServer = McpConfig & {
  id: string
  status: 'disabled' | 'connecting' | 'tested' | 'enabled' | 'failed'
  tools: { name: string; description?: string }[]
  error?: string
}

export type McpView = { servers: McpServer[] }

// Credentials belong to a single live connection. They never enter McpConfig or McpView.
export type McpAction =
  | { kind: 'add'; config: McpConfig; confirmed: true }
  | { kind: 'test' | 'enable'; id: string; token?: string; confirmed: true }
  | { kind: 'disable' | 'remove'; id: string; confirmed: true }

export type McpApproval = {
  server: string
  tool: string
}
