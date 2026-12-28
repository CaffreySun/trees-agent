// Included by npm run typecheck. Excess-property checks on fresh object
// literals alone would not catch passing a global request through a variable.
import type {
  GlobalMcpChange,
  GlobalMcpRoutes,
  McpRoutes,
  ProjectMcpChange,
} from '../../src/protocol/mcp.ts'

type Reject<T extends never> = T
type ProjectBody = McpRoutes['/mcp']['body']
type ProjectPreview = McpRoutes['/mcp/preview']['body']
type GlobalPreview = GlobalMcpRoutes['/mcp/preview']['body']

// Extract distributes over add, edit, import and remove. A single accepted
// variant is a regression, even if the whole union still fails assignment.
export type McpScopeChecks = [
  Reject<Extract<GlobalMcpChange, ProjectMcpChange>>,
  Reject<Extract<GlobalMcpChange, ProjectBody>>,
  Reject<Extract<GlobalPreview, ProjectPreview>>,
  Reject<Exclude<ProjectMcpChange, ProjectBody>>,
  Reject<Exclude<{ scope: 'project'; text: string }, ProjectPreview>>,
]
