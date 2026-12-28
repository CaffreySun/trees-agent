import { Download, Globe, LoaderCircle, Pencil, Plus, RefreshCw, Terminal, Upload } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { McpChange, McpServer, McpView } from '../protocol/mcp.ts'
import { describe } from './client.ts'
import { useT } from './i18n.tsx'
import { ConfirmServer, changeTarget, OAuth } from './McpAuth.tsx'
import { ServerEditor } from './McpEditor.tsx'
import { McpName, mcpLabel } from './McpName.tsx'
import { mcpPost, mcpProblem, mcpView, sourceOf, Target, transport } from './McpShared.tsx'
import { matchTools, ToolList, ToolPolicy } from './McpTools.tsx'
import { ExportServers, ImportServers } from './McpTransfer.tsx'
import { Icon, lastName, useDialogs, useSite } from './ui.tsx'

type Pending = { id: string; kind: McpChange['kind'] }

// When an action removes its own trigger, the browser cannot restore focus
// after the nested dialog closes. Leave any focus the user moved alone.
function ServerDialog({ origin, children }: { origin: HTMLElement | null; children: ReactNode }) {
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

function Server({
  server,
  servers,
  query,
  pending,
  run,
  save,
  saved,
}: {
  server: McpServer
  servers: McpServer[]
  query: string
  pending?: Pending
  run: (action: McpChange) => void
  save: (action: McpChange) => Promise<void>
  saved: (result: McpView) => void
}) {
  const tr = useT()
  const dialogs = useDialogs()
  const { space, online } = useSite()
  const local = server.transport === 'stdio'
  const busy = pending?.id === server.id && (pending.kind === 'test' || pending.kind === 'enable')
  const status = busy ? 'connecting' : server.status
  const connecting = status === 'connecting'
  const enabled = status === 'enabled'
  const locked = server.auth?.remembered?.locked
  const oauth = server.auth?.oauth
  const authorizing = oauth?.status === 'pending'
  const canChange = online && !pending && !connecting
  const denied = !!server.shadowedBy || (local && !space.allowShell)
  const { revision, id } = server
  const section = useRef<HTMLElement>(null)
  const open = (dialog: ReactNode) =>
    dialogs.open(<ServerDialog origin={section.current}>{dialog}</ServerDialog>)
  const acted = useRef(false)
  // Testing replaces the button that opened the dialog. Keep keyboard navigation
  // on the same server unless the user has already moved elsewhere.
  useLayoutEffect(() => {
    if (!acted.current || pending) return
    acted.current = false
    if (document.activeElement === document.body) section.current?.focus()
  }, [pending])
  const change = (action: McpChange) => {
    acted.current = true
    run(action)
  }
  const prompt = (kind: Parameters<typeof ConfirmServer>[0]['kind']) =>
    open(<ConfirmServer server={server} kind={kind} run={change} save={save} />)
  const edit = () =>
    open(
      <ServerEditor
        server={server}
        servers={servers}
        save={(definition) => save({ kind: 'edit', id, ...definition, confirmed: true })}
      />,
    )
  const remove = (
    <button
      type="button"
      className="negative"
      disabled={!canChange || authorizing}
      onClick={() => prompt('remove')}
    >
      {tr('mcp.remove')}
    </button>
  )
  if (server.invalidDefinition) {
    return (
      <section
        className="setting mcp-server"
        aria-label={mcpLabel(server.name)}
        ref={section}
        tabIndex={-1}
      >
        <Target server={server} />
        <div className="row wrap">
          <span className="chip">{sourceOf(server)}</span>
          <span className="grow" />
          <button type="button" className="secondary" disabled={!canChange} onClick={edit}>
            <Pencil />
            {tr('mcp.reenter')}
          </button>
          {remove}
        </div>
      </section>
    )
  }
  return (
    <section
      className="setting mcp-server"
      aria-label={mcpLabel(server.name)}
      ref={section}
      tabIndex={-1}
    >
      <div className="row wrap">
        {local ? <Terminal /> : <Globe />}
        <strong className="grow">
          <McpName name={server.name} />
        </strong>
        <span className="chip">{sourceOf(server)}</span>
        <small
          role="status"
          className={enabled ? 'accent' : status === 'failed' ? 'negative' : undefined}
        >
          {connecting && <LoaderCircle className="spin" />}
          {connecting && server.preparing ? tr('mcp.preparing') : tr(`mcp.status.${status}`)}
        </small>
      </div>
      <p className="path">
        <bdi>{transport(server)}</bdi> · <bdi>{local ? server.command : server.url}</bdi>
      </p>
      {server.shadowedBy && <p className="mcp-warning">{tr('mcp.shadowed')}</p>}
      {server.overrides && <p className="mcp-warning">{tr('mcp.overrides')}</p>}
      {local && !space.allowShell && <p>{tr('mcp.noShell')}</p>}
      {status === 'failed' && (
        <p role="alert" className="negative">
          {mcpProblem(server.error)}
        </p>
      )}
      {(enabled || status === 'tested') && <ToolList server={server} query={query} />}
      {revision && (
        <div className="row wrap">
          {server.auth?.remembered && (
            <small>{tr(locked ? 'mcp.lockedSecret' : 'mcp.unlockedSecret')}</small>
          )}
          {locked && (
            <button
              type="button"
              className="secondary"
              disabled={!canChange || denied}
              onClick={() => prompt('unlock')}
            >
              {tr('mcp.unlock')}
            </button>
          )}
          {server.auth?.remembered && (
            <button type="button" disabled={!canChange} onClick={() => prompt('forget')}>
              {tr('mcp.forget')}
            </button>
          )}
          {oauth?.status === 'failed' && (
            <p role="alert" className="negative">
              {mcpProblem(oauth.error)}
            </p>
          )}
          {oauth?.status === 'authorized' && (
            <>
              <small className="accent">{tr('mcp.oauthActive')}</small>
              <button type="button" disabled={!canChange} onClick={() => prompt('logout')}>
                {tr('mcp.logout')}
              </button>
            </>
          )}
          {authorizing ? (
            <button
              type="button"
              className="secondary"
              disabled={!online}
              onClick={() => change({ kind: 'cancelOAuth', id, flowId: oauth.flowId, confirmed: true })}
            >
              {tr('mcp.cancelOAuth')}
            </button>
          ) : (
            !local &&
            !enabled &&
            !connecting &&
            !server.bearer &&
            !denied && (
              <button
                type="button"
                disabled={!canChange}
                onClick={() => open(<OAuth server={server} saved={saved} />)}
              >
                {tr(oauth?.status === 'authorized' ? 'mcp.renew' : 'mcp.oauth')}
              </button>
            )
          )}
        </div>
      )}
      <div className="row wrap">
        {connecting || enabled ? (
          <button
            type="button"
            className="secondary"
            disabled={!online || (!!pending && !busy)}
            onClick={() =>
              change({
                kind: 'disable',
                ...(connecting ? { id, confirmed: true } : changeTarget(server)),
              })
            }
          >
            {tr(connecting ? 'mcp.cancel' : 'mcp.disable')}
          </button>
        ) : (
          !server.shadowedBy && (
            <>
              <button
                type="button"
                className="secondary"
                disabled={!canChange || denied || locked || authorizing}
                onClick={() => prompt('test')}
              >
                {tr(status === 'failed' ? 'common.retry' : 'mcp.test')}
              </button>
              <button
                type="button"
                className="primary"
                disabled={!canChange || denied || locked || authorizing}
                onClick={() => prompt('enable')}
              >
                {tr('mcp.enable')}
              </button>
            </>
          )
        )}
        {revision && enabled && (
          <Icon
            label={tr('mcp.refreshTools')}
            disabled={!canChange}
            onClick={() => change({ kind: 'refresh', id, revision, confirmed: true })}
          >
            <RefreshCw />
          </Icon>
        )}
        {revision && !server.shadowedBy && enabled && !!server.tools.length && (
          <button
            type="button"
            disabled={!canChange}
            onClick={() => open(<ToolPolicy server={server} saved={saved} />)}
          >
            {tr('mcp.policy')}
          </button>
        )}
        <span className="grow" />
        <Icon label={tr('mcp.edit')} disabled={!canChange || authorizing} onClick={edit}>
          <Pencil />
        </Icon>
        {remove}
      </div>
    </section>
  )
}

export function McpSettings() {
  const tr = useT()
  const { space, online, refresh } = useSite()
  const { open } = useDialogs()
  const allowed = space.trusted && !space.readOnly
  const [view, setView] = useState<McpView>()
  const [pending, setPending] = useState<Pending>()
  const [error, fail] = useState('')
  const [search, setSearch] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  const query = search.trim().toLowerCase()
  const servers = view?.servers ?? []
  const exportable = servers.filter((s) => !s.invalidDefinition)
  const visible = servers.filter(
    (s) => s.name.toLowerCase().includes(query) || matchTools(s, query).length,
  )
  const ready = online && !!view && !pending
  // Disabling a service can remove the only matching tool and its focused card.
  useLayoutEffect(() => {
    if (!pending && query && document.activeElement === document.body) searchInput.current?.focus()
  }, [pending, query])
  function saved(result: McpView) {
    generation.current++
    setView(result)
    fail('')
  }
  async function save(action: McpChange) {
    try {
      saved(await mcpPost(space, '/mcp', action))
    } catch (error) {
      refresh()
      throw error
    }
  }
  async function run(action: McpChange) {
    if (!allowed || !online || !('id' in action)) return
    const start = ++generation.current
    setPending({ id: action.id, kind: action.kind })
    fail('')
    try {
      const result = await mcpPost(space, '/mcp', action)
      if (generation.current === start) setView(result)
    } catch (e) {
      if (generation.current !== start) return
      fail(describe(e))
      refresh()
    } finally {
      if (generation.current === start) {
        generation.current++
        setPending(undefined)
      }
    }
  }
  useEffect(() => {
    if (!allowed || !online) return
    const abort = new AbortController()
    const current = generation.current
    // Directory changes can report package preparation before the original
    // request finishes. A cancelled operation must never restore its old view.
    mcpView(space, abort.signal).then(
      (result) => {
        if (!abort.signal.aborted && generation.current === current) setView(result)
      },
      (error) => {
        if (!abort.signal.aborted && generation.current === current) fail(describe(error))
      },
    )
    return () => abort.abort()
  }, [allowed, online, space])
  return (
    <>
      <div>
        <h3>{tr('mcp.scope', { project: space.label ?? lastName(space.root) })}</h3>
        <p className="path">{space.root}</p>
      </div>
      {!allowed ? (
        <p className="muted">{tr('mcp.locked')}</p>
      ) : (
        <>
          <div className="row wrap">
            <button
              type="button"
              className="primary mcp-add"
              disabled={!ready}
              onClick={() =>
                open(
                  <ServerEditor
                    servers={servers}
                    save={(definition, scope) =>
                      save({
                        kind: 'add',
                        ...definition,
                        ...(scope === 'global' && { scope }),
                        confirmed: true,
                      })
                    }
                  />,
                )
              }
            >
              <Plus />
              {tr('mcp.add')}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={!ready}
              onClick={() => open(<ImportServers servers={servers} saved={saved} />)}
            >
              <Upload />
              {tr('mcp.import')}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={!ready || !exportable.length}
              onClick={() => open(<ExportServers servers={exportable} />)}
            >
              <Download />
              {tr('mcp.export')}
            </button>
            <span className="grow" />
            <Icon
              label={tr('mcp.refresh')}
              disabled={!online || !!pending}
              onClick={() => {
                fail('')
                refresh()
              }}
            >
              <RefreshCw />
            </Icon>
          </div>
          {error && (
            <p role="alert" className="negative">
              {error}
            </p>
          )}
          {!view && !error && online && <p role="status">{tr('common.loading')}</p>}
          {view && !servers.length && <p className="muted">{tr('mcp.empty')}</p>}
          {!!servers.length && (
            <input
              ref={searchInput}
              className="mcp-search"
              type="search"
              autoComplete="off"
              aria-label={tr('mcp.search')}
              placeholder={tr('mcp.search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
          {!!servers.length && !visible.length && <p role="status">{tr('mcp.noResults')}</p>}
          {visible.map((server) => (
            <Server
              key={server.id}
              server={server}
              servers={servers}
              query={query}
              pending={pending}
              run={run}
              save={save}
              saved={saved}
            />
          ))}
        </>
      )}
    </>
  )
}
