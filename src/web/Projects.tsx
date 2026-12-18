import { Clock3, Folder, FolderOpen, LockKeyhole, ShieldCheck, Terminal, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { PendingCommand } from '../policy/project-access.ts'
import { describe, request } from './client.ts'
import { useLoad } from './live.ts'
import { projectLabels } from './state/projects.ts'
import type { Space } from './types.ts'
import { Icon, lastName, Modal, type Site, useDialogs, useSite } from './ui.tsx'

export type ProjectControls = Pick<Site, 'directory' | 'go' | 'online' | 'refresh'>
type Preview = { directory: string; identity: string; reuse?: string }
function inspect(directory: string) {
  return request<Preview>('', '/workspaces/inspect', { directory })
}
export async function reopenTrusted({ refresh, go }: ProjectControls, target: Preview) {
  if (!target.reuse) return false
  const added = await request<Space>('', '/workspaces', { ...target, confirmed: true })
  refresh()
  go(added.id)
  return true
}
export function LastProject({ controls, path }: { controls: ProjectControls; path: string }) {
  const { open } = useDialogs()
  const [error, fail] = useState('')
  const [pending, setPending] = useState(false)
  async function reopen() {
    setPending(true)
    fail('')
    try {
      const target = await inspect(path)
      if (!(await reopenTrusted(controls, target)))
        open(<OpenProject controls={controls} initial={target} />)
    } catch (e) {
      fail(describe(e))
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <span className="row muted">
        <Clock3 />
        上次打开
      </span>
      <h1>{lastName(path)}</h1>
      <span className="path muted">{path}</span>
      <button type="button" className="primary" disabled={!controls.online || pending} onClick={reopen}>
        <FolderOpen />
        打开项目
      </button>
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </>
  )
}
export function Recent({
  controls,
  choose,
}: {
  controls: ProjectControls
  choose: (target: Preview) => void | Promise<void>
}) {
  const { directory, online, refresh } = controls
  const [hidden, hide] = useState<string[]>([]),
    [error, fail] = useState(''),
    [pending, setPending] = useState(false)
  const { open } = useDialogs()
  const paths = directory.recent.filter((path) => !hidden.includes(path))
  const labels = projectLabels(paths)
  return (
    <>
      {directory.unavailable.map((item) => (
        <div key={item.id} className="row wrap">
          <span className="muted path grow">目录不可用 · {item.directory}</span>
          {!directory.single && (
            <button
              type="button"
              className="secondary"
              disabled={!online}
              onClick={() => open(<CloseProject target={item} refresh={refresh} />)}
            >
              关闭项目
            </button>
          )}
        </div>
      ))}
      {directory.recentUnavailable && (
        <p className="muted">
          无法读取或更新最近记录，信任变更可能未保存。请检查数据目录中的 recent.json。
        </p>
      )}
      {paths.length > 0 && (
        <div className="recent-projects">
          <h3 className="row">
            <Clock3 />
            最近打开
          </h3>
          {paths.map((path, i) => (
            <div className="row" key={path}>
              <button
                type="button"
                className="grow"
                disabled={!online || pending}
                aria-label={'重新打开 ' + labels[i]}
                title={path}
                onClick={async () => {
                  fail('')
                  setPending(true)
                  try {
                    await choose(await inspect(path))
                  } catch (e) {
                    fail(describe(e))
                  } finally {
                    setPending(false)
                  }
                }}
              >
                <Folder />
                <span className="cut">
                  <strong>{labels[i]}</strong>
                  <small className="cut">{path}</small>
                </span>
              </button>
              <Icon
                label={'移除最近记录 ' + labels[i]}
                disabled={!online || pending}
                onClick={async () => {
                  try {
                    await request('', '/workspaces/forget', { directory: path, confirmed: true })
                    hide((old) => [...old, path])
                    refresh()
                  } catch (e) {
                    fail(describe(e))
                  }
                }}
              >
                <X />
              </Icon>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </>
  )
}
export function OpenProject({ controls, initial }: { controls: ProjectControls; initial?: Preview }) {
  const [path, set] = useState(initial?.directory ?? '')
  const [target, choose] = useState<Preview | undefined>(initial)
  const [selecting, select] = useState(false)
  const [pickerError, fail] = useState('')
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  const { go, refresh, online, directory } = controls
  const { close } = useDialogs()
  const current = directory.folders.find((f) => f.space.root === target?.directory)
  async function selected(preview: Preview) {
    if (await reopenTrusted(controls, preview)) close()
    else choose(preview)
  }
  async function pick() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    select(true)
    fail('')
    try {
      const result = await request<{ target: Preview | null }>(
        '',
        '/workspaces/choose',
        { confirmed: true },
        controller.signal,
      )
      if (result.target && !controller.signal.aborted) await selected(result.target)
    } catch (error) {
      if (!controller.signal.aborted) fail(describe(error))
    } finally {
      pending.current = undefined
      select(false)
    }
  }
  return (
    <Modal
      key={target ? 'confirm' : 'add'}
      title={target ? (current ? '切换项目' : '是否信任此项目？') : '添加项目'}
      submit={target ? (current ? '切换到项目' : '信任并打开') : '核对目录'}
      back={target && !current ? '不信任' : '取消'}
      disabled={!online || selecting || (!target && !path.trim())}
      onSubmit={async () => {
        if (!target) {
          fail('')
          const preview = await inspect(path)
          if (await reopenTrusted(controls, preview)) return
          choose(preview)
          return false
        }
        const added = await request<Space>(current?.space ?? '', '/workspaces', {
          ...target,
          confirmed: true,
          trust: current ? undefined : 'remember',
        })
        refresh()
        go(added.id, current?.active[0]?.id)
      }}
    >
      {target ? (
        <>
          <div className="project-target">
            <strong className="row">
              <Folder />
              {lastName(target.directory)}
            </strong>
            <p className="path">{target.directory}</p>
            <button
              type="button"
              onClick={() => {
                set(target.directory)
                choose(undefined)
              }}
            >
              更改目录
            </button>
          </div>
          {current ? (
            <p>
              项目已打开，将保留现有权限。{current.space.readOnly ? '只读' : '允许写入'} ·{' '}
              {commandLabel(current.space)}
            </p>
          ) : (
            <>
              <strong className="row">
                <ShieldCheck />
                读写项目文件 · 直接执行命令
              </strong>
              <p>
                信任后，Agent
                可直接修改文件、运行本机命令。命令使用你的系统权限，能访问项目外的文件和网络。
              </p>
              <p>将记住此目录的信任选择。下次打开无需再次确认。</p>
              <p className="muted">所有已配对窗口均可访问。发送任务时，项目内容可能发给所选模型。</p>
            </>
          )}
        </>
      ) : (
        <>
          {directory.canChooseDirectory && (
            <button
              className="secondary pick-project"
              type="button"
              disabled={!online || selecting}
              onClick={pick}
            >
              <FolderOpen />
              {selecting ? '等待系统选择…' : '选择文件夹'}
            </button>
          )}
          {pickerError && (
            <p role="alert" className="negative">
              {pickerError}
            </p>
          )}
          <label className="field">
            项目目录
            <input
              data-focus
              required
              disabled={selecting}
              value={path}
              onChange={(e) => set(e.target.value)}
              placeholder="例如 ~/Projects/demo"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="muted">
            输入本机文件夹的绝对路径，或用 <code>~/</code> 表示主目录。已信任的项目会直接打开。
          </p>
          <Recent controls={{ ...controls, online: online && !selecting }} choose={selected} />
        </>
      )}
    </Modal>
  )
}
function CloseProject({
  target,
  refresh,
}: {
  target: { id: string; directory: string; grant?: string }
  refresh: () => void
}) {
  return (
    <Modal
      title="关闭项目"
      danger
      submit="确认关闭项目"
      onSubmit={async () => {
        await request(target, '/workspaces/close', { confirmed: true })
        refresh()
      }}
    >
      <p className="path">{target.directory}</p>
      <p>所有窗口都会关闭这个项目。正在进行的任务会中断，已经发生的修改不会撤回。</p>
      <p className="muted">会话仍保留在本机。其他项目可以继续工作。</p>
    </Modal>
  )
}
function ChangeAccess({ target, mode }: { target: Space; mode: 'read' | 'write' }) {
  const { online, refresh, directory, notify } = useSite()
  const increase = mode === 'write' && target.readOnly
  const action = increase ? '允许写入' : mode === 'read' ? '改为只读' : '关闭命令'
  return (
    <Modal
      title={action}
      submit={'确认' + action}
      disabled={!online || !directory.folders.some((f) => f.space.grant === target.grant)}
      onSubmit={async () => {
        await request(target, '/workspaces/access', { access: mode, confirmed: true })
        refresh()
        notify(
          (target.label ?? lastName(target.root)) +
            (mode === 'read' ? ' 已改为只读' : ' 已允许项目写入，命令关闭'),
        )
      }}
    >
      <p className="path">{target.root}</p>
      {increase ? (
        <p>该项目的所有会话和分支都能在项目目录内新建和修改文件。系统命令保持关闭。</p>
      ) : (
        <p>
          这个项目正在进行的任务会中断。
          {mode === 'write' ? '文件写入仍然可用。' : '停用写入和命令。'}已经发生的修改不会撤回。
        </p>
      )}
      <p className="muted">
        更改对所有配对窗口生效。{target.access === 'trusted' && '同时会取消已保存的项目信任。'}
      </p>
    </Modal>
  )
}
function ProjectPermissions({ id }: { id: string }) {
  const { directory } = useSite()
  const item = directory.folders.find((f) => f.space.id === id)?.space
  return (
    <Modal title="项目权限">
      {item ? (
        <>
          <p className="path">{item.root}</p>
          <ProjectAccess target={item} />
        </>
      ) : (
        <p>项目已关闭。</p>
      )}
    </Modal>
  )
}
function commandLabel(space: Space) {
  return space.access === 'trusted' ? '直接执行本机命令' : space.allowShell ? '命令逐条确认' : '命令关闭'
}
export function ProjectBadge({ target }: { target: Space }) {
  const { open } = useDialogs()
  if (!target.grant) return null
  const count = target.approvals?.length ?? 0
  const name = target.label ?? lastName(target.root)
  const title =
    target.access === 'locked'
      ? '终端锁定只读'
      : target.allowShell
        ? commandLabel(target)
        : target.readOnly
          ? '项目只读'
          : '允许文件写入'
  return (
    <button
      type="button"
      className="project-badge"
      data-shell={target.access === 'shell'}
      title={target.root + ' · ' + title}
      aria-label={name + (count ? ' 检查命令' : ' 项目权限')}
      onClick={() => {
        const item = target.approvals?.[0]
        open(
          item ? <ReviewCommand target={target} item={item} /> : <ProjectPermissions id={target.id} />,
        )
      }}
    >
      {count
        ? count + ' 待批'
        : target.access === 'trusted'
          ? '已信任'
          : target.allowShell
            ? '命令'
            : target.readOnly
              ? '只读'
              : '可写'}
    </button>
  )
}
export function ProjectAccess({ target }: { target?: Space }) {
  const { space: active, online, refresh } = useSite()
  const space = target ?? active
  const { open } = useDialogs()
  const locked = space.access === 'locked'
  return (
    <div className="setting project-access">
      <strong className="row">
        {locked ? <LockKeyhole /> : <ShieldCheck />}
        {locked ? '终端已锁定为只读' : space.readOnly ? '项目只读' : '项目可读写'} ·{' '}
        {commandLabel(space)}
      </strong>
      {space.access === 'trusted' ? (
        <p>
          本机命令使用你的系统权限，可访问项目外的文件和网络。改为只读、关闭命令或移除最近记录可取消信任。
        </p>
      ) : space.allowShell ? (
        <p className="negative">
          本机命令没有沙箱。每次执行前都会展示完整命令，获批后可以访问项目外文件和网络。
        </p>
      ) : (
        <p>
          {locked ? (
            <>
              网页无法解除锁定。在此目录运行 <code>treesa . --write</code> 可允许写入。
            </>
          ) : space.canOpen ? (
            '要允许 Agent 直接运行本机命令，请先关闭项目，再从最近项目中重新打开并确认信任。'
          ) : (
            <>
              独立前台模式请先退出，再加 <code>--write</code> 或 <code>--allow-shell</code> 重新启动。
            </>
          )}
        </p>
      )}
      <div className="row wrap">
        {!locked && (
          <button
            type="button"
            className="secondary"
            disabled={!online}
            onClick={() =>
              open(<ChangeAccess target={space} mode={space.readOnly ? 'write' : 'read'} />)
            }
          >
            {space.readOnly ? '允许写入' : '改为只读'}
          </button>
        )}
        {space.allowShell && (
          <button
            type="button"
            className="secondary"
            disabled={!online}
            onClick={() => open(<ChangeAccess target={space} mode="write" />)}
          >
            关闭命令
          </button>
        )}
        {space.canOpen && (
          <button
            type="button"
            disabled={!online}
            onClick={() => open(<CloseProject target={space} refresh={refresh} />)}
          >
            关闭项目
          </button>
        )}
      </div>
      <p className="muted">
        会话保存在本机，任务材料可能发送给所选模型。
        {space.canOpen
          ? '所有配对窗口可管理全部项目。关闭网页后后台继续运行，用 treesa --stop 停止。'
          : '仅限此项目。在终端按 Ctrl+C 停止。'}
      </p>
    </div>
  )
}

function ReviewCommand({ target, item: ref }: { target: Space; item: string }) {
  const { directory, online, refresh, snapshot } = useSite()
  const detail = useLoad<PendingCommand>(ref, (signal) =>
    request(target, '/approvals/' + ref, undefined, signal),
  )
  const item = detail.value
  const { close } = useDialogs()
  const [submitting, set] = useState(false),
    [error, fail] = useState('')
  const folder = directory.folders.find((f) => f.space.grant === target.grant)
  const live = folder?.space.approvals?.includes(ref)
  if (!item)
    return (
      <Modal title="确认本机命令">
        <p>{detail.error ?? '正在核对项目和命令…'}</p>
      </Modal>
    )
  const session = folder?.active.find((s) => s.id === item.sessionId)
  const branch = snapshot?.branches.find((x) => x.id === item.branch)
  async function decide(allow: boolean) {
    if (submitting || !live || !item) return
    set(true)
    try {
      await request(target, '/approvals', { confirmed: true, id: item.id, allow })
      close()
    } catch (e) {
      fail(describe(e))
    } finally {
      set(false)
      refresh()
    }
  }
  return (
    <Modal title="确认本机命令" medium>
      <div>
        <strong className="row">
          <Folder />
          {lastName(target.root)}
        </strong>
        <p className="path">{target.root}</p>
      </div>
      <small className="muted">
        来自{session?.name ?? item.sessionId} · {branch?.name ?? '分支 ' + item.branch} ·{' '}
        {new Date(item.expires).toLocaleTimeString()} 前有效
      </small>
      <pre dir="ltr" className="approval-command">
        <code>{item.command}</code>
      </pre>
      <p className="negative">
        这条命令将以你的本机权限执行，可能修改其他项目、读取凭据或访问网络。只批准你理解且信任的命令。
      </p>
      {!live ? (
        <p className="muted">此请求已结束。</p>
      ) : (
        <div className="row wrap approval-actions">
          <button
            type="button"
            className="secondary"
            data-focus
            disabled={submitting || !online}
            onClick={() => decide(false)}
          >
            拒绝执行
          </button>
          <button
            type="button"
            className="primary"
            disabled={submitting || !online}
            onClick={() => decide(true)}
          >
            仅允许这一次
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </Modal>
  )
}
export function ApprovalNotice() {
  const { space, online } = useSite()
  const { open } = useDialogs()
  const list = space.approvals
  if (!list?.length) return null
  return (
    <div className="approval-notice row" role="status">
      <Terminal />
      <span className="grow">{list.length} 条本机命令待确认</span>
      <button
        type="button"
        className="secondary"
        aria-label="检查待确认命令"
        disabled={!online}
        onClick={() => open(<ReviewCommand target={space} item={list[0]} />)}
      >
        检查命令
      </button>
    </div>
  )
}
