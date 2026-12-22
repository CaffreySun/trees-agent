import { useRef, useState } from 'react'
import { useSubmitCompression } from './Compression.tsx'
import { Fault, uncertain } from './client.ts'
import { useLoad } from './live.ts'
import { ModelChoice } from './ModelChoice.tsx'
import { Settings } from './Settings.tsx'
import { activeCompression } from './state/input.ts'
import type { Branch, EditTarget, Impact, PickRange, Segment } from './types.ts'
import {
  contextLabels,
  guarded,
  Load,
  lookup,
  Modal,
  recordCount,
  short,
  TextArea,
  useDialogs,
  useSite,
  useTree,
} from './ui.tsx'

function ManageModels() {
  const { open } = useDialogs()
  return (
    <button type="button" className="secondary" onClick={() => open(<Settings initial="models" />)}>
      管理连接
    </button>
  )
}
function Recipient({ from, value, set }: { from: Branch; value: string; set: (s: string) => void }) {
  const { snapshot: s } = useTree()
  return (
    <label className="field">
      接收分支
      <select required value={value} onChange={(e) => set(e.target.value)}>
        <option value="" disabled>
          选择同一会话的分支
        </option>
        {s.branches
          .filter((x) => x.id !== from.id)
          .map((x) => (
            <option key={x.id} value={x.id}>
              {lookup(s, x.id)} · {short(x.id)}
            </option>
          ))}
      </select>
    </label>
  )
}
// Keep an unresolved operation tied to its original form and service instance.
// The server checks for a receipt before accepting any replay.
function useDialogControl(from: Branch) {
  const {
    command,
    snapshot: { epoch },
  } = useTree()
  const pending = useRef(new Map<string, { id: string; epoch: string }>())
  return async (intent: Parameters<typeof guarded>[1]) => {
    const body = guarded(from, intent)
    const key = JSON.stringify(body)
    const attempt = pending.current.get(key) ?? { id: crypto.randomUUID(), epoch }
    try {
      const result = await command(body, attempt.id, attempt.epoch)
      if (result?.operationId !== attempt.id) throw new Fault('incomplete_reply')
      pending.current.delete(key)
      return result
    } catch (error) {
      if (uncertain(error)) {
        pending.current.set(key, attempt)
        throw new Fault('no_receipt')
      }
      if (error instanceof Fault && error.message === 'stale_epoch') pending.current.delete(key)
      throw error
    }
  }
}
export function Direct({ from }: { from: Branch }) {
  const control = useDialogControl(from)
  const { snapshot: s, writable } = useTree(),
    { notify } = useSite()
  const [to, set] = useState(''),
    [text, write] = useState('')
  return (
    <Modal
      title="分支发消息"
      submit="确认投递"
      disabled={!to || !text.trim() || !writable}
      onSubmit={async () => {
        await control({ kind: 'sendDirect', to, text })
        notify('已投递给「' + lookup(s, to) + '」，可在分支关系中核对写入位置。')
      }}
    >
      <p>从「{lookup(s, from.id)}」直接投递，不在发送方发起模型请求。</p>
      <Recipient from={from} value={to} set={set} />
      <TextArea required label="消息正文" value={text} set={write} placeholder="输入要交给对方的要求" />
    </Modal>
  )
}
type ActionKind = 'stop' | 'rename' | 'model' | 'pause' | 'grant'
export function ControlDialog({ kind, target: b }: { kind: ActionKind; target: Branch }) {
  const { control, writable, command, snapshot: s, space, read } = useTree()
  const configured = space.connections.find((m) => m.id === b.model)
  const reviewTarget = configured && configured.modelTarget !== b.modelTarget
  const [name, set] = useState(b.name),
    [model, choose] = useState(b.model),
    [thinking, selectLevel] = useState(reviewTarget ? undefined : b.thinking)
  const selected = space.connections.find((x) => x.id === model)
  const { value: impact, error } = useLoad<Impact>(
    kind === 'pause' ? s.sessionId : undefined,
    (signal) => read({ kind: 'impact' }, signal),
  )
  const [quota] = useState(s.allowance)
  const title = {
    stop: '停止分支',
    rename: '重命名分支',
    model: '切换模型',
    pause: '停止全部分支',
    grant: '追加调用额度',
  }[kind]
  const run = async () => {
    if (kind === 'pause' && impact) return command({ kind: 'pauseAll', expected: impact.guard })
    if (kind === 'grant' && quota) return command({ kind: 'grant', guard: quota.guard })
    if (kind === 'rename') return control({ kind, name: name.trim() }, b)
    if (kind === 'model') return control({ kind, model, thinking }, b)
    if (kind === 'stop') return control({ kind }, b)
    return false
  }
  return (
    <Modal
      title={title}
      submit={
        kind === 'stop' || kind === 'pause'
          ? '确认停止'
          : kind === 'grant'
            ? '确认追加'
            : kind === 'model' && reviewTarget
              ? '确认使用此服务'
              : '保存'
      }
      disabled={
        !writable ||
        (kind === 'pause' && !impact) ||
        (kind === 'model' && !space.connections.find((x) => x.id === model)?.available) ||
        !name.trim()
      }
      danger={kind === 'stop' || kind === 'pause'}
      onSubmit={run}
    >
      {kind === 'rename' && (
        <label className="field">
          分支名称
          <input
            data-focus
            required
            value={name}
            maxLength={200}
            onChange={(e) => set(e.target.value)}
          />
        </label>
      )}
      {kind === 'model' && (
        <>
          {reviewTarget ? (
            <p className="notice">
              {b.modelTarget ? '同名连接的地址、模型或协议已变化。' : '此分支没有记录原来的模型服务。'}
              请核对「{lookup(s, b.id)}」的发送目标。后续请求可能包含已有的对话、项目指令和工具结果。
            </p>
          ) : (
            <p>只修改「{lookup(s, b.id)}」下一轮使用的模型。已发出的请求不受影响。</p>
          )}
          <div className="row start-choices">
            <ModelChoice
              space={space}
              value={model}
              thinking={thinking}
              change={(id, level) => {
                choose(id)
                selectLevel(level)
              }}
              disabled={!space.connections.length}
            />
            <ManageModels />
          </div>
          {reviewTarget && selected && (
            <p className="muted">确认后，消息和读取的项目材料将发送至 {selected.baseUrl}。</p>
          )}
        </>
      )}
      {kind === 'stop' && (
        <>
          <p>
            停止「{lookup(s, b.id)}」。
            {b.initiator && b.initiator !== b.id
              ? '仅暂停本分支，' + lookup(s, b.initiator) + ' 发起的共享响应继续。'
              : b.active
                ? '将中止本次执行，等待这次响应的分支也会看到中断。'
                : '新的工作将保持暂停。'}
          </p>
          <p className="muted">保留已经写入的历史和队列，取消未生效的摘要与替换。外部操作可能已生效。</p>
        </>
      )}
      {kind === 'pause' &&
        (impact ? (
          <>
            <p>
              「{s.info.name}」的全部 {s.branches.length} 条分支将停止。已生效的文件修改不会撤销。
            </p>
            <p>
              {impact.running.length} 个执行中 · {impact.waiting.length} 个等待中 · {impact.queued}{' '}
              条消息排队 · {impact.pending.length} 个分支有待处理工作
            </p>
          </>
        ) : (
          <Load error={error} />
        ))}
      {kind === 'grant' && (
        <p>
          允许这个会话再调用模型 {quota?.limit} 次，包含任务、摘要和历史问答。已停止的分支需要单独恢复。
        </p>
      )}
    </Modal>
  )
}

