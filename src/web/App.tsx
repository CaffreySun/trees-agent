import { Folder, MessageSquarePlus, PanelLeft, Settings2, X } from 'lucide-react'
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { Accepted, CommandBody } from '../protocol/index.ts'
import { CompressionSync } from './Compression.tsx'
import { ControlDialog, Direct, EditDialog } from './Controls.tsx'
import { command, describe, Fault, pair, request, sessionPath, uncertain } from './client.ts'
import { Inspector } from './Dialogs.tsx'
import { Conversation } from './History.tsx'
import { Home } from './Home.tsx'
import { type Directory, useDirectory, useSnapshot } from './live.ts'
import { Navigation, Topbar } from './Navigation.tsx'
import { Access, CreateSession, QuickStart } from './Opening.tsx'
import { ApprovalNotice } from './Projects.tsx'
import { Relations } from './Relations.tsx'
import { Settings } from './Settings.tsx'
import { type CompressionNotice, compressionText } from './state/compression.ts'
import { hasAttachments, initial, input } from './state/input.ts'
import type { Appearance, Position } from './types.ts'
import {
  Dialogs,
  GlobalSettingsContext,
  guarded,
  Icon,
  Load,
  lastName,
  Mark,
  SiteContext,
  TreeContext,
  type TreeContextValue,
  useDialogs,
  useSite,
  useStack,
} from './ui.tsx'

function Gate({
  error,
  reconnecting,
  connect,
}: {
  error: string
  reconnecting: boolean
  connect: (ticket?: string) => void
}) {
  const [value, set] = useState('')
  return (
    <main className="gate">
      <section>
        <Mark />
        {reconnecting ? (
          <p className="muted" role="status">
            正在重新连接本机服务…
          </p>
        ) : error ? (
          <>
            <h1>连接本地工作台</h1>
            <p className="muted">{error}</p>
            <p>
              在本机终端运行 <code>trees --new-window</code> 打开工作台。也可用{' '}
              <code>trees --no-open</code> 获取一次性链接。独立前台服务请在原终端按回车。
            </p>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                connect(value)
                set('')
              }}
            >
              <input
                type="password"
                autoComplete="off"
                aria-label="打开链接"
                placeholder="一次性打开链接"
                value={value}
                onChange={(e) => set(e.target.value)}
              />
              <button type="submit" className="primary" disabled={!value.trim()}>
                连接
              </button>
            </form>
          </>
        ) : (
          <Load />
        )}
      </section>
    </main>
  )
}
function restore(): Position | undefined {
  const params = new URLSearchParams(location.search)
  if (params.has('space'))
    return {
      workspace: params.get('space') ?? '',
      session: params.get('session') ?? '',
      branch: params.get('branch') ?? '',
    }
  try {
    return JSON.parse(sessionStorage.getItem('trees.location') ?? 'null') ?? undefined
  } catch {
    return undefined
  }
}
// Explicit links and a surviving tab have their own destinations. Only consult
// the shared position once, so navigation in another window never moves this one.
function openingPosition(dir: Directory | undefined, preferred?: Position): Position {
  for (const target of [preferred, dir?.workbench?.location]) {
    if (!target) continue
    const folder = dir?.folders.find((f) => f.space.id === target.workspace)
    if (!folder) continue
    if (!target.session || [...folder.active, ...folder.archive].some((s) => s.id === target.session))
      return target
    return { workspace: folder.space.id, branch: '' }
  }
  return { workspace: dir?.folders[0]?.space.id ?? '', branch: '' }
}

function useWorkbenchLocation(
  enabled: boolean,
  workspace: string | undefined,
  grant: string | undefined,
  session: string,
  branch: string,
) {
  const pending = useRef(Promise.resolve())
  useEffect(() => {
    if (!enabled || !workspace || !grant || (session && !branch)) return
    const target = { id: workspace, grant }
    function save() {
      if (!document.hasFocus()) return
      pending.current = pending.current
        .then(async () => {
          await request(target, '/workspaces/location', { session, branch })
        })
        .catch(() => {})
    }
    save()
    window.addEventListener('focus', save)
    return () => window.removeEventListener('focus', save)
  }, [enabled, workspace, grant, session, branch])
}

