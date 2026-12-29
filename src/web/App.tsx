import { Folder, MessageSquarePlus, PanelLeft, Settings2, X } from 'lucide-react'
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { type LanguagePreference, resolveLocale, translate } from '../i18n/index.ts'
import type { Accepted, CommandBody } from '../protocol/index.ts'
import { CompressionSync } from './Compression.tsx'
import { ControlDialog, Direct, EditDialog } from './Controls.tsx'
import { command, describe, Fault, pair, request, sessionPath, uncertain } from './client.ts'
import { Inspector } from './Dialogs.tsx'
import { Conversation } from './History.tsx'
import { Home } from './Home.tsx'
import { LocaleProvider, useT } from './i18n.tsx'
import { type Directory, useDirectory, useSnapshot } from './live.ts'
import { browserLanguages, setActiveLocale } from './locale.ts'
import { Navigation, Topbar, useSessionExpansion } from './Navigation.tsx'
import { Access, CreateSession, QuickStart } from './Opening.tsx'
import { ProjectSettings } from './ProjectSettings.tsx'
import { ApprovalNotice, useApprovals } from './Projects.tsx'
import { usePlugins } from './plugins/context.ts'
import { PluginPanel, ProjectPage, SessionView } from './plugins/Surfaces.tsx'
import { PluginWorkbench } from './plugins/Workbench.tsx'
import { Relations } from './Relations.tsx'
import { Settings } from './Settings.tsx'
import { type CompressionNotice, compressionText } from './state/compression.ts'
import { hasAttachments, initial, input } from './state/input.ts'
import type { Appearance, Language, Position, Space } from './types.ts'
import {
  Dialogs,
  GlobalSettingsContext,
  guarded,
  Icon,
  Load,
  lastName,
  Mark,
  ProjectSettingsContext,
  SettingsLauncher,
  type SettingsRoute,
  TreeContext,
  type TreeContextValue,
  useDialogs,
  useSettingsLauncher,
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
  const tr = useT()
  return (
    <main className="gate">
      <section>
        <Mark />
        {reconnecting ? (
          <p className="muted" role="status">
            {tr('app.gate.connecting')}
          </p>
        ) : error ? (
          <>
            <h1>{tr('app.gate.title')}</h1>
            <p className="muted">{error}</p>
            <p>
              {tr('app.gate.helpBefore')}
              <code>trees --new-window</code>
              {tr('app.gate.helpMiddle')}
              <code>trees --no-open</code>
              {tr('app.gate.helpAfter')}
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
                aria-label={tr('app.gate.linkLabel')}
                placeholder={tr('app.gate.linkPlaceholder')}
                value={value}
                onChange={(e) => set(e.target.value)}
              />
              <button type="submit" className="primary" disabled={!value.trim()}>
                {tr('app.gate.submit')}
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
  const [savedLanguage, setSavedLanguage] = useState<{ auth: number; language: Language }>()
  const [preferred] = useState(restore)
  const [selected, move] = useState<Position>(),
    [lastBranch, remember] = useState<Record<string, string>>({})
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
  const expansion = useSessionExpansion(feed.value?.folders)
  const approvals = useApprovals(feed.value?.folders)
  // A saved theme or language can arrive before the directory refresh, even after Settings closes.
  const dir = (() => {
    if (!feed.value) return feed.value
    const next = { ...feed.value }
    if (saved?.auth === auth && saved.appearance.revision > feed.value.appearance.revision) {
      next.firstRun = false
      next.appearance = saved.appearance
    }
    if (savedLanguage?.auth === auth && savedLanguage.language.revision > feed.value.language.revision)
      next.language = savedLanguage.language
    return next
  })()
  function applied(appearance: Appearance) {
    setSaved((old) =>
      old && (old.auth > auth || (old.auth === auth && old.appearance.revision >= appearance.revision))
        ? old
        : { auth, appearance },
    )
  }
  function appliedLanguage(language: Language) {
    setSavedLanguage((old) =>
      old && (old.auth > auth || (old.auth === auth && old.language.revision >= language.revision))
        ? old
        : { auth, language },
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
    snap?.branches.find((x) => x.id === (pos.branch || lastBranch[session])) ?? snap?.branches[0]
  useWorkbenchLocation(
    !!dir?.workbench && feed.status === 'ready' && (!pos.workspace || pos.workspace === space?.id),
    space?.id,
    space?.grant,
    session,
    branch?.id ?? '',
  )
  const preference: LanguagePreference = dir?.language.value ?? 'auto'
  const locale = resolveLocale(preference, browserLanguages())
  // Non-React helpers called while rendering this tree (describe, thinking
  // labels, compression text) read the active locale. Keep it on the language
  // of this render, including before LocaleProvider mounts or when the saved
  // language arrives after the first directory read.
  setActiveLocale(locale)
  const toast =
    typeof notice === 'string' ? notice : compressionText(notice, branch, snap?.version ?? 0, describe)
  const appearance = preview ?? dir?.appearance.value
  useEffect(() => {
    if (appearance) theme(appearance)
  }, [appearance])
  const tr = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(locale, key, params)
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
      prev[snap.sessionId] === branch.id ? prev : { ...prev, [snap.sessionId]: branch.id },
    )
  }, [space, snap, branch])
  const [settings, configure] = useState<{ grant?: string; route: SettingsRoute }>()
  if (settings && settings.grant !== dir?.global?.grant) configure(undefined)
  const [panel, showPanel] = useState<{
    target: Pick<Space, 'id' | 'grant' | 'root' | 'label'>
    origin: string
    initial: 'project' | 'models'
  }>()
  // A sidebar target may differ from the selected project. Never rebind a
  // confirmation (or its child dialogs) to a replacement grant or directory.
  const match =
    panel && panel.origin === space?.id
      ? dir?.folders.find(
          ({ space: candidate }) =>
            candidate.id === panel.target.id && candidate.root === panel.target.root,
        )?.space
      : undefined
  const target = match && match.grant === panel?.target.grant ? match : undefined
  useEffect(() => {
    if (panel && !target) {
      showPanel(undefined)
      const name = panel.target.label ?? lastName(panel.target.root)
      const message =
        match?.access === 'read'
          ? 'models.projects.noticeRead'
          : match?.access === 'write'
            ? 'models.projects.noticeWrite'
            : 'models.settings.project.expired'
      const state = translate(locale, message, { name })
      say(
        message === 'models.settings.project.expired'
          ? state
          : translate(locale, 'models.settings.project.changed', { state }),
      )
    }
  }, [panel, target, match, locale])
  const needsPair = feed.status === 'expired' || current.status === 'expired'
  const online = feed.status === 'ready' && !needsPair
  if (!auth || needsPair || !dir)
    return (
      <LocaleProvider locale={locale}>
        <Gate
          connect={connect}
          reconnecting={!problem && !needsPair && feed.status === 'offline'}
          error={problem || (needsPair ? describe('access_denied') : (feed.error ?? ''))}
        />
      </LocaleProvider>
    )
  const site = space && {
    directory: dir,
    approvals,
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
    projectSettings: ({ id, root, grant, label }: Space, initial: 'project' | 'models' = 'project') =>
      showPanel({ target: { id, root, grant, label }, origin: space.id, initial }),
    local,
    dispatch,
    lastBranch,
  }
  const global = dir.global
    ? {
        space: { ...dir.global, appearance: dir.appearance, language: dir.language },
        refresh: feed.refresh,
        online,
        preview: setPreview,
        applied,
        appliedLanguage,
      }
    : null
  return (
    <LocaleProvider locale={locale}>
      <SettingsLauncher.Provider
        value={{
          available: !!global,
          show: (route = 'appearance') => configure({ grant: dir.global?.grant, route }),
        }}
      >
        {!site || !space ? (
          <Dialogs>
            <Home
              directory={dir}
              online={online}
              go={go}
              refresh={feed.refresh}
              left={left}
              setLeft={setLeft}
            />
          </Dialogs>
        ) : (
          <PluginWorkbench site={site}>
            <div className={'workbench' + (left ? ' show-nav' : '')}>
              <Dialogs key={space.id + '/' + (space.grant ?? '')} scope={session}>
                {left && <Navigation key={session} expansion={expansion} />}
                {dir.workbench?.unavailable && (
                  <div className="offline" role="alert">
                    {tr('app.workbench.locationUnavailable')}
                  </div>
                )}
                {!online && (
                  <div className="offline" role="alert">
                    {feed.error ?? tr('app.sync')}
                  </div>
                )}
                <ProjectPage>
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
                </ProjectPage>
                <PluginPanel />
              </Dialogs>
            </div>
          </PluginWorkbench>
        )}
      </SettingsLauncher.Provider>
      {/* Every global shortcut mounts here, outside all project and tree providers.
          The independent stack keeps nested dialogs on that same boundary. */}
      {settings && settings.grant === dir.global?.grant && (
        <GlobalSettingsContext.Provider value={global}>
          <Dialogs onDismiss={() => configure(undefined)}>
            <Settings initial={settings.route} />
          </Dialogs>
        </GlobalSettingsContext.Provider>
      )}
      {target && panel && (
        <ProjectSettingsContext.Provider
          key={JSON.stringify([target.id, target.root, target.grant])}
          value={{ space: target, online, refresh: feed.refresh }}
        >
          <Dialogs onDismiss={() => showPanel(undefined)}>
            <ProjectSettings initial={panel.initial} />
          </Dialogs>
        </ProjectSettingsContext.Provider>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
          <Icon label={tr('common.closeNotice')} onClick={() => say('')}>
            <X />
          </Icon>
        </div>
      )}
    </LocaleProvider>
  )
}
function Welcome({ error }: { error?: string }) {
  const { space, online, left, setLeft, projectSettings } = useSite()
  const { available: settings, show } = useSettingsLauncher()
  const { open } = useDialogs()
  const tr = useT()
  const configured = space.connections.some((m) => m.available)
  return (
    <main className="welcome">
      <Icon label={tr('app.welcome.nav')} className="welcome-nav" onClick={() => setLeft(!left)}>
        <PanelLeft />
      </Icon>
      <section>
        <img src="/icon.svg" width="44" height="44" alt="" />
        <h1>
          {!space.trusted
            ? tr('error.untrusted_workspace')
            : configured
              ? tr('app.welcome.start')
              : tr('app.welcome.connectModel')}
        </h1>
        <div className="welcome-project row">
          <span className="row muted cut" title={space.root}>
            <Folder />
            <span className="cut">{space.label ?? lastName(space.directory)}</span>
          </span>
          {space.trusted && <Access />}
        </div>
        <ApprovalNotice />
        {error && (
          <p className="negative" role="alert">
            {error}
          </p>
        )}
        {!space.trusted ? (
          <p>{tr('models.settings.restricted')}</p>
        ) : configured ? (
          <QuickStart key={space.id} />
        ) : (
          <>
            <p>
              {!settings
                ? tr('models.settings.restricted')
                : space.missingDefault
                  ? tr('app.welcome.missingDefault')
                  : space.connections.length
                    ? tr('app.welcome.needKey')
                    : tr('app.welcome.firstModel')}
            </p>
            <div className="row wrap welcome-actions">
              {settings && (
                <button
                  className="primary"
                  type="button"
                  disabled={!online}
                  onClick={() => show('models')}
                >
                  <Settings2 />
                  {tr('app.welcome.configure')}
                </button>
              )}
              {space.missingDefault && space.source === 'project' && (
                <button
                  type="button"
                  className="secondary"
                  disabled={!online}
                  onClick={() => projectSettings(space, 'models')}
                >
                  {tr('shell.model.adjustDefault')}
                </button>
              )}
              {!space.missingDefault && (
                <button
                  className="secondary"
                  type="button"
                  disabled={!online}
                  onClick={() => open(<CreateSession space={space} />)}
                >
                  <MessageSquarePlus />
                  {tr('app.welcome.blankSession')}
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
  const tr = useT()
  const layer = useStack()
  const { open } = layer
  const { navigation, mode: setMode, right: panel, tab } = usePlugins()
  const { mode } = navigation
  const right = navigation.right === 'relations'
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
          <Topbar mode={tab ? 'plugin' : mode} onMode={setMode} right={right} onRight={panel} />
          <ApprovalNotice />
          {error && (
            <div className="notice negative" role="alert">
              {error}
            </div>
          )}
          {s.storagePending && (
            <div className="notice" role="alert">
              {tr('app.tree.storagePending')}
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  request(space, base + '/reconcile', {}).then(refresh, (e) => notify(describe(e)))
                }
              >
                {tr('app.tree.reconcile')}
              </button>
            </div>
          )}
          {s.allowance && s.allowance.used >= s.allowance.limit && (
            <div className="notice">
              {tr('app.tree.allowance', { limit: s.allowance.limit })}
              <button
                type="button"
                className="secondary"
                disabled={!writable}
                onClick={() => open(<ControlDialog kind="grant" target={b} />)}
              >
                {tr('app.tree.grantMore')}
              </button>
            </div>
          )}
          <CompressionSync />
          <SessionView>
            <Conversation mode={mode} />
          </SessionView>
        </main>
        {right && <Relations close={() => panel(false)} />}
      </Dialogs>
    </TreeContext.Provider>
  )
}
