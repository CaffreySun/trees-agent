import {
  ArrowUp,
  Box,
  ChevronDown,
  FilePenLine,
  Folder,
  PenLine,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import { useId, useState } from 'react'
import type { Snapshot } from '../protocol/index.ts'
import { command, describe, Fault, request, sessionPath, uncertain } from './client.ts'
import { Effort } from './ModelChoice.tsx'
import { Settings } from './Settings.tsx'
import type { Opening } from './state/input.ts'
import type { Space } from './types.ts'
import { Icon, Modal, modelTitle, useDialogs, useSite } from './ui.tsx'

export function Access() {
  const { space } = useSite()
  const { open } = useDialogs()
  const title = space.allowShell ? '已启用本机命令' : space.readOnly ? '项目只读' : '项目可读写'
  return (
    <button
      type="button"
      className="access"
      aria-label={title}
      data-shell={space.allowShell}
      data-access={space.allowShell ? '命令' : space.readOnly ? '只读' : '可写'}
      onClick={() => open(<Settings initial="project" />)}
      title={title + ' · 查看项目权限'}
    >
      {space.allowShell ? <ShieldAlert /> : space.readOnly ? <ShieldCheck /> : <FilePenLine />}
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
  const first = !!task.trim()
  const title = name.trim() || Array.from(task.trim().split(/\r?\n/)[0]).slice(0, 28).join('')
  const disabled =
    !title ||
    !online ||
    (!operationId &&
      ((!selected && (space.missingDefault || !!draft.model)) || (first && !selected?.available)))
  async function create() {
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
      await command(space, snapshot, { kind: 'send', to: branch, text: task }, child)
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

function Choice({
  state,
  compact = false,
}: {
  state: ReturnType<typeof useOpening>
  compact?: boolean
}) {
  const { draft, space, selected, prepare } = state
  const { open } = useDialogs()
  const frozen = !!draft.operationId
  const id = useId()
  const picker = (
    <select
      id={id}
      aria-label="模型"
      disabled={frozen}
      value={selected?.id ?? ''}
      onChange={(e) => prepare({ model: e.target.value, thinking: undefined })}
    >
      {!selected && (
        <option value="" disabled>
          选择模型
        </option>
      )}
      {space.connections.map((c) => (
        <option value={c.id} key={c.id} disabled={!c.available}>
          {modelTitle(space, c.id)} · {c.baseUrl}
        </option>
      ))}
    </select>
  )
  return (
    <>
      {space.connections.length > 0 &&
        (compact ? (
          <div
            className="effort start-model"
            title={modelTitle(space, selected?.id) + ' · ' + (selected?.baseUrl ?? '')}
          >
            <Box />
            <span className="cut">{selected?.available ? selected.model : '选择可用模型'}</span>
            <ChevronDown />
            {picker}
          </div>
        ) : (
          <label htmlFor={id} className="field grow">
            模型{picker}
          </label>
        ))}
      <Effort
        compact={compact}
        model={selected}
        value={draft.thinking}
        change={(thinking) => prepare({ thinking })}
        disabled={frozen || !selected?.available}
      />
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
      <div className="starter">
        <textarea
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
          <Choice state={state} compact />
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
        <span className="grow" />
        {selected && (
          <small className="cut" title={selected.baseUrl}>
            {selected.baseUrl}
          </small>
        )}
      </div>
    </>
  )
}
