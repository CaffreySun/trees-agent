import { Clock3, Folder, FolderOpen, LockKeyhole, ShieldCheck, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { PendingCommand } from '../policy/project-access.ts'
import { describe, request } from './client.ts'
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { t } from './locale.ts'
import { McpName } from './McpName.tsx'
import { projectLabels } from './state/projects.ts'
import type { LocalFolder, Space } from './types.ts'
import { Icon, lastName, lookup, Modal, type Site, useDialogs, useSite } from './ui.tsx'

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
  const tr = useT()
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
        {tr('models.projects.lastOpened')}
      </span>
      <h1>{lastName(path)}</h1>
      <span className="path muted">{path}</span>
      <button type="button" className="primary" disabled={!controls.online || pending} onClick={reopen}>
        <FolderOpen />
        {tr('models.projects.open')}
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
  const tr = useT()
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
          <span className="muted path grow">
            {tr('models.projects.unavailable', { directory: item.directory })}
          </span>
          {!directory.single && (
            <button
              type="button"
              className="secondary"
              disabled={!online}
              onClick={() => open(<CloseProject target={item} refresh={refresh} />)}
            >
              {tr('models.projects.close')}
            </button>
          )}
        </div>
      ))}
      {directory.recentUnavailable && <p className="muted">{tr('models.projects.recentUnavailable')}</p>}
      {paths.length > 0 && (
        <div className="recent-projects">
          <h3 className="row">
            <Clock3 />
            {tr('models.projects.recent')}
          </h3>
          {paths.map((path, i) => (
            <div className="row" key={path}>
              <button
                type="button"
                className="grow"
                disabled={!online || pending}
                aria-label={tr('models.projects.reopen', { name: labels[i] })}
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
                label={tr('models.projects.forget', { name: labels[i] })}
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
  const tr = useT()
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
      title={
        target
          ? current
            ? tr('models.projects.switch')
            : tr('models.projects.trustQuestion')
          : tr('models.projects.add')
      }
      submit={
        target
          ? current
            ? tr('models.projects.switchTo')
            : tr('models.projects.trustAndOpen')
          : tr('models.projects.checkDirectory')
      }
      back={target && !current ? tr('models.projects.dontTrust') : tr('common.cancel')}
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
              {tr('models.projects.changeDirectory')}
            </button>
          </div>
          {current ? (
            <p>
              {tr('models.projects.alreadyOpen', {
                access: current.space.readOnly
                  ? tr('models.projects.stateReadOnly')
                  : tr('models.projects.stateWritable'),
                command: commandLabel(current.space),
              })}
            </p>
          ) : (
            <>
              <strong className="row">
                <ShieldCheck />
                {tr('models.projects.trustSummary')}
              </strong>
              <p>{tr('models.projects.trustBody')}</p>
              <p>{tr('models.projects.trustRemember')}</p>
              <p className="muted">{tr('models.projects.trustScope')}</p>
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
              {selecting ? tr('models.projects.waitingPicker') : tr('models.projects.chooseFolder')}
            </button>
          )}
          {pickerError && (
            <p role="alert" className="negative">
              {pickerError}
            </p>
          )}
          <label className="field">
            {tr('models.projects.directory')}
            <input
              data-focus
              required
              disabled={selecting}
              value={path}
              onChange={(e) => set(e.target.value)}
              placeholder={tr('models.projects.directoryPlaceholder')}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="muted">
            {tr('models.projects.pathHintBefore')}
            <code>~/</code>
            {tr('models.projects.pathHintAfter')}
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
  const tr = useT()
  return (
    <Modal
      title={tr('models.projects.close')}
      danger
      submit={tr('models.projects.closeSubmit')}
      onSubmit={async () => {
        await request(target, '/workspaces/close', { confirmed: true })
        refresh()
      }}
    >
      <p className="path">{target.directory}</p>
      <p>{tr('models.projects.closeBody')}</p>
      <p className="muted">{tr('models.projects.closeHint')}</p>
    </Modal>
  )
}
function ChangeAccess({ target, mode }: { target: Space; mode: 'read' | 'write' }) {
  const tr = useT()
  const { online, refresh, directory, notify } = useSite()
  const increase = mode === 'write' && target.readOnly
  const kind = increase ? 'write' : mode === 'read' ? 'read' : 'off'
  const action = {
    write: tr('models.projects.allowWrite'),
    read: tr('models.projects.switchReadOnly'),
    off: tr('models.projects.turnOffCommands'),
  }[kind]
  const submit = {
    write: tr('models.projects.confirmAllowWrite'),
    read: tr('models.projects.confirmReadOnly'),
    off: tr('models.projects.confirmOffCommands'),
  }[kind]
  return (
    <Modal
      title={action}
      submit={submit}
      disabled={!online || !directory.folders.some((f) => f.space.grant === target.grant)}
      onSubmit={async () => {
        await request(target, '/workspaces/access', { access: mode, confirmed: true })
        refresh()
        const name = target.label ?? lastName(target.root)
        notify(
          mode === 'read'
            ? tr('models.projects.noticeRead', { name })
            : tr('models.projects.noticeWrite', { name }),
        )
      }}
    >
      <p className="path">{target.root}</p>
      {increase ? (
        <p>{tr('models.projects.changeWriteBody')}</p>
      ) : (
        <p>
          {mode === 'write'
            ? tr('models.projects.changeInterruptWrite')
            : tr('models.projects.changeInterruptOff')}
        </p>
      )}
      <p className="muted">
        {tr('models.projects.changeScope')}
        {target.access === 'trusted' && tr('models.projects.changeUntrust')}
      </p>
    </Modal>
  )
}
function ProjectPermissions({ id }: { id: string }) {
  const tr = useT()
  const { directory } = useSite()
  const item = directory.folders.find((f) => f.space.id === id)?.space
  return (
    <Modal title={tr('models.projects.permissionsTitle')}>
      {item ? (
        <>
          <p className="path">{item.root}</p>
          <ProjectAccess target={item} />
        </>
      ) : (
        <p>{tr('models.projects.closed')}</p>
      )}
    </Modal>
  )
}
function commandLabel(space: Space) {
  return space.access === 'trusted'
    ? t('models.projects.commandTrusted')
    : space.allowShell
      ? t('models.projects.commandApproval')
      : t('models.projects.commandOff')
}

// An acknowledged decision can precede the catalog update. Keep only references
// still advertised by the same project and grant, including in-flight snapshots.
export function useApprovals(folders?: LocalFolder[]): Site['approvals'] {
  const [done, setDone] = useState<{ id: string; grant?: string; ref: string }[]>([])
  useEffect(() => {
    const keep = done.filter(({ id, grant, ref }) =>
      folders?.some(
        ({ space }) => space.id === id && space.grant === grant && space.approvals?.includes(ref),
      ),
    )
    if (keep.length !== done.length) setDone(keep)
  }, [folders, done])
  return {
    pending: ({ id, grant, approvals = [] }) =>
      approvals.filter((ref) => !done.some((d) => d.id === id && d.grant === grant && d.ref === ref)),
    complete: ({ id, grant }, ref) => setDone((old) => [...old, { id, grant, ref }]),
  }
}

export function ProjectBadge({ target }: { target: Space }) {
  const tr = useT()
  const { open } = useDialogs()
  const { approvals } = useSite()
  const pending = approvals.pending(target)
  const count = pending.length
  if (!target.grant && !count) return null
  const name = target.label ?? lastName(target.root)
  const title =
    target.access === 'locked'
      ? tr('models.projects.lockedTitle')
      : target.allowShell
        ? commandLabel(target)
        : target.readOnly
          ? tr('models.project.readOnly')
          : tr('models.projects.writeTitle')
  return (
    <button
      type="button"
      className="project-badge"
      data-shell={target.access === 'shell'}
      title={target.root + ' · ' + title}
      aria-label={
        count
          ? tr('models.projects.badgeCheck', { name })
          : tr('models.projects.badgePermissions', { name })
      }
      onClick={() => {
        const item = pending[0]
        open(
          item ? <ReviewRequest target={target} item={item} /> : <ProjectPermissions id={target.id} />,
        )
      }}
    >
      {count
        ? tr('models.projects.badgePending', { count })
        : target.access === 'trusted'
          ? tr('models.projects.badgeTrusted')
          : target.allowShell
            ? tr('models.projects.badgeCommands')
            : target.readOnly
              ? tr('models.projects.badgeReadOnly')
              : tr('models.projects.badgeWritable')}
    </button>
  )
}
export function ProjectAccess({ target }: { target?: Space }) {
  const tr = useT()
  const { space: active, online, refresh } = useSite()
  const space = target ?? active
  const { open } = useDialogs()
  const locked = space.access === 'locked'
  return (
    <div className="setting project-access">
      <strong className="row">
        {locked ? <LockKeyhole /> : <ShieldCheck />}
        {locked
          ? tr('models.projects.lockedByTerminal')
          : space.readOnly
            ? tr('models.project.readOnly')
            : tr('models.projects.writable')}{' '}
        · {commandLabel(space)}
      </strong>
      {space.access === 'trusted' ? (
        <p>{tr('models.projects.trustedBody')}</p>
      ) : space.allowShell ? (
        <p className="negative">{tr('models.projects.shellBody')}</p>
      ) : (
        <p>
          {locked ? (
            <>
              {tr('models.projects.lockHintBefore')}
              <code>trees . --write</code>
              {tr('models.projects.lockHintAfter')}
            </>
          ) : space.canOpen ? (
            tr('models.projects.openToTrust')
          ) : (
            <>
              {tr('models.projects.standaloneBefore')}
              <code>--write</code>
              {tr('models.projects.standaloneMiddle')}
              <code>--allow-shell</code>
              {tr('models.projects.standaloneAfter')}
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
            {space.readOnly ? tr('models.projects.allowWrite') : tr('models.projects.switchReadOnly')}
          </button>
        )}
        {space.allowShell && (
          <button
            type="button"
            className="secondary"
            disabled={!online}
            onClick={() => open(<ChangeAccess target={space} mode="write" />)}
          >
            {tr('models.projects.turnOffCommands')}
          </button>
        )}
        {space.canOpen && (
          <button
            type="button"
            disabled={!online}
            onClick={() => open(<CloseProject target={space} refresh={refresh} />)}
          >
            {tr('models.projects.close')}
          </button>
        )}
      </div>
      <p className="muted">
        {tr('models.projects.savedLocally')}
        {space.canOpen ? tr('models.projects.allWindows') : tr('models.projects.onlyThis')}
      </p>
    </div>
  )
}

function ReviewRequest({ target, item: first }: { target: Space; item: string }) {
  const tr = useT()
  const { directory, online, refresh, approvals } = useSite()
  const [ref, select] = useState(first)
  const detail = useLoad<PendingCommand>(ref, (signal) =>
    request(target, '/approvals/' + ref, undefined, signal),
  )
  const item = detail.value
  const { close } = useDialogs()
  const [submitting, set] = useState(false),
    [error, fail] = useState('')
  const folder = directory.folders.find(
    (f) => f.space.id === target.id && f.space.grant === target.grant,
  )
  const pending = folder ? approvals.pending(folder.space) : []
  const live = pending.includes(ref)
  if (!item)
    return (
      <Modal title={tr('models.projects.reviewRequest')}>
        <p>{detail.error ?? tr('models.projects.loading')}</p>
      </Modal>
    )
  const session =
    folder?.active.find((s) => s.id === item.sessionId) ??
    folder?.archive.find((s) => s.id === item.sessionId)
  const branches = session?.branches ?? []
  const branch = branches.some((b) => b.id === item.branch)
    ? lookup({ branches }, item.branch)
    : tr('models.projects.unknownBranch', { id: item.branch })
  async function decide(allow: boolean) {
    if (submitting || !live || !item) return
    set(true)
    try {
      await request(target, '/approvals', { confirmed: true, id: item.id, allow })
      approvals.complete(target, ref)
      close()
    } catch (e) {
      fail(describe(e))
    } finally {
      set(false)
      refresh()
    }
  }
  return (
    <Modal title={tr(item.mcp ? 'mcp.reviewTitle' : 'models.projects.reviewTitle')} medium>
      {live && pending.length > 1 && (
        <label className="field">
          {tr('models.projects.chooseRequest')}
          <select
            value={ref}
            disabled={submitting}
            onChange={(e) => {
              fail('')
              select(e.target.value)
            }}
          >
            {pending.map((key, i) => (
              <option key={key} value={key}>
                {i + 1} / {pending.length}
              </option>
            ))}
          </select>
        </label>
      )}
      <div>
        <strong className="row">
          <Folder />
          {target.label ?? lastName(target.root)}
        </strong>
        <p className="path">{target.root}</p>
      </div>
      <small className="muted">
        {tr('models.projects.reviewSummary', {
          session: session?.name ?? item.sessionId ?? '',
          branch,
          time: new Date(item.expires).toLocaleTimeString(),
        })}
      </small>
      {item.mcp && (
        <>
          <div className="setting">
            <div>
              {tr('mcp.server')} ·{' '}
              <strong>
                <McpName name={item.mcp.server} />
              </strong>
            </div>
            <div>
              {tr('mcp.tool')} ·{' '}
              <strong>
                <McpName name={item.mcp.tool} />
              </strong>
            </div>
          </div>
          <strong>{tr('mcp.parameters')}</strong>
        </>
      )}
      <pre dir="ltr" className="approval-command">
        <code>{item.command}</code>
      </pre>
      <p className="negative">{tr(item.mcp ? 'mcp.reviewRisk' : 'models.projects.reviewWarning')}</p>
      {!live ? (
        <p className="muted">{tr('models.projects.requestEnded')}</p>
      ) : (
        <div className="row wrap approval-actions">
          <button
            type="button"
            className="secondary"
            data-focus
            disabled={submitting || !online}
            onClick={() => decide(false)}
          >
            {tr('models.projects.deny')}
          </button>
          <button
            type="button"
            className="primary"
            disabled={submitting || !online}
            onClick={() => decide(true)}
          >
            {tr('models.projects.allowOnce')}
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
  const tr = useT()
  const { space, online, approvals } = useSite()
  const { open } = useDialogs()
  const list = approvals.pending(space)
  // Only shell projects can have a local command awaiting review. The queue
  // supplies opaque references, so check the kind before naming a lone request.
  const single = space.access === 'shell' && list.length === 1 ? list[0] : undefined
  const command = useLoad(single, async (signal) => {
    const item = await request<PendingCommand>(space, '/approvals/' + single, undefined, signal)
    return !item.mcp
  })
  if (!list.length) return null
  return (
    <div className="approval-notice row" role="status">
      <ShieldCheck />
      <span className="grow">{tr('models.projects.approvalCount', { count: list.length })}</span>
      <button
        type="button"
        className="secondary"
        disabled={!online}
        onClick={() => open(<ReviewRequest target={space} item={list[0]} />)}
      >
        {tr(command.value ? 'models.projects.approvalReview' : 'models.projects.reviewRequest')}
      </button>
    </div>
  )
}
