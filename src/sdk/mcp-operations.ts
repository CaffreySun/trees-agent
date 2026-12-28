import { requireThat, TreesError } from '../core/ledger.ts'
import type {
  McpAuthView,
  McpContent,
  McpOAuthRequest,
  McpPreview,
  McpSelection,
} from '../protocol/mcp.ts'
import type { McpBinding, McpCredentialStore } from './mcp-runtime.ts'
import { cancelRequest, checked, contentRequest } from './mcp-validation.ts'

const errors = new Set([
  'mcp_busy',
  'mcp_timeout',
  'mcp_connection_failed',
  'mcp_disconnected',
  'mcp_cancelled',
  'mcp_invalid_response',
  'mcp_auth_failed',
  'mcp_call_failed',
  'mcp_limit',
  'mcp_secret_required',
  'mcp_locked',
  'mcp_storage_unavailable',
  'mcp_oauth_failed',
  'mcp_unsupported_content',
  'mcp_invalid_arguments',
  'mcp_content_too_large',
  'stale_mcp',
  'invalid_mcp_config',
  'settings_changed',
  'closed',
])
export function safeCode(error: unknown, signal: AbortSignal, fallback: string) {
  if (signal.aborted) return signal.reason?.name === 'TimeoutError' ? 'mcp_timeout' : 'mcp_cancelled'
  return error instanceof TreesError && errors.has(error.code) ? error.code : fallback
}

// A callback listener belongs to the original project and exact server id.
// The URL is returned only to the initiating window. Other windows see status.
export function mcpAuthorization(
  store: McpCredentialStore,
  changed: (id: string) => void,
  verify: (id: string) => void,
) {
  type Flow = { flowId: string; controller: AbortController }
  const pending = new Map<string, Flow>()
  const failures = new Map<string, NonNullable<McpAuthView['oauth']>>()
  function cancel(id: string, flowId?: string) {
    const flow = pending.get(id)
    if (flowId !== undefined) requireThat(flow?.flowId === flowId, 'stale_mcp')
    failures.delete(id)
    if (!flow) return
    pending.delete(id)
    flow.controller.abort()
    changed(id)
  }
  async function start(target: McpBinding, input: McpOAuthRequest) {
    const { id, flowId } = input
    requireThat(target.config.transport === 'http', 'invalid_mcp_config')
    requireThat(!pending.has(id), 'mcp_busy')
    const flow = { flowId, controller: new AbortController() }
    const signal = AbortSignal.any([flow.controller.signal, AbortSignal.timeout(300_000)])
    pending.set(id, flow)
    failures.delete(id)
    changed(id)
    function finish(code?: string) {
      if (pending.get(id) !== flow) return
      pending.delete(id)
      if (code) {
        store.release(target)
        failures.set(id, { status: 'failed', flowId, error: code })
      }
      changed(id)
    }
    function valid() {
      signal.throwIfAborted()
      verify(id)
      requireThat(pending.get(id) === flow, 'stale_mcp')
    }
    try {
      const login = await store.authorize(target, input, signal)
      // Observe the completion even if cancellation won during discovery.
      void login.completion
        .then(() => {
          valid()
          finish()
        })
        .catch((error) => finish(safeCode(error, signal, 'mcp_oauth_failed')))
      valid()
      requireThat(login.flowId === flowId, 'mcp_oauth_failed')
      return { flowId, authorizationUrl: login.authorizationUrl }
    } catch (error) {
      const code = safeCode(error, signal, 'mcp_oauth_failed')
      finish(code)
      flow.controller.abort()
      throw new TreesError(code)
    }
  }
  return {
    start,
    cancel,
    busy: (id: string) => pending.has(id),
    async unlock(target: McpBinding, passphrase: string, signal: AbortSignal) {
      const { id } = target
      // Reopening an already unlocked vault would replace the live flow's status.
      requireThat(store.view(target).remembered?.locked !== false, 'stale_mcp')
      const failure = failures.get(id)
      await store.unlock(target, passphrase, signal)
      signal.throwIfAborted()
      verify(id)
      // A vault can contain only headers. Clear the matching failed attempt
      // only when the original grant was actually restored for this binding.
      if (failure && failures.get(id) === failure && !pending.has(id)) {
        const { remembered, oauth } = store.view(target)
        if (remembered?.locked === false && oauth?.status === 'authorized' && oauth.remembered)
          failures.delete(id)
      }
      changed(id)
    },
    view(target: McpBinding): McpAuthView {
      const view = store.view(target)
      const flow = pending.get(target.id)
      const oauth = flow ? { status: 'pending' as const, flowId: flow.flowId } : failures.get(target.id)
      return oauth ? { ...view, oauth } : view
    },
    close() {
      for (const id of pending.keys()) cancel(id)
    },
  }
}

type Reader = {
  signal: AbortSignal
  name: string
  read: (selection: McpSelection, signal: AbortSignal) => Promise<McpContent>
  failed: (code: string) => void
}
export function mcpContent(
  current: (id: string, revision: string) => Reader,
  checkBranch: (session: string, branch: string) => void,
) {
  const requests = new Map<string, { id: string; controller: AbortController }>()
  return {
    async content(input: unknown): Promise<McpPreview> {
      const { id, revision, sessionId, branch, requestId, selection } = checked(contentRequest, input)
      const source = current(id, revision)
      checkBranch(sessionId, branch)
      requireThat(!requests.has(requestId), 'stale_mcp')
      requireThat(requests.size < 32, 'mcp_busy')
      const controller = new AbortController()
      requests.set(requestId, { id, controller })
      const signal = AbortSignal.any([controller.signal, source.signal, AbortSignal.timeout(60_000)])
      try {
        signal.throwIfAborted()
        const { name, uri, text } = await source.read(selection, signal)
        signal.throwIfAborted()
        current(id, revision)
        checkBranch(sessionId, branch)
        return {
          id,
          revision,
          sessionId,
          branch,
          requestId,
          server: source.name,
          kind: selection.kind,
          name,
          uri,
          text,
        }
      } catch (error) {
        const code = safeCode(error, signal, 'mcp_call_failed')
        if (['mcp_disconnected', 'mcp_connection_failed', 'mcp_auth_failed'].includes(code))
          source.failed(code)
        throw new TreesError(code)
      } finally {
        requests.delete(requestId)
      }
    },
    cancel(input: unknown) {
      const { id, requestId } = checked(cancelRequest, input)
      const pending = requests.get(requestId)
      if (pending?.id === id) pending.controller.abort()
      return { ok: true as const }
    },
  }
}
