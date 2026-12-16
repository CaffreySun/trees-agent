import { Clock3, Folder, FolderPlus, LockKeyhole, ShieldCheck, Terminal, X } from 'lucide-react'
import { useState } from 'react'
import type { PendingCommand } from '../policy/project-access.ts'
import { describe, request } from './client.ts'
import { useLoad } from './live.ts'
import { projectLabels } from './state/projects.ts'
import type { Space } from './types.ts'
import { Icon, lastName, Mark, Modal, type Site, useDialogs, useSite } from './ui.tsx'

type ProjectControls = Pick<Site, 'directory' | 'go' | 'online' | 'refresh'>
type Preview = { directory: string; identity: string }
function inspect(directory: string) {
  return request<Preview>('', '/workspaces/inspect', { directory })
}
function Recent({ controls, choose }: { controls: ProjectControls; choose: (target: Preview) => void }) {
  const { directory, online, refresh } = controls
  const [hidden, hide] = useState<string[]>([]),
    [error, fail] = useState('')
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
        <p className="muted">无法读取或更新最近记录，请检查数据目录中的 recent.json。</p>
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
                disabled={!online}
                aria-label={'重新打开 ' + labels[i]}
                title={path}
                onClick={() => {
                  fail('')
                  inspect(path).then(choose, (e) => fail(describe(e)))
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
                disabled={!online}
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
  const { go, refresh, online, directory } = controls
  const current = directory.folders.find((f) => f.space.root === target?.directory)
  return (
    <Modal
      title={target ? '确认项目目录' : '打开工作区'}
      submit={target ? (current ? '切换到项目' : '信任并只读打开') : '核对目录'}
      disabled={!online || (!target && !path.trim())}
      onSubmit={async () => {
        if (!target) {
          choose(await inspect(path))
          return false
        }
        const added = await request<Space>('', '/workspaces', { ...target, confirmed: true })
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
            <p>项目已打开，将保留现有权限。</p>
          ) : (
            <>
              <strong className="row">
                <ShieldCheck />
                只读 · 命令关闭
              </strong>
              <p>
                只打开可信项目。发送任务时，项目指令、技能和工具读取的内容可能发给所选模型。会话保存在本机。
              </p>
              <p className="muted">已配对窗口都能访问这个项目。模型连接在这些项目间共享。</p>
            </>
          )}
        </>
      ) : (
        <>
          <label className="field">
            项目目录
            <input
              data-focus
              required
              value={path}
              onChange={(e) => set(e.target.value)}
              placeholder="输入本机项目的绝对路径"
            />
          </label>
          <p className="muted">
            也可以直接在项目目录运行 <code>treesa</code>，切换到这个工作台。
          </p>
          <Recent controls={controls} choose={choose} />
        </>
      )}
    </Modal>
  )
}
export function EmptyProjects(controls: ProjectControls) {
  const { open } = useDialogs()
  return (
    <main className="gate empty-projects">
      <section>
        <Mark />
        <h1>{controls.directory.single ? '项目暂时不可用' : '打开一个项目'}</h1>
        {controls.directory.single ? (
          <p>请核对原目录，然后在启动终端停止并重新打开。</p>
        ) : (
          <>
            <p className="muted">新项目默认只读。关闭后会保留会话，写入和命令权限需要重新开启。</p>
            <button
              type="button"
              className="primary"
              disabled={!controls.online}
              onClick={() => open(<OpenProject controls={controls} />)}
            >
              <FolderPlus />
              打开工作区
            </button>
          </>
        )}
        <Recent
          controls={controls}
          choose={(target) => open(<OpenProject controls={controls} initial={target} />)}
        />
        {!controls.online && <p className="muted">正在连接本机服务…</p>}
      </section>
    </main>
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
      <p>
        所有窗口都会关闭这个项目。正在进行的任务会中断，未审批的命令将被拒绝。不会撤回已经发生的修改。
      </p>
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
          这个项目正在进行的任务会中断，未审批的命令将被拒绝。
          {mode === 'write' ? '文件写入仍然可用。' : '停用写入和命令。'}已经发生的修改不会撤回。
        </p>
      )}
      <p className="muted">权限对所有配对窗口生效。关闭项目或停止后台后失效。</p>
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
export function ProjectBadge({ target }: { target: Space }) {
  const { open } = useDialogs()
  if (!target.grant) return null
  const count = target.approvals?.length ?? 0
  const name = target.label ?? lastName(target.root)
  const title =
    target.access === 'locked'
      ? '终端锁定只读'
      : target.allowShell
        ? '命令需逐条确认'
        : target.readOnly
          ? '项目只读'
          : '允许文件写入'
  return (
    <button
      type="button"
      className="project-badge"
      data-shell={target.allowShell}
      title={target.root + ' · ' + title}
      aria-label={name + (count ? ' 检查命令' : ' 项目权限')}
      onClick={() => {
        const item = target.approvals?.[0]
        open(
          item ? <ReviewCommand target={target} item={item} /> : <ProjectPermissions id={target.id} />,
        )
      }}
    >
      {count ? count + ' 待批' : target.allowShell ? '命令' : target.readOnly ? '只读' : '可写'}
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
        {space.allowShell ? '命令逐条确认' : '命令关闭'}
      </strong>
      {space.allowShell ? (
        <p className="negative">
          本机命令没有沙箱。每次执行前都会展示完整命令，获批后可以访问项目外文件和网络。
        </p>
      ) : (
        <p>
          {locked ? '网页无法解除锁定。' : ''}在此目录运行{' '}
          {locked && (
            <>
              <code>treesa --write</code> 允许写入，运行{' '}
            </>
          )}
          <code>treesa --allow-shell</code> 开启写入和命令审批。
          {!space.canOpen ? '独立前台模式请先退出，再加 --single-workspace 重新启动。' : ''}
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
        只读也会保存会话，任务材料可能发送给所选模型。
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
