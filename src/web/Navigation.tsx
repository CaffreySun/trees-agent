import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Clock,
  Folder,
  FolderPlus,
  GitBranch,
  GitFork,
  History,
  Layers,
  LoaderCircle,
  MessageSquareText,
  PanelLeft,
  PanelRight,
  Pause,
  PenLine,
  Plus,
  Search,
  Send,
  Settings as SettingsIcon,
  Shrink,
  SlidersHorizontal,
  Square,
  SquareArrowOutUpRight,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { memo, type ReactNode, useEffect, useState } from 'react'
import type { BranchSummary } from '../core/branches.ts'
import { sidebarBranchLimit } from '../policy/sidebar.ts'
import type { SessionInfo } from '../sdk/index.ts'
import { ControlDialog } from './Controls.tsx'
import { browserLogin, describe, request, sessionPath } from './client.ts'
import { SearchRecords } from './Dialogs.tsx'
import { type Translator, useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { Access, CreateSession } from './Opening.tsx'
import { PinButton, pinnedFirst } from './Pins.tsx'
import { OpenProject as ManagedOpen, ProjectBadge } from './Projects.tsx'
import { usePlugins } from './plugins/context.ts'
import { RowPlugins } from './plugins/Rows.tsx'
import { HeaderActions, PluginTabs, ProjectMenu } from './plugins/Surfaces.tsx'
import type { Impact, LocalFolder, Space } from './types.ts'
import {
  action,
  Icon,
  Load,
  lastName,
  lookup,
  Mark,
  Menu,
  Modal,
  type Site,
  Status,
  useDialogs,
  useDrawer,
  useSettingsLauncher,
  useSite,
  useTree,
} from './ui.tsx'

function OpenProject() {
  const site = useSite()
  const { go, space, refresh, online } = site
  const [directory, set] = useState('')
  const tr = useT()
  if (site.directory.managed) return <ManagedOpen controls={site} />
  const access = space.readOnly
    ? tr('shell.openProject.access.readOnly')
    : tr('shell.openProject.access.readWrite')
  const commands = space.allowShell
    ? tr('shell.openProject.commandsOn')
    : tr('shell.openProject.commandsOff')
  return (
    <Modal
      title={tr('shell.openProject.title')}
      submit={tr('shell.openProject.submit')}
      disabled={!directory.trim() || !online}
      onSubmit={async () => {
        const target = await request<Space>('', '/workspaces', {
          directory: directory.trim(),
          confirmed: true,
        })
        refresh()
        go(target.id)
      }}
    >
      <label className="field">
        {tr('shell.openProject.directory')}
        <input
          data-focus
          required
          value={directory}
          onChange={(e) => set(e.target.value)}
          placeholder={tr('shell.openProject.directoryPlaceholder')}
        />
      </label>
      <p className="muted">{tr('shell.openProject.notice', { access, commands })}</p>
    </Modal>
  )
}
type Life = 'rename' | 'archive' | 'restore' | 'delete'
const titles = {
  rename: 'shell.session.rename',
  archive: 'shell.session.archive',
  restore: 'shell.session.restore',
  delete: 'shell.session.delete',
} as const
const notices = {
  delete: 'shell.session.notify.delete',
  archive: 'shell.session.notify.archive',
  rename: 'shell.session.notify.rename',
  restore: 'shell.session.notify.restore',
} as const
export function SessionChange({ kind, info }: { kind: Life; info: SessionInfo }) {
  const { space, go, afterDelete, online, refresh, notify } = useSite()
  const tr = useT()
  const [name, set] = useState(info.name)
  const [op] = useState(() => crypto.randomUUID())
  const base = sessionPath(info.id)
  const needs = kind === 'delete' || kind === 'archive'
  const { value: impact, error } = useLoad<Impact & SessionInfo>(
    needs ? base + kind : undefined,
    (signal) => request(space.id, base + '/impact?action=' + kind, undefined, signal),
  )
  const busy =
    impact && impact.running.length + impact.queued + impact.waiting.length + impact.pending.length > 0
  const label =
    kind === 'delete'
      ? tr('shell.session.submit.delete')
      : kind === 'archive'
        ? busy
          ? tr('shell.session.submit.archiveBusy')
          : tr('shell.session.submit.archive')
        : kind === 'restore'
          ? tr('shell.session.submit.restore')
          : tr('shell.session.submit.save')
  return (
    <Modal
      title={tr(titles[kind])}
      submit={label}
      disabled={!online || !!(needs && !impact) || !name.trim()}
      danger={kind === 'delete'}
      onSubmit={async () => {
        const data = {
          kind,
          id: info.id,
          revision: impact?.revision ?? info.revision,
          operationId: op,
          guard: impact?.guard,
          ...(kind === 'delete' ? { confirmed: true } : {}),
          ...(kind === 'rename' ? { name: name.trim() } : {}),
        }
        await request(space, base + '/lifecycle', data)
        refresh()
        if (kind === 'delete') afterDelete(info.id)
        if (kind === 'restore') go(space.id, info.id)
        notify(tr(notices[kind]))
      }}
    >
      {kind === 'rename' ? (
        <label className="field">
          {tr('shell.session.name')}
          <input
            data-focus
            required
            maxLength={200}
            value={name}
            onChange={(e) => set(e.target.value)}
          />
        </label>
      ) : (
        <h3>{impact?.name ?? info.name}</h3>
      )}
      {needs &&
        (!impact ? (
          <Load error={error} />
        ) : (
          <p className="muted">
            {tr('shell.session.impact', {
              running: impact.running.length,
              waiting: impact.waiting.length,
              queued: impact.queued,
              pending: impact.pending.length,
            })}
          </p>
        ))}
      {kind === 'delete' && <p className="negative">{tr('shell.session.deleteWarning')}</p>}
      {kind === 'archive' && (
        <p>
          {busy && tr('shell.session.archive.busyWarning')}
          {tr('shell.session.archive.note')}
        </p>
      )}
      {kind === 'restore' && <p>{tr('shell.session.restore.note')}</p>}
    </Modal>
  )
}
export function Sidebar({
  setLeft,
  children,
}: {
  setLeft: (show: boolean) => void
  children: ReactNode
}) {
  const drawer = useDrawer(899)
  const tr = useT()
  useEffect(() => {
    function esc(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]') && innerWidth < 900)
        setLeft(false)
    }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [setLeft])
  return (
    <>
      <button
        aria-label={tr('shell.nav.close')}
        type="button"
        tabIndex={-1}
        className="veil nav-veil"
        onClick={() => setLeft(false)}
      />
      <aside ref={drawer} tabIndex={-1} className="nav" aria-label={tr('shell.nav.label')}>
        <div className="nav-head">
          <Mark />
          <span className="grow" />
          <Icon
            className="mobile-only"
            label={tr('shell.nav.collapseDrawer')}
            onClick={() => setLeft(false)}
          >
            <PanelLeft />
          </Icon>
        </div>
        {children}
      </aside>
    </>
  )
}
// Keep explicit choices above the dialog key and the mobile drawer. Only the
// complete directory (including archived sessions) can tell us what was deleted.
export function useSessionExpansion(folders?: LocalFolder[]) {
  const [opened, setOpened] = useState(() => new Set<string>())
  useEffect(() => {
    if (!folders) return
    setOpened((old) => {
      if (!old.size) return old
      const keep = new Set<string>()
      for (const f of folders)
        for (const item of [...f.active, ...f.archive]) {
          const key = f.space.id + '/' + item.id
          if (old.has(key)) keep.add(key)
        }
      return keep.size === old.size ? old : keep
    })
  }, [folders])
  return { opened, setOpened }
}

type Expansion = ReturnType<typeof useSessionExpansion>

function activity(tr: Translator, source: BranchSummary[] | BranchSummary) {
  const session = Array.isArray(source)
  let running = 0,
    waiting = 0,
    attention = 0
  for (const b of session ? source : [source]) {
    if (b.state === 'running') running++
    else if (b.state === 'waiting' || b.pending) waiting++
    if (b.attention) attention++
  }
  const labels = []
  if (running)
    labels.push(session ? tr('shell.nav.running', { count: running }) : tr('common.status.running'))
  if (waiting)
    labels.push(session ? tr('shell.nav.waiting', { count: waiting }) : tr('shell.nav.branchWaiting'))
  if (attention)
    labels.push(
      session ? tr('shell.nav.attention', { count: attention }) : tr('shell.nav.branchAttention'),
    )
  const label = labels.length
    ? labels.reduce((left, right) => tr('common.format.join', { left, right }))
    : undefined
  return { running, waiting, attention, label }
}

function Activity({ running, waiting, attention, label }: ReturnType<typeof activity>) {
  if (!label) return null
  return (
    <span className="nav-activity" role="img" aria-label={label} title={label}>
      {running ? <LoaderCircle className="spin" /> : waiting ? <Clock /> : null}
      {attention > 0 && <TriangleAlert className="warning" />}
    </span>
  )
}

// Streaming the current conversation does not change the directory rows.
const SessionItem = memo(function SessionItem({
  item,
  space,
  chosen,
  selected,
  manual,
  setOpened,
  go,
}: {
  item: SessionInfo
  space: Space
  chosen: boolean
  selected?: string
  manual: boolean
  setOpened: Expansion['setOpened']
  go: Site['go']
}) {
  const tr = useT()
  const [collapsed, setCollapsed] = useState(false)
  const workspace = space.id
  const branches = item.branches ?? []
  const multiple = branches.length > 1
  const expanded = multiple && (chosen ? !collapsed : manual)
  const label = tr(expanded ? 'shell.nav.collapseSession' : 'shell.nav.expandSession', {
    name: item.name,
  })
  const status = activity(tr, branches)
  function toggle() {
    if (chosen) setCollapsed(expanded)
    setOpened((old) => {
      const next = new Set(old)
      const key = workspace + '/' + item.id
      if (expanded) next.delete(key)
      else next.add(key)
      return next
    })
  }
  return (
    <div className="nav-session">
      <div className="nav-entry session-line">
        {multiple ? (
          <button
            type="button"
            className="session-toggle"
            aria-label={label}
            title={label}
            aria-expanded={expanded}
            onClick={toggle}
          >
            {expanded ? <ChevronDown /> : <ChevronRight />}
          </button>
        ) : (
          <span className="ring" />
        )}
        <button
          type="button"
          aria-label={item.name}
          title={status.label}
          aria-description={status.label}
          className={'session-row' + (chosen ? ' here' : '') + (chosen && !expanded ? ' selected' : '')}
          onClick={() => go(workspace, item.id)}
        >
          <span className="cut">{item.name}</span>
          <Activity {...status} />
        </button>
        <RowPlugins space={space} item={item} />
        <PinButton space={space} item={item} />
      </div>
      {expanded && (
        <div className="nav-branches">
          {pinnedFirst([...branches].reverse(), (b) => !!item.pinnedBranches?.includes(b.id))
            .slice(0, sidebarBranchLimit)
            .map((b) => {
              const name = lookup({ branches }, b.id)
              const state = activity(tr, b)
              return (
                <div className="nav-entry" key={b.id}>
                  <button
                    type="button"
                    aria-label={name}
                    title={state.label}
                    aria-description={state.label}
                    className={'branch-row' + (selected === b.id ? ' selected' : '')}
                    onClick={() => go(workspace, item.id, b.id)}
                  >
                    <GitBranch />
                    <span className="cut">{name}</span>
                    <Activity {...state} />
                  </button>
                  <RowPlugins space={space} item={item} branch={b.id} />
                  <PinButton space={space} item={item} branch={{ id: b.id, name }} />
                </div>
              )
            })}
          {branches.length > sidebarBranchLimit && <small>{tr('shell.nav.branchLimit')}</small>}
        </div>
      )}
    </div>
  )
})

export function Navigation({ expansion }: { expansion: Expansion }) {
  const { page } = usePlugins()
  const { show } = useSettingsLauncher()
  const { space, directory, session, branch, go, online, setLeft, notify, projectSettings } = useSite()
  const { open } = useDialogs()
  const tr = useT()
  const [query, setQuery] = useState('')
  const [closed, toggle] = useState<string[]>([])
  const [archive, swap] = useState(false)
  const q = query.trim().toLowerCase()
  async function another() {
    const tab = window.open('about:blank', '_blank')
    if (!tab) {
      notify(tr('shell.nav.popupBlocked'))
      return
    }
    try {
      tab.opener = null
      const target = browserLogin()
        ? new URL('/', location.origin)
        : new URL((await request<{ url: string }>('', '/tickets', {})).url)
      target.searchParams.set('space', space.id)
      if (session) {
        target.searchParams.set('session', session)
        if (branch) target.searchParams.set('branch', branch.id)
      }
      tab.location.replace(target.href)
    } catch (e) {
      tab.close()
      notify(describe(e))
    }
  }
  return (
    <Sidebar setLeft={setLeft}>
      <label className="filter">
        <Search />
        <input
          aria-label={tr('shell.nav.search')}
          type="search"
          placeholder={tr('shell.nav.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <header className="row">
        <strong>{archive ? tr('shell.nav.archived') : tr('shell.nav.workspace')}</strong>
        <span className="grow" />
        {space.canOpen &&
          (directory.managed ? (
            <button
              type="button"
              className="add-project"
              disabled={!online}
              onClick={() => open(<OpenProject />)}
            >
              <FolderPlus />
              {tr('shell.nav.addProject')}
            </button>
          ) : (
            <Icon
              disabled={!online}
              label={tr('shell.openProject.title')}
              onClick={() => open(<OpenProject />)}
            >
              <FolderPlus />
            </Icon>
          ))}
      </header>
      <div className="nav-items">
        {directory.folders.map((f) => {
          const active = f.space.id === (page?.space.id ?? space.id)
          const visible = !closed.includes(f.space.id) || !!q
          const items = (archive ? f.archive : f.active).filter((x) => x.name.toLowerCase().includes(q))
          return (
            <section key={f.space.id}>
              <div className={'project row' + (active ? ' here' : '')}>
                <Icon
                  label={tr(visible ? 'shell.nav.collapse' : 'shell.nav.expand', {
                    name: f.space.label ?? lastName(f.space.directory),
                  })}
                  onClick={() =>
                    toggle((old) =>
                      visible ? [...old, f.space.id] : old.filter((x) => x !== f.space.id),
                    )
                  }
                >
                  {visible ? <ChevronDown /> : <ChevronRight />}
                </Icon>
                <button
                  className="grow"
                  type="button"
                  aria-label={f.space.label ?? lastName(f.space.directory)}
                  title={f.space.root}
                  onClick={() => go(f.space.id, items[0]?.id)}
                >
                  <Folder />
                  <strong className="cut">{f.space.label ?? lastName(f.space.directory)}</strong>
                </button>
                <ProjectBadge target={f.space} />
                <ProjectMenu space={f.space} />
                <Icon
                  className="project-settings"
                  label={tr('models.settings.project.open', {
                    name: f.space.label ?? lastName(f.space.root),
                  })}
                  onClick={() => projectSettings(f.space)}
                >
                  <SlidersHorizontal />
                </Icon>
                {!archive && (
                  <Icon
                    label={tr('shell.session.new')}
                    disabled={!online || !f.space.trusted}
                    onClick={() => open(<CreateSession space={f.space} />)}
                  >
                    <Plus />
                  </Icon>
                )}
              </div>
              {visible && (
                <>
                  {pinnedFirst(items, (item) => !!item.pinned).map((item) => {
                    const chosen = item.id === session && active && !page
                    return (
                      <SessionItem
                        key={item.id}
                        item={item}
                        space={f.space}
                        chosen={chosen}
                        selected={chosen ? branch?.id : undefined}
                        manual={expansion.opened.has(f.space.id + '/' + item.id)}
                        setOpened={expansion.setOpened}
                        go={go}
                      />
                    )
                  })}
                  {!items.length && (
                    <p className="empty-nav">
                      {q
                        ? tr('shell.nav.noMatch')
                        : archive
                          ? tr('shell.nav.emptyArchived')
                          : tr('shell.nav.empty')}
                    </p>
                  )}
                </>
              )}
            </section>
          )
        })}
      </div>
      <div className="nav-foot">
        <button type="button" className={archive ? 'selected' : ''} onClick={() => swap(!archive)}>
          {archive ? <ArchiveRestore /> : <Archive />}
          {archive ? tr('shell.nav.backToSessions') : tr('shell.nav.archived')}
        </button>
        <span className="grow" />
        <Icon label={tr('shell.nav.newWindow')} disabled={!online} onClick={another}>
          <SquareArrowOutUpRight />
        </Icon>
        <button type="button" onClick={() => show()}>
          <SettingsIcon />
          {tr('shell.nav.settings')}
        </button>
      </div>
    </Sidebar>
  )
}

export function Topbar({
  mode,
  onMode,
  right,
  onRight,
}: {
  mode: 'chat' | 'context' | 'plugin'
  onMode: (x: 'chat' | 'context') => void
  right: boolean
  onRight: (v: boolean) => void
}) {
  const { space, left, setLeft, online, directory } = useSite()
  const { snapshot: s, branch: b, writable, inspect, edit } = useTree()
  const { open } = useDialogs()
  const tr = useT()
  const info = s.info
  const folder = directory.folders.find((f) => f.space.id === space.id)
  const listed = (info.archived ? folder?.archive : folder?.active)?.find((x) => x.id === info.id)
  const change = (kind: Life) => open(<SessionChange kind={kind} info={info} />)
  function search() {
    open(<SearchRecords />)
  }
  useEffect(() => {
    function find(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        open(<SearchRecords />)
      }
    }
    document.addEventListener('keydown', find)
    return () => document.removeEventListener('keydown', find)
  }, [open])
  return (
    <header className="top">
      <div className="top-line">
        <Icon label={tr('app.welcome.nav')} onClick={() => setLeft(!left)}>
          <PanelLeft />
        </Icon>
        <span className="crumb muted">
          <Folder />
          <span className="cut" title={space.root}>
            {space.label ?? lastName(space.directory)}
          </span>
          <i>/</i>
        </span>
        <div className="session-menu">
          <Menu
            label={tr('shell.topbar.sessionMenu')}
            icon={
              <>
                <strong className="cut">{info.name}</strong>
                <ChevronDown />
              </>
            }
          >
            <button type="button" onClick={() => change('rename')} disabled={!online}>
              <PenLine />
              {tr('shell.session.rename')}
            </button>
            <button
              type="button"
              disabled={!online}
              onClick={() => change(info.archived ? 'restore' : 'archive')}
            >
              <Archive />
              {info.archived ? tr('shell.session.restore') : tr('shell.session.archive')}
            </button>
            {!info.archived && (
              <button
                type="button"
                disabled={!writable}
                onClick={() => open(<ControlDialog kind="pause" target={b} />)}
              >
                <Pause />
                {tr('shell.topbar.stopAll')}
              </button>
            )}
            <button
              type="button"
              className="negative"
              disabled={!online}
              onClick={() => change('delete')}
            >
              <Trash2 />
              {tr('shell.session.delete')}
            </button>
            {s.allowance && (
              <small>
                {tr('shell.topbar.allowance', { used: s.allowance.used, limit: s.allowance.limit })}
              </small>
            )}
          </Menu>
        </div>
        {info.archived && (
          <button type="button" className="chip" onClick={() => change('restore')}>
            {tr('shell.topbar.archivedRestore')}
          </button>
        )}
        <span className="grow" />
        <Access />
        <HeaderActions />
        <button aria-label={tr('shell.topbar.search')} type="button" onClick={search}>
          <Search />
          <span>{tr('shell.topbar.search')}</span>
          <kbd>⌘ K</kbd>
        </button>
        <button
          aria-label={tr('shell.relations.title')}
          type="button"
          className={right ? 'selected' : ''}
          onClick={() => onRight(!right)}
        >
          <PanelRight />
          <span>{tr('shell.relations.title')}</span>
        </button>
      </div>
      <div className="branch-head">
        <GitBranch className="accent" />
        <h1 className="cut" title={b.name}>
          {lookup(s, b.id)}
        </h1>
        <Status branch={b} />
        <Menu label={tr('shell.topbar.branchMenu')}>
          {listed && s.branches.length > sidebarBranchLimit && (
            <PinButton space={space} item={listed} branch={{ id: b.id, name: lookup(s, b.id) }} menu />
          )}
          {!info.archived && (
            <>
              <button
                type="button"
                disabled={!writable}
                onClick={() => open(<ControlDialog kind="rename" target={b} />)}
              >
                <PenLine />
                {tr('shell.action.renameBranch')}
              </button>
              <button type="button" disabled={!writable} onClick={() => edit('blank')}>
                <Plus />
                {tr('shell.action.newBranch')}
              </button>
              <button type="button" disabled={!writable || !b.tip.record} onClick={() => edit('fork')}>
                <GitFork />
                {tr('shell.action.fork')}
              </button>
              <button
                type="button"
                disabled={!writable || !b.tip.record}
                onClick={() => edit('replace')}
              >
                <Shrink />
                {tr('shell.action.compress')}
              </button>
              <button
                type="button"
                disabled={!writable || s.branches.length < 2}
                onClick={() => edit('direct')}
              >
                <Send />
                {tr('shell.action.sendToBranch')}
              </button>
              <button
                type="button"
                disabled={!writable || !b.tip.record || s.branches.length < 2}
                onClick={() => edit('sendSummary')}
              >
                <Send />
                {tr('shell.action.sendSummary')}
              </button>
              <hr />
              {action(b, 'stop') && (
                <button
                  type="button"
                  disabled={!writable}
                  onClick={() => open(<ControlDialog kind="stop" target={b} />)}
                >
                  <Square />
                  {tr('shell.action.stopBranch')}
                </button>
              )}
            </>
          )}
          <button type="button" onClick={() => inspect({ kind: 'replacements', branch: b.id })}>
            <History />
            {tr('shell.action.replacements')}
          </button>
        </Menu>
        <span className="grow" />
        <button
          className={'tab' + (mode === 'chat' ? ' current' : '')}
          type="button"
          aria-pressed={mode === 'chat'}
          onClick={() => onMode('chat')}
        >
          <MessageSquareText />
          {tr('shell.action.chat')}
        </button>
        <button
          className={'tab' + (mode === 'context' ? ' current' : '')}
          type="button"
          aria-pressed={mode === 'context'}
          onClick={() => onMode('context')}
        >
          <Layers />
          {tr('shell.action.context')}
        </button>
        <PluginTabs />
      </div>
    </header>
  )
}
