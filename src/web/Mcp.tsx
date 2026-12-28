import { Globe, LoaderCircle, Plus, RefreshCw, Terminal } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { hasMessage } from '../i18n/index.ts'
import { mcpEndpoint, mcpName, mcpNameKey, sensitiveArgument } from '../policy/mcp.ts'
import type { McpAction, McpConfig, McpServer, McpView } from '../protocol/mcp.ts'
import { Fault, request } from './client.ts'
import { useT } from './i18n.tsx'
import { t } from './locale.ts'
import { McpName, mcpLabel } from './McpName.tsx'
import { Icon, lastName, Modal, useDialogs, useSite } from './ui.tsx'

function problem(code: string | undefined) {
  const key = 'error.' + code
  return hasMessage(key) ? t(key) : t('error.mcp_connection_failed')
}

function AddServer({ servers, saved }: { servers: McpServer[]; saved: (view: McpView) => void }) {
  const tr = useT()
  const { space, online } = useSite()
  const [name, setName] = useState('')
  const [local, setLocal] = useState(false)
  const [url, setUrl] = useState('')
  const [command, setCommand] = useState('')
  const [lines, setLines] = useState('')
  const args = lines ? lines.split('\n') : []
  const validName = mcpName(name)
  const duplicate = validName && servers.some((s) => mcpNameKey(s.name) === mcpNameKey(name))
  const unsafe = local && [command, ...args].some(sensitiveArgument)
  const validTarget = local
    ? space.allowShell &&
      command &&
      command === command.trim() &&
      command.length <= 1024 &&
      args.length <= 64 &&
      args.every((arg) => arg.length <= 2048) &&
      !unsafe
    : mcpEndpoint(url)
  return (
    <Modal
      title={tr('mcp.addTitle')}
      submit={tr('mcp.add')}
      disabled={!online || !space.trusted || space.readOnly || !validName || duplicate || !validTarget}
      onSubmit={async () => {
        const config: McpConfig = local
          ? { name, transport: 'stdio', command, args }
          : { name, transport: 'http', url }
        const action: McpAction = { kind: 'add', config, confirmed: true }
        try {
          saved(await request<McpView>(space, '/mcp', action))
        } catch (e) {
          if (e instanceof Fault && hasMessage('error.' + e.message)) throw e
          throw new Fault('invalid_mcp_config')
        }
      }}
    >
      <p className="path">{space.root}</p>
      <label className="field">
        {tr('mcp.name')}
        <input data-focus value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </label>
      {duplicate ? (
        <small role="alert" className="negative">
          {tr('error.duplicate_mcp_server')}
        </small>
      ) : (
        !validName && <small className={name ? 'negative' : undefined}>{tr('mcp.nameHint')}</small>
      )}
      <label className="field">
        {tr('mcp.transport')}
        <select value={local ? 'stdio' : 'http'} onChange={(e) => setLocal(e.target.value === 'stdio')}>
          <option value="http">{tr('mcp.http')}</option>
          <option value="stdio" disabled={!space.allowShell}>
            {tr('mcp.local')}
          </option>
        </select>
      </label>
      {!space.allowShell && <small>{tr('mcp.noShell')}</small>}
      {local ? (
        <>
          <label className="field">
            {tr('mcp.command')}
            <input
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
          </label>
          <label className="field">
            {tr('mcp.args')}
            <textarea
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={lines}
              onChange={(e) => setLines(e.target.value)}
            />
          </label>
          <small className={!validTarget && command ? 'negative' : undefined}>
            {tr(unsafe ? 'mcp.unsafe' : 'mcp.argHint')}
          </small>
        </>
      ) : (
        <>
          <label className="field">
            {tr('mcp.url')}
            <input
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://example.org/mcp"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <small className={url && !validTarget ? 'negative' : undefined}>{tr('mcp.urlHint')}</small>
        </>
      )}
      <p className="muted">{tr('mcp.addHint')}</p>
    </Modal>
  )
}