function theme(value: Appearance['value']) {
  const root = document.documentElement
  root.dataset.theme = value.theme
  root.style.setProperty('--text-size', value.text.px + 'px')
  root.style.setProperty('--code-size', value.code.px + 'px')
  root.style.setProperty(
    '--reading',
    {
      system: 'var(--system)',
      sans: 'Arial,"PingFang SC",sans-serif',
      serif: 'Georgia,"Songti SC",serif',
    }[value.text.font],
  )
  root.style.setProperty(
    '--mono',
    value.code.font === 'monospace'
      ? 'ui-monospace,Menlo,monospace'
      : '"' + value.code.font + '",ui-monospace,monospace',
  )
}
export function App() {
  const [auth, setAuth] = useState(0),
    [problem, fail] = useState('')
  const [local, dispatch] = useReducer(input, initial)
  const [preview, setPreview] = useState<Appearance['value']>()
  const [saved, setSaved] = useState<{ auth: number; appearance: Appearance }>()
  const [preferred] = useState(restore)
  const [selected, move] = useState<Position>(),
    [recent, remember] = useState<Record<string, string[]>>({})
  const [deleted, afterDelete] = useState<string>()
  const [left, setLeft] = useState(() => window.innerWidth >= 900)
  const [notice, say] = useState<string | CompressionNotice>('')
  useEffect(() => {
    const desktop = matchMedia('(min-width: 900px)')
    const adapt = () => setLeft(desktop.matches)
    desktop.addEventListener('change', adapt)
    return () => desktop.removeEventListener('change', adapt)
  }, [])
  const initialized = useRef(false)
  const connect = useCallback((code?: string) => {
    fail('')
    pair(code).then(
      () => setAuth((x) => x + 1),
      (e) => fail(describe(e)),
    )
  }, [])
  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true
      connect()
    }
    function followLink() {
      if (location.hash.startsWith('#pair=')) connect()
    }
    window.addEventListener('hashchange', followLink)
    return () => window.removeEventListener('hashchange', followLink)
  }, [connect])
  useEffect(() => {
    if (!notice) return
    const id = window.setTimeout(() => say(''), 5200)
    return () => window.clearTimeout(id)
  }, [notice])
  const feed = useDirectory(auth, (target) => {
    if (space?.id !== target) {
      const next = dir?.folders.find((item) => item.space.id === target)
      go(target, next?.active[0]?.id)
    }
  })
  // A saved theme can arrive before the directory refresh, even after the user closes Settings.
  const dir =
    feed.value && saved?.auth === auth && saved.appearance.revision > feed.value.appearance.revision
      ? { ...feed.value, firstRun: false, appearance: saved.appearance }
      : feed.value
  function applied(appearance: Appearance) {
    setSaved((old) =>
      old && (old.auth > auth || (old.auth === auth && old.appearance.revision >= appearance.revision))
        ? old
        : { auth, appearance },
    )
  }
  const pos = selected ?? openingPosition(dir, preferred)
  if (dir && !selected) move(pos)
  const folder = dir?.folders.find((x) => x.space.id === pos.workspace) ?? dir?.folders[0]
  const serviceVersion = useRef<string | undefined>(undefined)
  useEffect(() => {
    const next = dir?.serviceVersion
    if (!next || next === serviceVersion.current) return
    const previous = serviceVersion.current
    serviceVersion.current = next
    // Reconnecting must never erase a draft or an unconfirmed submission.
    if (
      previous &&
      !Object.keys(local.outbox).length &&
      !Object.keys(local.compressions).length &&
      !Object.values(local.openings).some(
        (x) => x.name || x.task || x.operationId || hasAttachments(x),
      ) &&
      !Object.values(local.drafts).some(
        (x) => x.text || x.skills?.length || x.mentions?.length || x.command || hasAttachments(x),
      ) &&
      !document.querySelector('dialog[open]')
    )
      location.reload()
  }, [dir?.serviceVersion, local])
  const space = folder?.space
  const session =
    !pos.workspace || space?.id === pos.workspace ? (pos.session ?? folder?.active[0]?.id ?? '') : ''
  const current = useSnapshot(space?.id ?? '', session, auth, space?.grant)
  const revision = folder?.active.concat(folder.archive).find((x) => x.id === session)?.revision
  // From the project-free workbench the session list arrives only after trust is confirmed.
  const go = useCallback(
    (workspace: string, next = space ? '' : undefined, b = '') => {
      const position = { workspace, session: next, branch: b }
      move(position)
      sessionStorage.setItem('trees.location', JSON.stringify(position))
      if (window.innerWidth < 900) setLeft(false)
    },
    [space],
  )
  useEffect(() => {
    // The receipt and the catalog update can arrive in either order. Only
    // navigate the deleting tab if it is still showing the removed session.
    if (!deleted || (deleted === session && revision !== undefined)) return
    if (deleted === session && folder) go(folder.space.id, folder.active[0]?.id)
    afterDelete(undefined)
  }, [deleted, session, revision, folder, go])
  const update = useRef(current.refresh)
  update.current = current.refresh
  useEffect(() => {
    // A newly restored connection can change the guard even without a session write.
    if (session && space?.version && revision !== 0) update.current()
  }, [session, revision, space?.version])
  const snap = current.value
  const branch =
    snap?.branches.find((x) => x.id === (pos.branch || recent[session]?.[0])) ?? snap?.branches[0]
  useWorkbenchLocation(
    !!dir?.workbench && feed.status === 'ready' && (!pos.workspace || pos.workspace === space?.id),
    space?.id,
    space?.grant,
    session,
    branch?.id ?? '',
  )
  const toast =
    typeof notice === 'string' ? notice : compressionText(notice, branch, snap?.version ?? 0, describe)
  const appearance = preview ?? dir?.appearance.value
  useEffect(() => {
    if (appearance) theme(appearance)
  }, [appearance])
  useEffect(() => {
    if (!space || !snap || !branch) {
      document.title = 'Trees'
      return
    }
    document.title = branch.name + ' · ' + snap.info.name + ' · Trees'
    const saved = { workspace: space.id, session: snap.sessionId, branch: branch.id }
    move((prev) => (prev?.session === undefined ? saved : prev))
    sessionStorage.setItem('trees.location', JSON.stringify(saved))
    remember((prev) =>
      prev[snap.sessionId]?.[0] === branch.id
        ? prev
        : {
            ...prev,
            [snap.sessionId]: [
              branch.id,
              ...(prev[snap.sessionId] ?? []).filter((x) => x !== branch.id),
            ].slice(0, 10),
          },
    )
  }, [space, snap, branch])
  const needsPair = feed.status === 'expired' || current.status === 'expired'
  const online = feed.status === 'ready' && !needsPair
  if (!auth || needsPair || !dir)
    return (
      <Gate
        connect={connect}
        reconnecting={!problem && !needsPair && feed.status === 'offline'}
        error={problem || (needsPair ? describe('access_denied') : (feed.error ?? ''))}
      />
    )
  if (!space)
    return (
      <GlobalSettingsContext.Provider
        value={
          dir.global
            ? {
                directory: dir,
                space: dir.global,
                refresh: feed.refresh,
                online,
                preview: setPreview,
                applied,
              }
            : null
        }
      >
        <Dialogs key={dir.global?.grant}>
          <Home
            directory={dir}
            online={online}
            go={go}
            refresh={feed.refresh}
            left={left}
            setLeft={setLeft}
          />
        </Dialogs>
      </GlobalSettingsContext.Provider>
    )
  const site = {
    directory: dir,
    space,
    online,
    snapshot: snap,
    session,
    branch,
    go,
    afterDelete,
    left,
    setLeft,
    refresh: feed.refresh,
    notify: say,
    preview: setPreview,
    applied,
    local,
    dispatch,
    recent,
  }
  return (
    <SiteContext.Provider value={site}>
      <div className={'workbench' + (left ? ' show-nav' : '')}>
        <Dialogs key={space.id + '/' + session + '/' + (space.grant ?? '')}>
          {left && <Navigation />}
          {dir.workbench?.unavailable && (
            <div className="offline" role="alert">
              无法读取或保存工作台位置，请检查数据目录中的 workbench.json。
            </div>
          )}
          {!online && (
            <div className="offline" role="alert">
              {feed.error ?? '正在同步目录…'}
            </div>
          )}
          {snap && branch ? (
            <Tree
              key={snap.epoch}
              ready={current.status === 'ready'}
              refresh={current.refresh}
              error={current.error}
            />
          ) : session && !current.error ? (
            <main className="welcome">
              <Load />
            </main>
          ) : (
            <Welcome error={current.error} />
          )}
        </Dialogs>
        {toast && (
          <div className="toast" role="status">
            {toast}
            <Icon label="关闭提示" onClick={() => say('')}>
              <X />
            </Icon>
          </div>
        )}
      </div>
    </SiteContext.Provider>
  )
}
function Welcome({ error }: { error?: string }) {
  const { space, online, left, setLeft } = useSite()
  const { open } = useDialogs()
  const configured = space.connections.some((m) => m.available)
  return (
    <main className="welcome">
      <Icon label="切换导航" className="welcome-nav" onClick={() => setLeft(!left)}>
        <PanelLeft />
      </Icon>
      <section>
        <img src="/icon.svg" width="44" height="44" alt="" />
        <h1>{configured ? '从一个会话开始' : '连接你的模型'}</h1>
        <div className="welcome-project row">
          <span className="row muted cut" title={space.root}>
            <Folder />
            <span className="cut">{space.label ?? lastName(space.directory)}</span>
          </span>
          <Access />
        </div>
        <ApprovalNotice />
        {error && (
          <p className="negative" role="alert">
            {error}
          </p>
        )}
        {configured ? (
          <QuickStart key={space.id} />
        ) : (
          <>
            <p>
              {space.missingDefault
                ? '当前项目的默认模型已失效，请重新选择。'
                : space.connections.length
                  ? '为已保存的模型补充密钥，或选择其他可用模型。'
                  : '选一个服务商，填入密钥就可以开始。也可以连接在本机运行的模型。'}
            </p>
            <div className="row wrap welcome-actions">
              <button
                className="primary"
                type="button"
                disabled={!online}
                onClick={() => open(<Settings initial="models" />)}
              >
                <Settings2 />
                配置模型
              </button>
              {!space.missingDefault && (
                <button
                  className="secondary"
                  type="button"
                  disabled={!online}
                  onClick={() => open(<CreateSession space={space} />)}
                >
                  <MessageSquarePlus />
                  新建空会话
                </button>
              )}
            </div>
          </>
        )}
      </section>
    </main>
  )
}

