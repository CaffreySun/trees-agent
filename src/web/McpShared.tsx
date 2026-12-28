import { ChevronLeft, ChevronRight } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { hasMessage } from '../i18n/index.ts'
import type { McpConfig, McpRoutes, McpScope, McpServer, McpView } from '../protocol/mcp.ts'
import { Fault, request } from './client.ts'
import { useT } from './i18n.tsx'
import { t } from './locale.ts'
import { McpName } from './McpName.tsx'
import type { Space } from './types.ts'
import { Icon } from './ui.tsx'

export function focusStep(element: HTMLElement | null) {
  element?.focus()
}

// Do not pass unknown server messages to the generic error renderer, which includes the code.
export function mcpFault(error: unknown) {
  return error instanceof Fault && hasMessage('error.' + error.message)
    ? error
    : new Fault('mcp_connection_failed')
}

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

export function mcpProblem(code?: string) {
  const key = 'error.' + code
  return hasMessage(key) ? t(key) : t('error.mcp_connection_failed')
}

export function transport(config: McpConfig) {
  return t(config.transport === 'stdio' ? 'mcp.local' : config.legacySse ? 'mcp.sse' : 'mcp.http')
}

export function ScopePicker({ value, change }: { value: McpScope; change: (scope: McpScope) => void }) {
  const tr = useT()
  return (
    <fieldset className="mcp-scope">
      <legend>{tr('mcp.saveTo')}</legend>
      <div className="switches">
        {(['project', 'global'] as const).map((scope) => (
          <button key={scope} type="button" aria-pressed={value === scope} onClick={() => change(scope)}>
            {tr(`mcp.${scope}`)}
          </button>
        ))}
      </div>
      {value === 'global' && <small>{tr('mcp.globalHint')}</small>}
    </fieldset>
  )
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