export function EditDialog({
  mode,
  from,
  range,
}: {
  mode: Exclude<EditTarget, 'direct'>
  from: Branch
  range: PickRange
}) {
  const control = useDialogControl(from)
  const { snapshot: s, space, writable, read, visit, inspect } = useTree(),
    { notify, dispatch, local } = useSite()
  const submitCompression = useSubmitCompression()
  // 同一次确认只绑定一个操作 ID：回执不明时重复确认复用原请求，由服务端去重。
  const [attempt, setAttempt] = useState<{ key: string; id: string }>()
  const [commandId] = useState(() => crypto.randomUUID())
  const root = mode === 'blank',
    forking = root || mode === 'fork',
    sending = mode === 'sendSummary'
  const live = s.branches.find((x) => x.id === from.id) ?? from
  const [name, setName] = useState(''),
    [model, choose] = useState(from.model)
  const [task, assign] = useState(''),
    [to, send] = useState(''),
    [omit, hide] = useState(false),
    [focus, hint] = useState('')
  const { value: data, error } = useLoad<{ segments: Segment[] }>(
    root ? undefined : range.source,
    (signal) => read({ kind: 'segments', source: range.source }, signal),
  )
  // Keep the original choices. Only the contents of an existing segment can
  // grow before confirmation, never the selection's first or last segment.
  const view = mode === 'replace' ? live.source : range.source
  const changed = view !== range.source
  const refreshed = useLoad<{ segments: Segment[] }>(changed ? view : undefined, (signal) =>
    read({ kind: 'segments', source: view }, signal),
  )
  const latest = new Map(refreshed.value?.segments.map((row) => [row.id, row]))
  const rows = (data?.segments ?? []).map((row) => latest.get(row.id) ?? row)
  const [first, setFirst] = useState(range.first),
    [last, setLast] = useState(range.last ?? range.first)
  // Compression without an explicit range starts with the whole context. Keep the two
  // defaults independent so editing one end does not discard the other.
  const whole = mode === 'replace' && !range.first && !range.last
  const i = first ? rows.findIndex((r) => r.id === first) : whole ? 0 : rows.length - 1
  const j = last ? rows.findIndex((r) => r.id === last) : whole ? rows.length - 1 : i
  const start = rows[i],
    end = rows[j]
  const chosen = rows.slice(forking ? 0 : i, j + 1)
  const stale = changed && chosen.some((row) => !latest.has(row.id))
  const title = { fork: '分叉', blank: '新建分支', replace: '压缩上下文', sendSummary: '发送摘要' }[mode]
  const commit = async () => {
    if (forking) {
      const result = await control({
        kind: 'forkSegment',
        at: root ? 'root' : { view: range.source, segment: end.id },
        name: name.trim() || undefined,
        model: model === from.model ? undefined : model,
        task: task.trim() ? task : undefined,
      })
      if (result.branchId) visit(result.branchId)
    } else {
      const selection = { view: range.source, firstSegment: start.id, lastSegment: end.id }
      if (sending)
        await control({ kind: 'sendSummary', range: selection, to, focus: focus.trim() || undefined })
      else {
        const body = guarded(live, {
          kind: 'replace',
          range: { ...selection, view, confirmed: true },
          mode: omit ? 'omit' : 'summary',
          focus: omit ? undefined : focus.trim() || undefined,
        })
        const span = {
          mode: omit ? ('omit' as const) : ('summary' as const),
          first: i + 1,
          last: j + 1,
          records: chosen.reduce((total, row) => total + row.count, 0),
        }
        const key = JSON.stringify(body)
        // 重新打开弹窗后以相同内容确认，也沿用本实例尚未确认或提交中的原操作。
        const open = activeCompression(local, from.id, s.epoch, body)
        const same = attempt?.key === key
        const operationId = open?.operationId ?? (same ? attempt.id : crypto.randomUUID())
        if (!same) setAttempt({ key, id: operationId })
        const branch = from.id
        dispatch({
          type: 'compressBegin',
          branch,
          operationId,
          command: open?.command ?? 'customReplace',
          commandId: open?.commandId ?? commandId,
          epoch: s.epoch,
        })
        await submitCompression({ branch, operationId, epoch: s.epoch, body, span }, 'dialog')
        return
      }
      notify('已提交摘要，生成后可在分支关系中核对投递。')
    }
  }
  const invalid = !writable || stale || (!root && (!start || !end || j < i)) || (sending && !to)
  const options = contextLabels(s, rows).map(({ choice }, n) => (
    <option key={rows[n].id} value={rows[n].id}>
      {choice}
    </option>
  ))
  return (
    <Modal
      title={title}
      submit={forking ? '创建分支' : sending ? '生成并投递' : omit ? '确认省略' : '确认压缩'}
      disabled={invalid}
      onSubmit={commit}
    >
      <p className="muted">
        {lookup(s, from.id)} ·{' '}
        {root
          ? '从会话起点开始，不继承记录'
          : (view === live.source ? '当前上下文' : '指定版本') + ' ' + short(view)}
      </p>
      {forking && (
        <label className="field">
          分支名称
          <input
            data-focus
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="可选，留空自动命名"
          />
        </label>
      )}
      {!root &&
        (!data ? (
          <Load error={error} />
        ) : (
          <>
            <div className="row field-row context-range">
              {!forking && (
                <label className="field grow">
                  开始位置
                  <select
                    value={start?.id}
                    onChange={(e) => {
                      setFirst(e.target.value)
                      if (rows.findIndex((x) => x.id === e.target.value) > j) setLast(e.target.value)
                    }}
                  >
                    {options}
                  </select>
                </label>
              )}
              <label className="field grow">
                {forking ? '继承到' : '结束位置'}
                <select
                  value={end?.id}
                  onChange={(e) => {
                    setLast(e.target.value)
                    if (forking || rows.findIndex((x) => x.id === e.target.value) < i)
                      setFirst(e.target.value)
                  }}
                >
                  {options}
                </select>
              </label>
            </div>
            <section className="selection-info">
              <div className="row">
                <b>
                  {forking ? '将继承 ' : '已选 '}
                  {recordCount(chosen)}
                </b>
                <span className="grow" />
                {!forking && (
                  <button
                    type="button"
                    onClick={() => {
                      setFirst(rows[0]?.id)
                      setLast(rows.at(-1)?.id)
                    }}
                  >
                    全选
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    inspect({
                      kind: 'source',
                      source: view,
                      branch: from.id,
                      record: end?.last,
                      title: '核对选区结束位置',
                    })
                  }
                >
                  查看出处
                </button>
              </div>
              {chosen.some((x) => x.running) && (
                <p>
                  {forking
                    ? '与发起方共享进行中的响应。新任务会等待这次响应结束。'
                    : '选区含进行中的响应，将等待整组工具结束。'}
                </p>
              )}
              {changed && !refreshed.value && <Load error={refreshed.error} />}
              {stale && refreshed.value && <p>原选区已被替换，请回到当前路径重新选择。</p>}
              {sending && <p>固定所选原文，从当前末端 {short(live.tip.record)} 投递。</p>}
            </section>
          </>
        ))}
      {forking ? (
        <>
          <div className="row start-choices">
            <ModelChoice
              space={space}
              value={model}
              change={choose}
              modelsOnly
              disabled={!space.connections.length}
            />
            <ManageModels />
          </div>
          <TextArea label="首条任务（可选）" placeholder="留空只创建分支" value={task} set={assign} />
        </>
      ) : (
        <>
          {sending ? (
            <Recipient from={from} value={to} set={send} />
          ) : (
            <div className="switches">
              <button type="button" aria-pressed={!omit} onClick={() => hide(false)}>
                摘要压缩
              </button>
              <button type="button" aria-pressed={omit} onClick={() => hide(true)}>
                主动省略
              </button>
            </div>
          )}
          {omit ? (
            <p className="notice">直接替换成省略提示和原文引用，不生成摘要。下一轮不会自动展开原文。</p>
          ) : (
            <TextArea
              label="摘要重点（可选）"
              value={focus}
              set={hint}
              placeholder="例如，保留失败样例和原始错误码"
            />
          )}
        </>
      )}
    </Modal>
  )
}
