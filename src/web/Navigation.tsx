import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  GitBranch,
  GitFork,
  History,
  Layers,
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
  Square,
  SquareArrowOutUpRight,
  Trash2,
} from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { sidebarBranchLimit } from '../policy/sidebar.ts'
import type { Snapshot } from '../protocol/index.ts'
import type { SessionInfo } from '../sdk/index.ts'
import { ControlDialog } from './Controls.tsx'
import { browserLogin, describe, request, sessionPath } from './client.ts'
import { SearchRecords } from './Dialogs.tsx'
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { Access, CreateSession } from './Opening.tsx'
import { PinButton, pinnedFirst } from './Pins.tsx'
import { OpenProject as ManagedOpen, ProjectBadge } from './Projects.tsx'
import { Settings } from './Settings.tsx'
import type { Impact, Space } from './types.ts'
import {
  action,
  Icon,
  Load,
  lastName,
  lookup,
  Mark,
  Menu,
  Modal,
  Status,
  useDialogs,
  useDrawer,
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
export function Navigation() {
  const { space, directory, session, snapshot: s, branch, go, online, setLeft, notify } = useSite()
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
          const active = f.space.id === space.id
          const visible = !closed.includes(f.space.id) || !!q
          const items = (archive ? f.archive : f.active).filter((x) => x.name.toLowerCase().includes(q))
          // Branches stay in creation order (newest first). Viewing or switching
          // branches must not move rows in the sidebar.
          const branches = s && active ? [...s.branches].reverse() : []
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
                {!archive && (
                  <Icon
                    label={tr('shell.session.new')}
                    disabled={!online}
                    onClick={() => open(<CreateSession space={f.space} />)}
                  >
                    <Plus />
                  </Icon>
                )}
              </div>
              {visible && (
                <>
                  {pinnedFirst(items, (item) => !!item.pinned).map((item) => {
                    const chosen = item.id === session && active
                    const expanded = chosen && branches.length > 1
                    return (
                      <div key={item.id} className="nav-session">
                        <div className="nav-entry">
                          <button
                            type="button"
                            aria-label={item.name}
                            className={
                              'session-row' +
                              (chosen ? ' here' : '') +
                              (chosen && !expanded ? ' selected' : '')
                            }
                            onClick={() => go(f.space.id, item.id)}
                          >
                            {expanded ? <ChevronDown /> : <span className="ring" />}
                            <span className="cut">{item.name}</span>
                          </button>
                          <PinButton space={f.space} item={item} />
                        </div>
                        {expanded && (
                          <div className="nav-branches">
                            {pinnedFirst(branches, (b) => !!item.pinnedBranches?.includes(b.id))
                              .slice(0, sidebarBranchLimit)
                              .map((b) => (
                                <div key={b.id} className="nav-entry">
                                  <button
                                    type="button"
                                    aria-label={lookup(s as Snapshot, b.id)}
                                    className={'branch-row' + (branch?.id === b.id ? ' selected' : '')}
                                    onClick={() => go(f.space.id, session, b.id)}
                                  >
                                    <GitBranch />
                                    <span className="cut">{lookup(s as Snapshot, b.id)}</span>
                                    {b.state !== 'idle' && <Status branch={b} />}
                                  </button>
                                  <PinButton
                                    space={f.space}
                                    item={item}
                                    branch={{ id: b.id, name: lookup(s as Snapshot, b.id) }}
                                  />
                                </div>
                              ))}
                            {branches.length > sidebarBranchLimit && (
                              <small>{tr('shell.nav.branchLimit')}</small>
                            )}
                          </div>
                        )}
                      </div>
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
        <button type="button" onClick={() => open(<Settings />)}>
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
  mode: 'chat' | 'context'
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
      </div>
    </header>
  )
}
