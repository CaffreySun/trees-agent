import type { GlobalMcpChange, McpView } from '../../src/protocol/mcp.ts'
import type { globalRequest } from '../../src/web/client.ts'
import type { GlobalSettings } from '../../src/web/types.ts'

// Compiled by npm run typecheck. No browser or HTTP client runs here.
export function globalMcpRequests(
  send: typeof globalRequest,
  global: GlobalSettings,
  change: GlobalMcpChange,
) {
  send(global, '/mcp')
  send<McpView>(global, '/mcp', change)
  send(global, '/mcp/preview', { scope: 'global', text: '{}' })
  send(global, '/mcp/export', { format: 'claude', ids: ['one'] })

  // @ts-expect-error Enabling a service requires a project, even with an explicit reply type.
  send<McpView>(global, '/mcp', { kind: 'enable', id: 'one', confirmed: true })
  // @ts-expect-error Global previews cannot inspect project definitions.
  send(global, '/mcp/preview', { scope: 'project', text: '{}' })
}
