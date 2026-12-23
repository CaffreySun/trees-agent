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
import type { Snapshot } from '../protocol/index.ts'
import type { SessionInfo } from '../sdk/index.ts'
import { ControlDialog } from './Controls.tsx'
import { browserLogin, describe, request, sessionPath } from './client.ts'
import { SearchRecords } from './Dialogs.tsx'
import { useLoad } from './live.ts'
import { Access, CreateSession } from './Opening.tsx'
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
  if (site.directory.managed) return <ManagedOpen controls={site} />
  return (
    <Modal
      title="打开工作区"
      submit="信任并打开"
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
        项目目录
        <input
          data-focus
          required
          value={directory}
          onChange={(e) => set(e.target.value)}
          placeholder="输入本机项目的绝对路径"
        />
      </label>
      <p className="muted">
        仅打开可信项目。Agent 将读取项目指令和技能，{space.readOnly ? '只能读取' : '可以读写'}
        这里的文件，并把任务材料发送给你选择的模型。
        {space.allowShell
          ? '本服务允许执行系统命令，命令可能影响目录外的文件。'
          : '本服务没有启用系统命令。'}
      </p>
    </Modal>
  )
}
type Life = 'rename' | 'archive' | 'restore' | 'delete'
const titles = { rename: '重命名会话', archive: '归档会话', restore: '取消归档', delete: '删除会话' }
export function SessionChange({ kind, info }: { kind: Life; info: SessionInfo }) {
  const { space, go, session, online, refresh, notify, directory } = useSite()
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
      ? '确认永久删除'
      : kind === 'archive'
        ? busy
          ? '停止并归档'
          : '确认归档'
        : kind === 'restore'
          ? '恢复会话'
          : '保存'
  return (
    <Modal
      title={titles[kind]}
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
        if (kind === 'delete' && session === info.id) {
          const active = directory.folders.find((f) => f.space.id === space.id)?.active
          go(space.id, active?.find((other) => other.id !== info.id)?.id)
        }
        if (kind === 'restore') go(space.id, info.id)
        notify(
          {
            delete: '会话已删除',
            archive: '会话已归档',
            rename: '名称已更新',
            restore: '会话已恢复，已停止的任务仍保持暂停',
          }[kind],
        )
      }}
    >
      {kind === 'rename' ? (
        <label className="field">
          会话名称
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
            {impact.running.length} 个执行中 · {impact.waiting.length} 个等待中 · {impact.queued}{' '}
            条排队消息 · {impact.pending.length} 个分支有待处理工作
          </p>
        ))}
      {kind === 'delete' && (
        <p className="negative">
          将停止所有工作并永久删除整棵会话树、历史和队列。已修改的项目文件不会回滚。
        </p>
      )}
      {kind === 'archive' && (
        <p>
          {busy && '当前工作将被停止。已经执行的外部操作可能仍然生效。'}
          历史和消息队列保留，归档后只能查看。
        </p>
      )}
      {kind === 'restore' && <p>恢复后可以继续操作，之前停止的工作需要单独恢复。</p>}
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
        aria-label="关闭导航"
        type="button"
        tabIndex={-1}
        className="veil nav-veil"
        onClick={() => setLeft(false)}
      />
      <aside ref={drawer} tabIndex={-1} className="nav" aria-label="工作区导航">
        <div className="nav-head">
          <Mark />
          <span className="grow" />
          <Icon className="mobile-only" label="收起导航" onClick={() => setLeft(false)}>
            <PanelLeft />
          </Icon>
        </div>
        {children}
      </aside>
    </>
  )
}
export function Navigation() {
  const {
    space,
    directory,
    session,
    snapshot: s,
    branch,
    go,
    recent,
    online,
    setLeft,
    notify,
  } = useSite()
  const { open } = useDialogs()
  const [query, setQuery] = useState('')
  const [closed, toggle] = useState<string[]>([])
  const [archive, swap] = useState(false)
  const q = query.trim().toLowerCase()
  async function another() {
    const tab = window.open('about:blank', '_blank')
    if (!tab) {
      notify('请允许为本机工作台打开新窗口。')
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
          aria-label="查找会话"
          type="search"
          placeholder="查找会话"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <header className="row">
        <strong>{archive ? '已归档' : '工作区'}</strong>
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
              添加项目
            </button>
          ) : (
            <Icon disabled={!online} label="打开工作区" onClick={() => open(<OpenProject />)}>
              <FolderPlus />
            </Icon>
          ))}
      </header>
      <div className="nav-items">
        {directory.folders.map((f) => {
          const active = f.space.id === space.id
          const visible = !closed.includes(f.space.id) || !!q
          const items = (archive ? f.archive : f.active).filter((x) => x.name.toLowerCase().includes(q))
          const branches =
            s && active
              ? [...s.branches].sort((a, b) => {
                  const order = recent[session] ?? []
                  return (order.indexOf(a.id) + 1 || 999) - (order.indexOf(b.id) + 1 || 999)
                })
              : []
          return (
            <section key={f.space.id}>
              <div className={'project row' + (active ? ' here' : '')}>
                <Icon
                  label={(visible ? '折叠' : '展开') + (f.space.label ?? lastName(f.space.directory))}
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
                    label="新建会话"
                    disabled={!online}
                    onClick={() => open(<CreateSession space={f.space} />)}
                  >
                    <Plus />
                  </Icon>
                )}
              </div>
              {visible && (
                <>
                  {items.map((item) => {
                    const chosen = item.id === session && active
                    const expanded = chosen && branches.length > 1
                    return (
                      <div key={item.id} className="nav-session">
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
                        {expanded && (
                          <div className="nav-branches">
                            {branches.slice(0, 10).map((b) => (
                              <button
                                type="button"
                                key={b.id}
                                aria-label={lookup(s as Snapshot, b.id)}
                                className={'branch-row' + (branch?.id === b.id ? ' selected' : '')}
                                onClick={() => go(f.space.id, session, b.id)}
                              >
                                <GitBranch />
                                <span className="cut">{lookup(s as Snapshot, b.id)}</span>
                                {b.state !== 'idle' && <Status branch={b} />}
                              </button>
                            ))}
                            {branches.length > 10 && <small>最近 10 条 · 全部见分支关系</small>}
                          </div>
                        )}
                      </div>
                    )
                  })}
                  {!items.length && (
                    <p className="empty-nav">{q ? '无匹配会话' : archive ? '暂无归档' : '暂无会话'}</p>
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
          {archive ? '返回会话' : '已归档'}
        </button>
        <span className="grow" />
        <Icon label="在新窗口打开" disabled={!online} onClick={another}>
          <SquareArrowOutUpRight />
        </Icon>
        <button type="button" onClick={() => open(<Settings />)}>
          <SettingsIcon />
          设置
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
  const { space, left, setLeft, online } = useSite()
  const { snapshot: s, branch: b, writable, inspect, edit } = useTree()
  const { open } = useDialogs()
  const info = s.info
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
        <Icon label="切换导航" onClick={() => setLeft(!left)}>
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
            label="会话操作"
            icon={
              <>
                <strong className="cut">{info.name}</strong>
                <ChevronDown />
              </>
            }
          >
            <button type="button" onClick={() => change('rename')} disabled={!online}>
              <PenLine />
              重命名会话
            </button>
            <button
              type="button"
              disabled={!online}
              onClick={() => change(info.archived ? 'restore' : 'archive')}
            >
              <Archive />
              {info.archived ? '取消归档' : '归档会话'}
            </button>
            {!info.archived && (
              <button
                type="button"
                disabled={!writable}
                onClick={() => open(<ControlDialog kind="pause" target={b} />)}
              >
                <Pause />
                停止全部分支
              </button>
            )}
            <button
              type="button"
              className="negative"
              disabled={!online}
              onClick={() => change('delete')}
            >
              <Trash2 />
              删除会话
            </button>
            {s.allowance && (
              <small>
                模型调用 {s.allowance.used} / {s.allowance.limit}
              </small>
            )}
          </Menu>
        </div>
        {info.archived && (
          <button type="button" className="chip" onClick={() => change('restore')}>
            已归档 · 恢复
          </button>
        )}
        <span className="grow" />
        <Access />
        <button aria-label="搜索记录" type="button" onClick={search}>
          <Search />
          <span>搜索记录</span>
          <kbd>⌘ K</kbd>
        </button>
        <button
          aria-label="分支关系"
          type="button"
          className={right ? 'selected' : ''}
          onClick={() => onRight(!right)}
        >
          <PanelRight />
          <span>分支关系</span>
        </button>
      </div>
      <div className="branch-head">
        <GitBranch className="accent" />
        <h1 className="cut" title={b.name}>
          {lookup(s, b.id)}
        </h1>
        <Status branch={b} />
        <Menu label="分支操作">
          {!info.archived && (
            <>
              <button
                type="button"
                disabled={!writable}
                onClick={() => open(<ControlDialog kind="rename" target={b} />)}
              >
                <PenLine />
                重命名分支
              </button>
              <button type="button" disabled={!writable} onClick={() => edit('blank')}>
                <Plus />
                新建分支
              </button>
              <button type="button" disabled={!writable || !b.tip.record} onClick={() => edit('fork')}>
                <GitFork />
                分叉
              </button>
              <button
                type="button"
                disabled={!writable || !b.tip.record}
                onClick={() => edit('replace')}
              >
                <Shrink />
                压缩
              </button>
              <button
                type="button"
                disabled={!writable || s.branches.length < 2}
                onClick={() => edit('direct')}
              >
                <Send />
                分支发消息
              </button>
              <button
                type="button"
                disabled={!writable || !b.tip.record || s.branches.length < 2}
                onClick={() => edit('sendSummary')}
              >
                <Send />
                发送摘要
              </button>
              <hr />
              {action(b, 'stop') && (
                <button
                  type="button"
                  disabled={!writable}
                  onClick={() => open(<ControlDialog kind="stop" target={b} />)}
                >
                  <Square />
                  停止分支
                </button>
              )}
            </>
          )}
          <button type="button" onClick={() => inspect({ kind: 'replacements', branch: b.id })}>
            <History />
            替换历史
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
          对话
        </button>
        <button
          className={'tab' + (mode === 'context' ? ' current' : '')}
          type="button"
          aria-pressed={mode === 'context'}
          onClick={() => onMode('context')}
        >
          <Layers />
          上下文
        </button>
      </div>
    </header>
  )
}
