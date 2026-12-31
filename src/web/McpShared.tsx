import { ChevronLeft, ChevronRight } from 'lucide-react'
import { type ComponentProps, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { hasMessage } from '../i18n/index.ts'
import type { McpConfig, McpServer, McpView } from '../protocol/mcp.ts'
import { describe, Fault } from './client.ts'
import { useT } from './i18n.tsx'
import { t } from './locale.ts'
import { McpName } from './McpName.tsx'
import { Icon, Modal } from './ui.tsx'

export function focusStep(element: HTMLElement | null) {
  element?.focus()
}

// Do not pass unknown server messages to the generic error renderer, which includes the code.
export function mcpFault(error: unknown) {
  return error instanceof Fault && hasMessage('error.' + error.message)
    ? error
    : new Fault('mcp_connection_failed')
}

// The project messages for these codes suggest enabling a server or reducing
// its tool list. Global settings only have definitions.
export function describeGlobalMcp(error: unknown) {
  const fault = mcpFault(error)
  switch (fault.message) {
    case 'read_only':
      return t('mcp.globalRestricted')
    case 'mcp_limit':
      return t('mcp.globalLimit')
    case 'mcp_unavailable':
    case 'stale_grant':
      return t('error.stale_mcp')
    case 'mcp_connection_failed':
      return t('mcp.globalFailure')
    default:
      return describe(fault)
  }
}

// A successful POST confirms the action, but its list can predate a refresh
// from another window. If a GET overlapped the write, reconcile with a new
// read. Neither request's arrival order tells us which snapshot is newer.
export function useMcpList(
  enabled: boolean,
  read: (signal: AbortSignal) => Promise<McpView>,
  describeFailure = describe,
) {
  const [view, show] = useState<McpView>()
  const [error, fail] = useState('')
  const latest = useRef<{ controller: AbortController; reload: () => void } | null>(null)
  useLayoutEffect(() => {
    if (!enabled) return
    function reload() {
      latest.current?.controller.abort()
      const controller = new AbortController()
      latest.current = { controller, reload }
      read(controller.signal).then(
        (result) => {
          if (controller.signal.aborted) return
          show(result)
          fail('')
        },
        (error) => {
          if (!controller.signal.aborted) fail(describeFailure(mcpFault(error)))
        },
      )
    }
    reload()
    return () => {
      latest.current?.controller.abort()
      latest.current = null
    }
  }, [enabled, read, describeFailure])

  function beginWrite() {
    const before = latest.current
    return (result: McpView) => {
      const current = latest.current
      if (!current) return
      if (current !== before) return current.reload()
      current.controller.abort()
      show(result)
      fail('')
    }
  }
  return { view, error, beginWrite, reload: () => latest.current?.reload() }
}

export function mcpProblem(code?: string) {
  const key = 'error.' + code
  return hasMessage(key) ? t(key) : t('error.mcp_connection_failed')
}

export function transport(config: McpConfig) {
  return t(config.transport === 'stdio' ? 'mcp.local' : config.legacySse ? 'mcp.sse' : 'mcp.http')
}

// Editors receive the fixed destination and its current availability, never a request client.
export type DefinitionTarget = { online: boolean } & (
  | { scope: 'global' }
  | { scope: 'project'; directory: string; readOnly: boolean; allowShell: boolean }
)
export type DefinitionForm = (target: DefinitionTarget) => ReactNode

export function DefinitionModal({
  target,
  onSubmit,
  children,
  ...props
}: ComponentProps<typeof Modal> & { target: DefinitionTarget }) {
  const tr = useT()
  const [error, fail] = useState('')
  useEffect(() => {
    if (!onSubmit) fail('')
  }, [onSubmit])
  async function submit() {
    fail('')
    try {
      return await onSubmit?.()
    } catch (error) {
      fail(describeGlobalMcp(error))
      return false
    }
  }
  return (
    <Modal {...props} onSubmit={target.scope === 'global' && onSubmit ? submit : onSubmit}>
      {target.scope === 'global' ? (
        <strong>{tr('mcp.definitions')}</strong>
      ) : (
        <div>
          <strong>{tr('mcp.project')}</strong>
          <p className="path">{target.directory}</p>
        </div>
      )}
      {children}
      {onSubmit && error && (
        <p role="alert" className="negative" tabIndex={-1} ref={focusStep}>
          {error}
        </p>
      )}
    </Modal>
  )
}

// When an action removes its own trigger, the browser cannot restore focus
// after the nested dialog closes. Leave any focus the user moved alone.
export function ServerDialog({ origin, children }: { origin: HTMLElement | null; children: ReactNode }) {
  useEffect(() => {
    const settings = origin?.closest('dialog')
    return () => {
      if (document.activeElement !== document.body) return
      if (origin?.isConnected) origin.focus()
      else settings?.querySelector<HTMLElement>('.mcp-search, .mcp-add')?.focus()
    }
  }, [origin])
  return children
}

export function Target({ server }: { server: McpConfig }) {
  const tr = useT()
  if ('invalidDefinition' in server && server.invalidDefinition) {
    return (
      <div className="mcp-stack">
        <div className="row wrap">
          <strong className="grow">
            <McpName name={server.name} />
          </strong>
          <small className="mcp-warning">{tr('mcp.invalidDefinition')}</small>
        </div>
        <p>{tr('mcp.isolated')}</p>
      </div>
    )
  }
  const local = server.transport === 'stdio'
  const fields = Object.entries(local ? (server.env ?? {}) : (server.headers ?? {}))
  return (
    <div className="mcp-target">
      <div className="row wrap">
        <strong className="grow">
          <McpName name={server.name} />
        </strong>
        <small>{transport(server)}</small>
      </div>
      <p className="path" dir="ltr">
        {local ? server.command : server.url}
      </p>
      {local && (
        <>
          <p>{tr('mcp.startArgs')}</p>
          <pre className="raw" dir="ltr">
            {JSON.stringify(server.args, null, 2)}
          </pre>
          {server.cwd && (
            <p>
              {tr('mcp.cwd')} · <bdi>{server.cwd}</bdi>
            </p>
          )}
        </>
      )}
      {fields.length > 0 && <p>{tr(local ? 'mcp.env' : 'mcp.headers')}</p>}
      {fields.map(([name, field]) => (
        <div key={name} className="raw" dir="ltr">
          <bdi>{name}</bdi> ·{' '}
          <bdi>
            {field.kind === 'literal'
              ? field.value
              : field.kind === 'env'
                ? tr('mcp.reference', { name: field.name })
                : tr('mcp.secret')}
          </bdi>
        </div>
      ))}
      {!local && server.bearer && (
        <p>
          {tr('mcp.bearer')} ·{' '}
          {server.bearer.kind === 'env'
            ? tr('mcp.reference', { name: server.bearer.name })
            : server.bearer.kind === 'literal'
              ? server.bearer.value
              : tr('mcp.secret')}
        </p>
      )}
    </div>
  )
}

export function sourceOf(server: McpServer) {
  return t(server.scope === 'global' ? 'mcp.global' : 'mcp.project')
}

export function Pages<T>({ items, children }: { items: T[]; children: (item: T) => ReactNode }) {
  const tr = useT()
  const [page, setPage] = useState(0)
  const count = Math.ceil(items.length / 10)
  const index = Math.max(0, Math.min(page, count - 1))
  return (
    <>
      {count > 1 && (
        <div className="row">
          <Icon label={tr('mcp.prev')} disabled={!index} onClick={() => setPage(index - 1)}>
            <ChevronLeft />
          </Icon>
          <small role="status">{tr('mcp.page', { page: index + 1, count })}</small>
          <Icon label={tr('mcp.next')} disabled={index + 1 >= count} onClick={() => setPage(index + 1)}>
            <ChevronRight />
          </Icon>
        </div>
      )}
      {items.slice(index * 10, index * 10 + 10).map(children)}
    </>
  )
}