function Tree({ ready, error, refresh }: { ready: boolean; error?: string; refresh: () => void }) {
  const { space, online, snapshot: s, branch: b, go, notify } = useSite()
  const layer = useStack()
  const { open } = layer
  const [mode, setMode] = useState<'chat' | 'context'>('chat')
  const [right, panel] = useState(false)
  if (!s || !b) return null
  const base = sessionPath(s.sessionId)
  const writable = online && ready && !s.info.archived && !s.storagePending
  async function send(
    body: CommandBody,
    op: string = crypto.randomUUID(),
    epoch?: string,
  ): Promise<Accepted> {
    if (!s || !writable) throw new Fault('stale_action', 409)
    try {
      return await command(space, s, body, op, epoch)
    } catch (e) {
      if (!uncertain(e)) throw e
      try {
        const receipt = await request<Accepted>(space.id, base + '/operations/' + op)
        return { ...receipt, sessionId: s.sessionId, epoch: s.epoch }
      } catch {
        throw e
      }
    } finally {
      refresh()
    }
  }
  const context: TreeContextValue = {
    snapshot: s,
    branch: b,
    space,
    writable,
    base,
    refresh,
    read: (body, signal) => request(space, base + '/read', body, signal),
    command: send,
    control: async (cmd, branch = b) => send(guarded(branch, cmd)),
    visit: (id: string) => {
      layer.clear()
      go(space.id, s.sessionId, id)
      setMode('chat')
      if (window.innerWidth < 1120) panel(false)
    },
    edit: (what, range, target = b) =>
      open(
        what === 'direct' ? (
          <Direct from={target} />
        ) : (
          <EditDialog from={target} mode={what} range={range ?? { source: target.source }} />
        ),
      ),
    inspect: (query) => open(<Inspector query={query} />),
  }
  return (
    <TreeContext.Provider value={context}>
      <Dialogs key={b.id} layer={layer}>
        <main className="main">
          <Topbar mode={mode} onMode={setMode} right={right} onRight={panel} />
          <ApprovalNotice />
          {error && (
            <div className="notice negative" role="alert">
              {error}
            </div>
          )}
          {s.storagePending && (
            <div className="notice" role="alert">
              保存结果待核对，已暂停新操作。
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  request(space, base + '/reconcile', {}).then(refresh, (e) => notify(describe(e)))
                }
              >
                核对保存结果
              </button>
            </div>
          )}
          {s.allowance && s.allowance.used >= s.allowance.limit && (
            <div className="notice">
              已使用本会话的 {s.allowance.limit} 次模型调用。
              <button
                type="button"
                className="secondary"
                disabled={!writable}
                onClick={() => open(<ControlDialog kind="grant" target={b} />)}
              >
                追加额度
              </button>
            </div>
          )}
          <CompressionSync />
          <Conversation mode={mode} />
        </main>
        {right && <Relations close={() => panel(false)} />}
      </Dialogs>
    </TreeContext.Provider>
  )
}
