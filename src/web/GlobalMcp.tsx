import { Pencil } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import type { GlobalMcpChange, McpImportPreview, McpServer, McpView } from '../protocol/mcp.ts'
import { describe, globalRequest } from './client.ts'
import { useT } from './i18n.tsx'
import { ServerEditor } from './McpEditor.tsx'
import { mcpLabel } from './McpName.tsx'
import { type DefinitionForm, mcpFault, ServerDialog, Target } from './McpShared.tsx'
import { DefinitionToolbar } from './McpTransfer.tsx'
import { Modal, useDialogs, useSettings } from './ui.tsx'

const shared = { scope: 'global', confirmed: true } as const

function GlobalForm({ render }: { render: DefinitionForm }) {
  const { online } = useSettings()
  return render({ scope: 'global', online })
}

function Definition({
  server,
  servers,
  save,
}: {
  server: McpServer
  servers: McpServer[]
  save: (action: GlobalMcpChange) => Promise<void>
}) {
  const tr = useT()
  const { online } = useSettings()
  const dialogs = useDialogs()
  const section = useRef<HTMLElement>(null)
  const open = (dialog: ReactNode) =>
    dialogs.open(<ServerDialog origin={section.current}>{dialog}</ServerDialog>)
  const { id, revision } = server
  return (
    <section
      className="setting mcp-server"
      aria-label={mcpLabel(server.name)}
      ref={section}
      tabIndex={-1}
    >
      <Target server={server} />
      <div className="row wrap">
        <span className="grow" />
        <button
          type="button"
          className="secondary"
          disabled={!online || !revision}
          onClick={() =>
            revision &&
            open(
              <GlobalForm
                render={(target) => (
                  <ServerEditor
                    target={target}
                    server={server}
                    servers={servers}
                    save={({ config }) => save({ ...shared, kind: 'edit', id, revision, config })}
                  />
                )}
              />,
            )
          }
        >
          <Pencil />
          {tr(server.invalidDefinition ? 'mcp.reenter' : 'mcp.edit')}
        </button>
        <button
          type="button"
          className="negative"
          disabled={!online || !revision}
          onClick={() =>
            revision &&
            open(
              <GlobalForm
                render={(target) => (
                  <Modal
                    title={tr('mcp.remove')}
                    submit={tr('mcp.confirmRemove')}
                    danger
                    disabled={!target.online}
                    onSubmit={() => save({ ...shared, kind: 'remove', id, revision })}
                  >
                    <strong>{tr('mcp.definitions')}</strong>
                    <Target server={server} />
                    <p className="negative">{tr('mcp.removeGlobal')}</p>
                  </Modal>
                )}
              />,
            )
          }
        >
          {tr('mcp.remove')}
        </button>
      </div>
    </section>
  )
}

export function GlobalMcpSettings() {
  const tr = useT()
  const { space, online } = useSettings()
  const { open } = useDialogs()
  const [view, setView] = useState<McpView>()
  const [error, fail] = useState('')
  const [search, setSearch] = useState('')
  const reading = useRef<AbortController | null>(null)
  const servers = view?.servers.filter((s) => s.scope === 'global') ?? []
  const query = search.trim().toLowerCase()
  const visible = servers.filter((s) => s.name.toLowerCase().includes(query))

  const reload = useCallback(() => {
    reading.current?.abort()
    const abort = new AbortController()
    reading.current = abort
    globalRequest<McpView>(space, '/mcp', undefined, abort.signal).then(
      (result) => {
        if (abort.signal.aborted) return
        setView(result)
        fail('')
      },
      (error) => {
        if (!abort.signal.aborted) fail(describe(mcpFault(error)))
      },
    )
  }, [space])
  useEffect(() => {
    if (online) reload()
    return () => reading.current?.abort()
  }, [online, reload])

  async function save(action: GlobalMcpChange) {
    try {
      const result = await globalRequest<McpView>(space, '/mcp', action)
      reading.current?.abort()
      setView(result)
      fail('')
    } catch (error) {
      throw mcpFault(error)
    }
  }

  return (
    <>
      <div>
        <h3>{tr('mcp.definitions')}</h3>
        <p className="muted">{tr('mcp.globalHint')}</p>
      </div>
      <DefinitionToolbar
        servers={servers}
        ready={online && !!view}
        open={(render) => open(<GlobalForm render={render} />)}
        add={({ config }) => save({ ...shared, kind: 'add', config })}
        preview={(text, signal) =>
          globalRequest<McpImportPreview>(
            space,
            '/mcp/preview',
            { scope: 'global', text },
            signal,
          ).catch((error) => {
            throw mcpFault(error)
          })
        }
        apply={(items) => save({ ...shared, kind: 'import', items })}
        exportText={(body) =>
          globalRequest<{ text: string }>(space, '/mcp/export', body).catch((error) => {
            throw mcpFault(error)
          })
        }
        refresh={online ? reload : undefined}
      />
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
      {!view && !error && online && <p role="status">{tr('common.loading')}</p>}
      {view && !servers.length && <p className="muted">{tr('mcp.emptyGlobal')}</p>}
      {!!servers.length && (
        <input
          className="mcp-search"
          type="search"
          autoComplete="off"
          aria-label={tr('mcp.searchDefinitions')}
          placeholder={tr('mcp.searchDefinitions')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {!!servers.length && !visible.length && <p role="status">{tr('mcp.noResults')}</p>}
      {visible.map((server) => (
        <Definition key={server.id} server={server} servers={servers} save={save} />
      ))}
    </>
  )
}
