import type {
  McpAuthView,
  McpConfig,
  McpCredentials,
  McpOAuthRequest,
  McpRoutes,
} from '../protocol/mcp.ts'

// In-process only. Resolve references after confirmation, never during import.
// Check replies before caching them and recheck the grant after awaiting a token.
export type McpRuntime = {
  env?: Record<string, string>
  headers?: Record<string, string>
  token?: string
  getToken?: (signal: AbortSignal) => Promise<string>
  checkEcho?: (message: unknown) => void
}
export type McpConnectOptions = {
  signal: AbortSignal
  onDisconnect: () => void
  token?: string
}
export type McpStdioOptions = Pick<McpRuntime, 'env' | 'checkEcho'> & {
  cwd?: string
  /** Host-owned download cache only. Never use it as the install or execution directory. */
  npmCache?: string
  verify?: () => void
}
export type McpHttpOptions = Omit<McpRuntime, 'env'> & {
  verify?: () => void
}

export type McpBinding = { id: string; config: McpConfig }
export type McpAuthorization = McpRoutes['/mcp/oauth']['reply'] & { completion: Promise<void> }

// One store per project. Release drops in-memory authorization. Forget also
// erases the encrypted entry. Neither action may affect another binding.
export interface McpCredentialStore {
  view(target: McpBinding): McpAuthView
  resolve(target: McpBinding, input: McpCredentials, signal: AbortSignal): Promise<McpRuntime>
  authorize(target: McpBinding, input: McpOAuthRequest, signal: AbortSignal): Promise<McpAuthorization>
  unlock(target: McpBinding, passphrase: string, signal: AbortSignal): Promise<void>
  logout(target: McpBinding): Promise<void>
  forget(target: McpBinding): Promise<void>
  release(target: McpBinding): void
  close(): Promise<void>
}
