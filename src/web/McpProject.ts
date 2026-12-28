import type { McpRoutes, McpView } from '../protocol/mcp.ts'
import { request } from './client.ts'
import { mcpFault } from './McpShared.tsx'
import type { Space } from './types.ts'

export function mcpPost<P extends keyof McpRoutes>(
  space: Space,
  path: P,
  body: McpRoutes[P]['body'],
  signal?: AbortSignal,
) {
  return request<McpRoutes[P]['reply']>(space, path, body, signal).catch((error) => {
    throw mcpFault(error)
  })
}

export function mcpView(space: Space, signal?: AbortSignal) {
  return request<McpView>(space, '/mcp', undefined, signal).catch((error) => {
    throw mcpFault(error)
  })
}
