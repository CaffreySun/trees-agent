import type { Call } from './types.ts'

// Project historical calls onto today's tool names without rewriting the
// stored record, its arguments or its results. Never register aliases.
const legacy = new Map([
  ['list_branches', 'list_trees_branches'],
  ['fork_tree', 'fork_trees_branch'],
  ['send_branch', 'send_to_trees_branch'],
])

export function currentToolCall(call: Call): Call {
  const name = legacy.get(call.name)
  return name ? { ...call, name } : call
}
