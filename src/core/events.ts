import { type Ledger, requireThat, TreesError } from './ledger.ts'
import type { Call, CoreEvent, Execution, Options, ToolIdentity } from './types.ts'

function identity(sessionId: string, e: Execution, c: Call): ToolIdentity {
  return {
    sessionId,
    branch: e.owner,
    executionId: e.id,
    callId: c.id,
    name: c.name,
    source: c.pluginId
      ? 'plugin'
      : ['mcp_call_tool', 'mcp_list_tools'].includes(c.name)
        ? 'mcp'
        : 'builtin',
    ...(c.pluginId && { pluginId: c.pluginId }),
  }
}

export async function checkTool(
  db: Ledger,
  options: Options,
  executionId: string,
  callId: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  if (!options.beforeTool) return
  const e = db.state.get('executions', executionId)
  const record = e.record
  const call = record && db.state.get('records', record).calls?.find((c) => c.id === callId)
  requireThat(!e.finished && record && call && call.state === 'running', 'inactive_execution')
  let reason: string | undefined
  try {
    reason =
      (await options.beforeTool(
        { ...identity(db.sessionId, e, call), args: structuredClone(args) },
        signal,
      )) ?? undefined
  } catch {
    throw new TreesError('tool_check_failed')
  }
  signal.throwIfAborted()
  requireThat(!db.state.get('executions', executionId).finished, 'inactive_execution')
  if (reason !== undefined) throw new TreesError('tool_rejected', reason)
  // Commit dispatch intent before crossing into a tool. If stopped while
  // awaiting permission we know it never ran. After this point we may not.
  if (call.checking)
    await db.write((d) => {
      signal.throwIfAborted()
      const current = d.edit('records', record).calls?.find((c) => c.id === callId)
      requireThat(current?.checking && current.state === 'running', 'inactive_execution')
      delete current.checking
    })
  signal.throwIfAborted()
}

// Observe only published commits. One record can be updated many times and be
// visible from many branches, but only a transition to a final state is an event.
export function watchEvents(db: Ledger, notify: NonNullable<Options['onEvent']>) {
  let previous = db.state
  function emit(event: CoreEvent) {
    Promise.resolve()
      .then(() => notify(event))
      .catch(() => {})
  }
  db.subscribe(({ sessionId, events }) => {
    const prior = previous
    const current = db.state
    previous = current
    for (const { table, key } of events) {
      if (table === 'branches' && !prior.find('branches', key)) {
        const branch = current.get('branches', key)
        emit({
          type: 'branchCreated',
          sessionId,
          branch: key,
          ...(branch.origin && { origin: { ...branch.origin } }),
          ...(branch.originVersion && { version: branch.originVersion }),
          ...(branch.active && { executionId: branch.active }),
        })
      }
      if (table !== 'records') continue
      const record = current.get('records', key)
      if (!record.executionId || !record.calls?.length) continue
      const e = current.get('executions', record.executionId)
      const old = prior.find('records', key)?.calls
      for (const [index, call] of record.calls.entries()) {
        const state = call.state
        if (state === 'pending' || state === 'running' || old?.[index]?.state === state) continue
        emit({ type: 'toolResult', ...identity(sessionId, e, call), state })
      }
    }
  })
}
