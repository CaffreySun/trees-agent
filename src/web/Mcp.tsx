import { Globe, LoaderCircle, Pencil, RefreshCw, Terminal } from 'lucide-react'
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { McpServer, ProjectMcpChange } from '../protocol/mcp.ts'
import { describe } from './client.ts'
import { useT } from './i18n.tsx'
import { ConfirmServer, changeTarget, OAuth } from './McpAuth.tsx'
import { ServerEditor } from './McpEditor.tsx'
import { McpName, mcpLabel } from './McpName.tsx'
import { mcpPost, mcpView } from './McpProject.ts'
import {
  type DefinitionForm,
  mcpProblem,
  ServerDialog,
  sourceOf,
  Target,
  transport,
  useMcpList,
} from './McpShared.tsx'
import { matchTools, ToolList, ToolPolicy } from './McpTools.tsx'
import { DefinitionToolbar } from './McpTransfer.tsx'
import { Icon, useDialogs, useProjectSettings } from './ui.tsx'

type Pending = { id: string; kind: ProjectMcpChange['kind'] }

function ProjectForm({ render }: { render: DefinitionForm }) {
  const { space, online } = useProjectSettings()
  return render({
    scope: 'project',
    online: online && space.trusted,
    directory: space.root,
    readOnly: space.readOnly,
    allowShell: space.allowShell,
  })
}

function Server({
  server,
  servers,
  query,
  pending,
  run,
  save,
  reload,
}: {
  server: McpServer
  servers: McpServer[]
  query: string
  pending?: Pending
  run: (action: ProjectMcpChange) => void
  save: (action: ProjectMcpChange) => Promise<void>
  reload: () => void
}) {
  const tr = useT()
  const dialogs = useDialogs()
  const { space, online } = useProjectSettings()
  const local = server.transport === 'stdio'
  const busy = pending?.id === server.id && (pending.kind === 'test' || pending.kind === 'enable')
  const status = busy ? 'connecting' : server.status
  const connecting = status === 'connecting'
  const enabled = status === 'enabled'
  const locked = server.auth?.remembered?.locked
  const oauth = server.auth?.oauth
  const authorizing = oauth?.status === 'pending'
  const canChange = online && !pending && !connecting
  const denied = !!server.shadowedBy || space.readOnly || (local && !space.allowShell)
  const { revision, id } = server
  const shared = server.scope === 'global'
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
  const change = (action: ProjectMcpChange) => {
    acted.current = true
    run(action)
  }
  const prompt = (kind: Parameters<typeof ConfirmServer>[0]['kind']) =>
    open(<ConfirmServer server={server} kind={kind} run={change} save={save} />)
  const manage = shared ? (
    server.invalidDefinition && <small>{tr('mcp.manageGlobal')}</small>
  ) : (
    <>
      <Icon
        label={tr(server.invalidDefinition ? 'mcp.reenter' : 'mcp.edit')}
        disabled={!canChange || authorizing}
        onClick={() =>
          open(
            <ProjectForm
              render={(target) => (
                <ServerEditor
                  target={target}
                  server={server}
                  servers={servers}
                  save={(definition) => save({ kind: 'edit', id, ...definition, confirmed: true })}
                />
              )}
            />,
          )
        }
      >
        <Pencil />
      </Icon>
      <button
        type="button"
        className="negative"
        disabled={!canChange || authorizing}
        onClick={() => prompt('remove')}
      >
        {tr('mcp.remove')}
      </button>
    </>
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
          {manage}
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
          {tr(`mcp.status.${status}`)}
        </small>
      </div>
      <p className="path">
        <bdi>{transport(server)}</bdi> · <bdi>{local ? server.command : server.url}</bdi>
      </p>
      {server.shadowedBy && <p className="mcp-warning">{tr('mcp.shadowed')}</p>}
      {server.overrides && <p className="mcp-warning">{tr('mcp.overrides')}</p>}
      {local && !space.allowShell && <p>{tr('mcp.noShell')}</p>}
      {status === 'failed' && (
        <>
          <p role="alert" className="negative">
            {mcpProblem(server.error)}
          </p>
          {server.errorDetail && (
            <p className="raw">
              <small>{tr('mcp.errorDetail', { detail: server.errorDetail })}</small>
            </p>
          )}
        </>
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
              disabled={!canChange || !!server.shadowedBy}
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
                onClick={() => open(<OAuth server={server} reload={reload} />)}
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
            onClick={() => open(<ToolPolicy server={server} save={save} />)}
          >
            {tr('mcp.policy')}
          </button>
        )}
        <span className="grow" />
        {manage}
      </div>
    </section>
  )
}

export function McpSettings() {
  const tr = useT()
  const { space, online, refresh } = useProjectSettings()
  const { open } = useDialogs()
  const allowed = space.trusted
  const {
    view,
    error: readError,
    beginWrite,
    reload,
  } = useMcpList(
    allowed && online,
    useCallback((signal) => mcpView(space, signal), [space]),
  )
  const [pending, setPending] = useState<Pending>()
  const [error, fail] = useState('')
  const [search, setSearch] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  const query = search.trim().toLowerCase()
  const servers = view?.servers ?? []
  const visible = servers.filter(
    (s) => s.name.toLowerCase().includes(query) || matchTools(s, query).length,
  )
  const noMatches = !!servers.length && !visible.length
  const ready = online && !!view && !pending
  // A refresh can remove the last matching card before or after the disable
  // reply. Restore lost focus as soon as the empty result is rendered.
  useLayoutEffect(() => {
    if (query && (noMatches || !pending) && document.activeElement === document.body)
      searchInput.current?.focus()
  }, [noMatches, pending, query])
  async function save(action: ProjectMcpChange) {
    const apply = beginWrite()
    try {
      apply(await mcpPost(space, '/mcp', action))
      fail('')
    } catch (error) {
      refresh()
      throw error
    }
  }
  async function run(action: ProjectMcpChange) {
    if (!allowed || !online || !('id' in action)) return
    const start = ++generation.current
    const apply = beginWrite()
    setPending({ id: action.id, kind: action.kind })
    fail('')
    try {
      const result = await mcpPost(space, '/mcp', action)
      if (generation.current === start) apply(result)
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
  const problem = error || readError
  return (
    <>
      {!allowed ? (
        <p className="muted">{tr('mcp.locked')}</p>
      ) : (
        <>
          <p className="muted">{tr('mcp.projectHint')}</p>
          {space.readOnly && <p className="muted">{tr('mcp.readOnly')}</p>}
          <DefinitionToolbar
            servers={servers}
            ready={ready}
            open={(render) => open(<ProjectForm render={render} />)}
            add={(definition) => save({ kind: 'add', ...definition, confirmed: true })}
            preview={(text, signal) =>
              mcpPost(space, '/mcp/preview', { scope: 'project', text }, signal)
            }
            apply={(items) => save({ kind: 'import', confirmed: true, scope: 'project', items })}
            exportText={(body) => mcpPost(space, '/mcp/export', body)}
            refresh={
              !online || pending
                ? undefined
                : () => {
                    fail('')
                    refresh()
                  }
            }
          />
          {problem && (
            <p role="alert" className="negative">
              {problem}
            </p>
          )}
          {!view && !problem && online && <p role="status">{tr('common.loading')}</p>}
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
          {noMatches && <p role="status">{tr('mcp.noResults')}</p>}
          {visible.map((server) => (
            <Server
              key={server.id}
              server={server}
              servers={servers}
              query={query}
              pending={pending}
              run={run}
              save={save}
              reload={reload}
            />
          ))}
        </>
      )}
    </>
  )
}
