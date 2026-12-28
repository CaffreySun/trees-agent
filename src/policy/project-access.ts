import { id, requireThat } from '../core/ledger.ts'
import type { McpApproval } from '../protocol/mcp.ts'

export type Access = 'read' | 'locked' | 'write' | 'shell' | 'trusted'
export function permission(source: 'terminal' | 'web', current?: Access, next?: Access): Access {
  if (next === undefined) return current ?? 'read'
  if (source === 'web') {
    if (next === 'trusted' && current === undefined) return next
    requireThat(next === 'read' || next === 'write', 'terminal_required')
    if (current === 'locked') {
      requireThat(next === 'read', 'terminal_required')
      return 'locked'
    }
  }
  return next
}
export type CommandRequest = { sessionId?: string; branch: string; command: string; mcp?: McpApproval }
export type PendingCommand = CommandRequest & { id: string; expires: number }
export type ApproveCommand = (input: CommandRequest, signal?: AbortSignal) => Promise<boolean>

// Keep decisions in memory and bind each one to exactly one waiting tool call.
export function approvalQueue(changed: () => void, lifetime = 5 * 60_000) {
  const pending = new Map<string, { value: PendingCommand; finish: (allow: boolean) => void }>()
  let closed = false
  const ask: ApproveCommand = async (input, signal) => {
    const { branch, command } = input
    if (
      closed ||
      signal?.aborted ||
      pending.size >= 16 ||
      !command.trim() ||
      command.length > 8192 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(command.replace(/[\n\t]/g, ''))
    )
      return false
    const value = {
      id: id(),
      sessionId: input.sessionId,
      branch,
      command,
      ...(input.mcp && { mcp: input.mcp }),
      expires: Date.now() + lifetime,
    }
    return new Promise<boolean>((resolve) => {
      const cancel = () => finish(false)
      const timer = setTimeout(cancel, lifetime)
      function finish(allow: boolean) {
        if (!pending.delete(value.id)) return
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        resolve(allow && !closed && !signal?.aborted && Date.now() < value.expires)
        changed()
      }
      pending.set(value.id, { value, finish })
      signal?.addEventListener('abort', cancel, { once: true })
      changed()
    })
  }
  return {
    ask,
    list: () => [...pending.values()].map(({ value }) => ({ ...value })),
    decide(key: string, allow: boolean) {
      const item = pending.get(key)
      requireThat(item && Date.now() < item.value.expires, 'stale_approval')
      item.finish(allow === true)
    },
    close() {
      closed = true
      for (const item of pending.values()) item.finish(false)
    },
  }
}
