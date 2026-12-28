import { ArrowUp, FilePenLine, Folder, PenLine, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Snapshot } from '../protocol/index.ts'
import { AttachmentItems, useAttachmentInput } from './Attachments.tsx'
import { command, describe, Fault, request, sessionPath, uncertain } from './client.ts'
import { useT } from './i18n.tsx'
import { ModelChoice } from './ModelChoice.tsx'
import { Settings } from './Settings.tsx'
import { failedFiles, type Opening, orderedAttachments, uploadingFiles } from './state/input.ts'
import type { Space } from './types.ts'
import { Icon, Modal, useDialogs, useHasSettings, useSite } from './ui.tsx'

export function Access() {
  const { space, projectSettings } = useSite()
  const tr = useT()
  const trusted = space.access === 'trusted'
  const title = trusted
    ? tr('shell.access.trusted')
    : space.allowShell
      ? tr('shell.access.shell')
      : space.readOnly
        ? tr('shell.access.readOnly')
        : tr('shell.access.readWrite')
  const tag = trusted
    ? tr('shell.access.tag.trusted')
    : space.allowShell
      ? tr('shell.access.tag.shell')
      : space.readOnly
        ? tr('shell.access.tag.readOnly')
        : tr('shell.access.tag.readWrite')
  const hint = trusted ? tr('shell.access.trustedTitle') : title
  return (
    <button
      type="button"
      className="access"
      aria-label={title}
      data-shell={space.allowShell && !trusted}
      data-access={tag}
      onClick={() => projectSettings(space)}
      title={tr('common.format.join', { left: hint, right: tr('shell.access.viewPermissions') })}
    >
      {trusted || space.readOnly ? (
        <ShieldCheck />
      ) : space.allowShell ? (
        <ShieldAlert />
      ) : (
        <FilePenLine />
      )}
      <span>{title}</span>
    </button>
  )
}

function useOpening(target: Space) {
  const { go, online, refresh, notify, directory, space: active, local, dispatch } = useSite()
  const tr = useT()
  const space = directory.folders.find((f) => f.space.id === target.id)?.space ?? target
  const workspace = space.id
  const draft = local.openings[workspace] ?? { name: '', task: '' }
  const { name, task, operationId } = draft
  const model = draft.model ?? space.model
  const selected = space.connections.find((m) => m.id === model)
  const prepare = (change: Partial<Opening>) =>
    dispatch({ type: 'prepare', workspace, value: { ...draft, model, ...change } })
  const first = !!(task.trim() || draft.files?.length || draft.attachments?.length)
  const fallback = orderedAttachments(draft)[0]?.name ?? task.trim().split(/\r?\n/)[0]
  const title = name.trim() || Array.from(fallback).slice(0, 28).join('')
  const disabled =
    !title ||
    !online ||
    (!operationId &&
      ((!selected && (space.missingDefault || !!draft.model)) || (first && !selected?.available)))
  async function create() {
    if (failedFiles(draft)) throw new Fault('attachment_failed', 409)
    if (uploadingFiles(draft)) throw new Fault('attachment_uploading', 409)
    const op = operationId ?? crypto.randomUUID()
    prepare({ operationId: op })
    let snapshot: Snapshot
    let check = !!operationId
    try {
      snapshot = await request<Snapshot>(space, '/sessions', {
        name: title,
        operationId: op,
        model,
        thinking: draft.thinking,
      })
    } catch (e) {
      if (!uncertain(e)) {
        if (
          !operationId ||
          (e instanceof Fault && ['creation_failed', 'missing_session'].includes(e.message))
        )
          prepare({ operationId: undefined })
        throw e
      }
      check = true
      const known = await request<{ id: string; phase: string }>(workspace, '/catalog/operations/' + op)
      if (known.phase === 'failed' || known.phase === 'deleted') {
        prepare({ operationId: undefined })
        throw new Fault(known.phase === 'failed' ? 'creation_failed' : 'missing_session', 409)
      }
      if (known.phase === 'creating') throw new Fault('creation_pending', 409)
      snapshot = await request<Snapshot>(workspace, sessionPath(known.id) + '/snapshot')
    }
    const branch = snapshot.initialBranchId
    const child = op + '.first'
    const actual = snapshot.branches.find((b) => b.id === branch)
    check ||= actual?.model !== model || actual?.thinking !== draft.thinking || snapshot.info.archived
    dispatch({ type: 'created', workspace, branch, operationId: op, check })
    go(workspace, snapshot.sessionId, branch)
    refresh()
    if (!first) return
    if (check) {
      notify(tr('shell.opening.createdCheck'))
      return
    }
    try {
      const input = {
        kind: 'send' as const,
        to: branch,
        text: task,
        ...(draft.attachments?.length ? { attachments: draft.attachments } : {}),
      }
      await command(space, snapshot, input, child)
      dispatch({ type: 'ack', operationId: child })
    } catch (e) {
      dispatch({ type: uncertain(e) ? 'uncertain' : 'failed', operationId: child })
      notify(uncertain(e) ? tr('shell.opening.createdCheck') : describe(e))
    }
  }

  return {
    space,
    draft,
    selected,
    prepare,
    first,
    create,
    disabled,
    configure: active.id === workspace ? undefined : () => go(workspace),
  }
}

