import { ArrowUp, FilePenLine, Folder, PenLine, ShieldAlert, ShieldCheck } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Snapshot } from '../protocol/index.ts'
import { AttachmentItems, useAttachmentInput } from './Attachments.tsx'
import { command, describe, Fault, request, sessionPath, uncertain } from './client.ts'
import { ModelChoice } from './ModelChoice.tsx'
import { Settings } from './Settings.tsx'
import { failedFiles, type Opening, uploadingFiles } from './state/input.ts'
import type { Space } from './types.ts'
import { Icon, Modal, useDialogs, useSite } from './ui.tsx'

export function Access() {
  const { space } = useSite()
  const { open } = useDialogs()
  const trusted = space.access === 'trusted'
  const title = trusted
    ? '已信任'
    : space.allowShell
      ? '已启用本机命令'
      : space.readOnly
        ? '项目只读'
        : '项目可读写'
  return (
    <button
      type="button"
      className="access"
      aria-label={title}
      data-shell={space.allowShell && !trusted}
      data-access={trusted ? '已信任' : space.allowShell ? '命令' : space.readOnly ? '只读' : '可写'}
      onClick={() => open(<Settings initial="project" />)}
      title={(trusted ? '已信任 · 可读写文件、直接执行本机命令' : title) + ' · 查看项目权限'}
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
  const space = directory.folders.find((f) => f.space.id === target.id)?.space ?? target
  const workspace = space.id
  const draft = local.openings[workspace] ?? { name: '', task: '' }
  const { name, task, operationId } = draft
  const model = draft.model ?? space.model
  const selected = space.connections.find((m) => m.id === model)
  const prepare = (change: Partial<Opening>) =>
    dispatch({ type: 'prepare', workspace, value: { ...draft, model, ...change } })
  const first = !!(task.trim() || draft.files?.length || draft.attachments?.length)
  const fallback =
    draft.attachments?.[0]?.name ??
    draft.files?.[0]?.name ??
    Array.from(task.trim().split(/\r?\n/)[0]).slice(0, 28).join('')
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
      notify('会话已创建，首条消息待核对。')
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
      notify(uncertain(e) ? '会话已创建，首条消息待核对。' : describe(e))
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
      {!frozen && !selected?.available && (
        <button
          type="button"
          className="choose-missing"
          onClick={state.configure ?? (() => open(<Settings initial="models" />))}
        >
          {space.missingDefault ? '调整默认模型' : selected ? '补充密钥' : '配置模型'}
        </button>
      )}
    </>
  )
}
export function CreateSession({ space }: { space: Space }) {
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
      title="新建会话"
      submit={operationId ? '按原请求创建或打开' : first ? '创建并发送' : '创建会话'}
      disabled={disabled}
      onSubmit={create}
    >
      <p className="row muted">
        <Folder />
        {space.root}
      </p>
      <label className="field">
        会话名称
        <input
          data-focus
          value={name}
          maxLength={200}
          readOnly={!!operationId}
          onChange={(e) => prepare({ name: e.target.value })}
          placeholder="留空用任务开头命名"
        />
      </label>
      <div className={'field attachment-field' + (attach.dragging ? ' dragging' : '')} {...attach.pass}>
        <label className="field">
          首条任务（可选）
          <textarea
            rows={3}
            readOnly={!!operationId}
            value={task}
            onChange={(e) => prepare({ task: e.target.value })}
            placeholder="留空只创建会话，稍后再发送任务"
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
      {operationId && <p className="notice">将按同一请求核对创建结果，保留首条任务等待你确认。</p>}
    </Modal>
  )
}
export function QuickStart() {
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
      {!selected?.available && !operationId && (
        <p>当前模型不可用，请选择其他模型或调整设置。草稿会保留。</p>
      )}
      <div className={'starter' + (attach.dragging ? ' dragging' : '')} {...attach.pass}>
        {attach.dragging && (
          <div className="compose-drop" aria-hidden="true">
            松开以添加附件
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
          aria-label="新会话任务"
          value={task}
          readOnly={busy || !!operationId}
          autoCapitalize="sentences"
          placeholder="描述你想在这个项目里完成的任务…"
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
            label={operationId && !busy ? '核对会话' : '开始任务'}
            onClick={start}
            disabled={busy || disabled || !first}
            className="send"
          >
            <ArrowUp />
          </Icon>
        </div>
      </div>
      <div className="start-note row">
        <button aria-label="新建会话" type="button" onClick={review} disabled={busy}>
          <PenLine />
          <span className="cut">{operationId ? '核对创建结果' : name || '命名或新建空会话'}</span>
        </button>
      </div>
    </>
  )
}