type Change = Exclude<McpAction, { kind: 'add' }>
type Confirm = Exclude<Change['kind'], 'disable'>

function Target({ server }: { server: McpServer }) {
  const tr = useT()
  return (
    <div className="mcp-target">
      <strong>
        <McpName name={server.name} />
      </strong>
      {server.transport === 'http' ? (
        <p className="path">{server.url}</p>
      ) : (
        <>
          <p className="path">{server.command}</p>
          <p>{tr('mcp.startArgs')}</p>
          <pre className="raw" dir="ltr">
            {JSON.stringify(server.args, null, 2)}
          </pre>
        </>
      )}
    </div>
  )
}

function ConfirmServer({
  server,
  kind,
  run,
}: {
  server: McpServer
  kind: Confirm
  run: (action: Change) => void
}) {
  const tr = useT()
  const { space, online } = useSite()
  const token = useRef<HTMLInputElement>(null)
  const remove = kind === 'remove'
  const local = server.transport === 'stdio'
  return (
    <Modal
      title={tr(kind === 'enable' ? 'mcp.enable' : remove ? 'mcp.remove' : 'mcp.test')}
      submit={tr(
        kind === 'enable' ? 'mcp.confirmEnable' : remove ? 'mcp.confirmRemove' : 'mcp.confirmTest',
      )}
      danger={remove}
      disabled={!online || !space.trusted || space.readOnly || (!remove && local && !space.allowShell)}
      onSubmit={async () => {
        const value = token.current?.value.trim()
        if (token.current) token.current.value = ''
        if (remove) run({ kind, id: server.id, confirmed: true })
        else run({ kind, id: server.id, confirmed: true, ...(value && { token: value }) })
      }}
    >
      <p className="path">{space.root}</p>
      <Target server={server} />
      {remove ? (
        <p>{tr('mcp.removeHint')}</p>
      ) : (
        <>
          <p>{tr(kind === 'enable' ? 'mcp.enableHint' : 'mcp.testHint')}</p>
          {local && <p className="negative">{tr('mcp.localRisk')}</p>}
          <p className="muted">{tr('mcp.risk')}</p>
          {!local && (
            <>
              <label className="field">
                {tr('mcp.token')}
                <input type="password" autoComplete="off" ref={token} />
              </label>
              <small>{tr('mcp.tokenHint')}</small>
            </>
          )}
        </>
      )}
    </Modal>
  )
}

type Pending = { id: string; kind: Change['kind'] }