function Choice({ state, onChoose }: { state: ReturnType<typeof useOpening>; onChoose?: () => void }) {
  const { draft, space, selected, prepare } = state
  const { projectSettings } = useSite()
  const settings = useHasSettings()
  const adjustProject = space.missingDefault && space.source === 'project'
  const tr = useT()
  const { open } = useDialogs()
  const frozen = !!draft.operationId
  return (
    <>
      {space.connections.length > 0 && (
        <ModelChoice
          key={space.id}
          space={space}
          value={selected?.id}
          thinking={draft.thinking}
          change={(model, thinking) => {
            prepare({ model, thinking })
            onChoose?.()
          }}
          disabled={frozen}
        />
      )}
      {!frozen && !selected?.available && (settings || adjustProject) && (
        <button
          type="button"
          className="choose-missing"
          onClick={
            adjustProject
              ? () => projectSettings(space, 'models')
              : (state.configure ?? (() => open(<Settings initial="models" />)))
          }
        >
          {space.missingDefault
            ? tr('shell.model.adjustDefault')
            : selected
              ? tr('shell.model.addKey')
              : tr('shell.model.configure')}
        </button>
      )}
    </>
  )
}
export function CreateSession({ space }: { space: Space }) {
  const tr = useT()
  const state = useOpening(space)
  const {
    draft: { name, task, operationId },
    prepare,
    disabled,
    create,
    first,
  } = state
  const attach = useAttachmentInput(state.space, state.draft)
  return (
    <Modal
      title={tr('shell.session.new')}
      submit={
        operationId
          ? tr('shell.session.submit.createResume')
          : first
            ? tr('shell.session.submit.createAndSend')
            : tr('shell.session.submit.create')
      }
      disabled={disabled}
      onSubmit={create}
    >
      <p className="row muted">
        <Folder />
        {space.root}
      </p>
      <label className="field">
        {tr('shell.session.name')}
        <input
          data-focus
          value={name}
          maxLength={200}
          readOnly={!!operationId}
          onChange={(e) => prepare({ name: e.target.value })}
          placeholder={tr('shell.session.namePlaceholder')}
        />
      </label>
      <div className={'field attachment-field' + (attach.dragging ? ' dragging' : '')} {...attach.pass}>
        <label className="field">
          {tr('shell.opening.firstTask')}
          <textarea
            rows={3}
            readOnly={!!operationId}
            value={task}
            onChange={(e) => prepare({ task: e.target.value })}
            placeholder={tr('shell.opening.firstTaskPlaceholder')}
          />
        </label>
        <AttachmentItems
          space={state.space}
          files={state.draft.files}
          attachments={state.draft.attachments}
          onRetry={attach.retry}
          onRemove={attach.remove}
          onRemoveAttachment={attach.removeAttachment}
        />
      </div>
      <div className="row start-choices">
        <Choice state={state} />
      </div>
      {operationId && <p className="notice">{tr('shell.opening.resumeNotice')}</p>}
    </Modal>
  )
}
export function QuickStart() {
  const tr = useT()
  const { space, notify } = useSite()
  const { open } = useDialogs()
  const state = useOpening(space)
  const {
    draft: { task, name, operationId },
    first,
    prepare,
    create,
    disabled,
    selected,
  } = state
  const [busy, setBusy] = useState(false)
  const taskInput = useRef<HTMLTextAreaElement>(null)
  const attach = useAttachmentInput(state.space, state.draft)
  function review() {
    open(<CreateSession space={space} />)
  }
  async function start() {
    if (busy || disabled || !first) return
    if (operationId) return review()
    setBusy(true)
    try {
      await create()
    } catch (e) {
      notify(describe(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {!selected?.available && !operationId && <p>{tr('shell.opening.modelUnavailable')}</p>}
      <div className={'starter' + (attach.dragging ? ' dragging' : '')} {...attach.pass}>
        {attach.dragging && (
          <div className="compose-drop" aria-hidden="true">
            {tr('shell.opening.dropRelease')}
          </div>
        )}
        <AttachmentItems
          space={state.space}
          files={state.draft.files}
          attachments={state.draft.attachments}
          onRetry={attach.retry}
          onRemove={attach.remove}
          onRemoveAttachment={attach.removeAttachment}
        />
        <textarea
          ref={taskInput}
          rows={3}
          aria-label={tr('shell.opening.taskLabel')}
          value={task}
          readOnly={busy || !!operationId}
          autoCapitalize="sentences"
          placeholder={tr('shell.opening.taskPlaceholder')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              if (!e.repeat) void start()
            }
          }}
          onChange={(e) => prepare({ task: e.target.value })}
        />
        <div className="row compose-actions">
          <Choice state={state} onChoose={() => taskInput.current?.focus()} />
          <span className="grow" />
          <Icon
            label={
              operationId && !busy ? tr('shell.opening.checkSession') : tr('shell.opening.startTask')
            }
            onClick={start}
            disabled={busy || disabled || !first}
            className="send"
          >
            <ArrowUp />
          </Icon>
        </div>
      </div>
      <div className="start-note row">
        <button aria-label={tr('shell.session.new')} type="button" onClick={review} disabled={busy}>
          <PenLine />
          <span className="cut">
            {operationId ? tr('shell.opening.checkResult') : name || tr('shell.opening.nameOrEmpty')}
          </span>
        </button>
      </div>
    </>
  )
}