function Server({
  server,
  pending,
  run,
}: {
  server: McpServer
  pending?: Pending
  run: (action: Change) => void
}) {
  const tr = useT()
  const { open } = useDialogs()
  const { space, online } = useSite()
  const local = server.transport === 'stdio'
  const busy = pending?.id === server.id && (pending.kind === 'test' || pending.kind === 'enable')
  const status = busy ? 'connecting' : server.status
  const canChange = online && (!pending || busy)
  const prompt = (kind: Confirm) => open(<ConfirmServer server={server} kind={kind} run={run} />)
  const connecting = status === 'connecting'
  const enabled = status === 'enabled'
  const denied = local && !space.allowShell
  return (
    <section className="setting mcp-server" aria-label={mcpLabel(server.name)}>
      <div className="row wrap">
        {local ? <Terminal /> : <Globe />}
        <strong className="grow">
          <McpName name={server.name} />
        </strong>
        <small
          role="status"
          className={enabled ? 'accent' : status === 'failed' ? 'negative' : undefined}
        >
          {connecting && <LoaderCircle className="spin" />}
          {tr(`mcp.status.${status}`)}
        </small>
      </div>
      <p className="path">{local ? server.command : server.url}</p>
      {denied && <p>{tr('mcp.noShell')}</p>}
      {status === 'failed' && (
        <p role="alert" className="negative">
          {problem(server.error)}
        </p>
      )}
      {(enabled || status === 'tested') &&
        (server.tools.length ? (
          <details>
            <summary>{tr('mcp.tools', { count: server.tools.length })}</summary>
            {server.tools.map((tool) => (
              <div key={tool.name} className="mcp-tool">
                <McpName name={tool.name} />
                {tool.description && <p className="raw">{tool.description}</p>}
              </div>
            ))}
          </details>
        ) : (
          <p>{tr('mcp.none')}</p>
        ))}
      <div className="row wrap">
        {connecting || enabled ? (
          <button
            type="button"
            className="secondary"
            disabled={!canChange}
            onClick={() => run({ kind: 'disable', id: server.id, confirmed: true })}
          >
            {tr(connecting ? 'mcp.cancel' : 'mcp.disable')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="secondary"
              disabled={!canChange || denied}
              onClick={() => prompt('test')}
            >
              {tr(status === 'failed' ? 'common.retry' : 'mcp.test')}
            </button>
            <button
              type="button"
              className="primary"
              disabled={!canChange || denied}
              onClick={() => prompt('enable')}
            >
              {tr('mcp.enable')}
            </button>
          </>
        )}
        <span className="grow" />
        <button
          type="button"
          className="negative"
          disabled={!canChange}
          onClick={() => prompt('remove')}
        >
          {tr('mcp.remove')}
        </button>
      </div>
    </section>
  )
}

export function McpSettings() {
  const tr = useT()
  const { space, online } = useSite()
  const { open } = useDialogs()
  const allowed = space.trusted && !space.readOnly
  const [view, setView] = useState<McpView>()
  const [pending, setPending] = useState<Pending>()
  const [error, fail] = useState('')
  const generation = useRef(0)
  const loaded = useRef<typeof space | null>(null)
  const run = useCallback(
    async (action?: Change, signal?: AbortSignal) => {
      if (!allowed || !online) return
      // A cancelled connection may reply after disable or remove. Never restore that stale view.
      const start = ++generation.current
      if (!action && !signal) setView(undefined)
      setPending(action && { id: action.id, kind: action.kind })
      fail('')
      try {
        const result = await request<McpView>(space, '/mcp', action, signal)
        if (generation.current !== start || signal?.aborted) return
        if (!action) loaded.current = space
        setView(result)
      } catch (e) {
        if (generation.current !== start || signal?.aborted) return
        if (!action) setView(undefined)
        fail(problem(e instanceof Fault ? e.message : undefined))
      } finally {
        if (generation.current === start) setPending(undefined)
      }
    },
    [allowed, online, space],
  )

  useEffect(() => {
    // A catalog notification replaces the space snapshot, including after a
    // disconnect. Defer reads during a mutation so cancellation stays available.
    if (!online || !allowed) {
      loaded.current = null
      return
    }
    if (pending || loaded.current === space) return
    const abort = new AbortController()
    run(undefined, abort.signal)
    return () => abort.abort()
  }, [allowed, online, pending, run, space])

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
              className="primary"
              disabled={!online || !!pending || !view}
              onClick={() =>
                view &&
                open(
                  <AddServer
                    servers={view.servers}
                    saved={(result) => {
                      generation.current++
                      fail('')
                      setView(result)
                    }}
                  />,
                )
              }
            >
              <Plus />
              {tr('mcp.add')}
            </button>
            <span className="grow" />
            <Icon label={tr('mcp.refresh')} disabled={!online || !!pending} onClick={() => run()}>
              <RefreshCw />
            </Icon>
          </div>
          {error && (
            <p role="alert" className="negative">
              {error}
            </p>
          )}
          {!view && !error && online && <p role="status">{tr('common.loading')}</p>}
          {view?.servers.length === 0 && <p className="muted">{tr('mcp.empty')}</p>}
          {view?.servers.map((server) => (
            <Server key={server.id} server={server} pending={pending} run={run} />
          ))}
        </>
      )}
    </>
  )
}
