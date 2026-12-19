import { ChevronDown, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Attachment, Delivery } from '../core/index.ts'
import { AttachmentItems } from './Attachments.tsx'
import { describe, Fault, request, uncertain } from './client.ts'
import { useLoad } from './live.ts'
import {
  compressionError,
  compressionMode,
  modeLabel,
  phaseNotice,
  rangeLabel,
  receiptPhase,
  spanLabel,
} from './state/compression.ts'
import type { Branch } from './types.ts'
import {
  action,
  CopyText,
  Icon,
  Load,
  lookup,
  Modal,
  short,
  useDialogs,
  useSite,
  useTree,
} from './ui.tsx'

function sender(b: Delivery, name: (id: string) => string) {
  return (b.actor === 'agent' ? 'Agent' : '你') + (b.from ? ' · ' + name(b.from) : '')
}
function previewText(value: { text: string; attachments?: Attachment[] }) {
  return (
    value.text ||
    (value.attachments?.length ? '附件：' + value.attachments.map((x) => x.name).join('、') : '')
  )
}
function ConfirmBatch({ target: b, items }: { target: Branch; items: Delivery[] }) {
  const { snapshot: s, control, writable } = useTree()
  const batch = b.overflow
  const [count, choose] = useState(batch?.prefix.length || 1)
  if (!batch) return null
  const reference = batch.referenceId
  const active = s.branches.find((x) => x.id === b.id)?.overflow
  const stale = active?.basis !== batch.basis
  return (
    <Modal
      title={reference ? '接收原文引用' : '按序分批处理'}
      submit={reference ? '确认接收引用' : '确认处理前 ' + count + ' 条'}
      disabled={!writable || stale}
      onSubmit={() =>
        reference
          ? control({ kind: 'acceptReference', messageId: reference, confirmed: true }, b)
          : control({ kind: 'processPrefix', messages: batch.prefix.slice(0, count) }, b)
      }
    >
      <p>
        「{lookup(s, b.id)}」 ·{' '}
        {batch.budget === 'body'
          ? '消息正文上限'
          : batch.budget === 'serialized'
            ? '本地序列化输入预算'
            : '模型输入上限'}{' '}
        {batch.input?.toLocaleString()} / {batch.limit?.toLocaleString()}{' '}
        {batch.unit === 'bytes' ? '字节' : 'token'}
      </p>
      {reference ? (
        <p>
          只将第一条消息的引用写入上下文，完整原文仍保留。Agent
          需要按页读取，接收引用不代表已读完或已执行。
        </p>
      ) : (
        <label className="field">
          本次从队首处理
          <select value={count} onChange={(e) => choose(Number(e.target.value))}>
            {batch.prefix.map((m, i) => (
              <option key={m} value={i + 1}>
                前 {i + 1} 条
              </option>
            ))}
          </select>
        </label>
      )}
      {items.length > count && (
        <p className="notice">剩余 {items.length - count} 条仍排队，后面的补充要求不会进入本轮。</p>
      )}
      {items.map((m, i) => (
        <details key={m.messageId} className="batch-item">
          <summary>
            <ChevronDown />
            <span>
              <small>
                {i + 1}. {i < count ? '本轮' : '留在队列'} · {sender(m, (id) => lookup(s, id))} ·{' '}
                {Array.from(m.text).length} 字
              </small>
              <b className="cut">{previewText(m).slice(0, 100)}</b>
            </span>
          </summary>
          <p className="raw">{m.text}</p>
          {!!m.attachments?.length && <AttachmentItems attachments={m.attachments} label="排队附件" />}
        </details>
      ))}
      {stale && (
        <p className="negative" role="alert">
          队列、模型或上下文已变化，请重新打开预览。
        </p>
      )}
    </Modal>
  )
}

function Pending({ operationId }: { operationId: string }) {
  const { local, dispatch, notify } = useSite()
  const { base, space, writable, command } = useTree()
  const [sending, setSending] = useState(false)
  const item = local.outbox[operationId]
  const path = base + '/operations/' + operationId
  const [tick, check] = useState(0)
  const { value, error, code } = useLoad<{ operationId: string }>(
    writable && item.state === 'checking' ? path : undefined,
    (signal) => request(space.id, path, undefined, signal),
    tick,
  )
  useEffect(() => {
    if (value?.operationId === operationId) {
      dispatch({ type: 'ack', operationId })
      notify('已核对原投递，无需重发。')
    }
  }, [value, operationId, dispatch, notify])
  async function confirm() {
    if (sending || !writable) return
    setSending(true)
    try {
      await command({ kind: 'send', ...item.draft, to: item.branch }, operationId)
      dispatch({ type: 'ack', operationId })
    } catch (e) {
      notify(describe(e))
      check((x) => x + 1)
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="queue-row">
      <span className="cut">
        {item.state === 'posting'
          ? '正在投递'
          : item.state === 'failed'
            ? '未投递'
            : error
              ? '未查到回执，请核对历史'
              : '正在核对'}{' '}
        · {previewText(item.draft)}
      </span>
      <CopyText text={item.draft.text} />
      {code === 'not_found' && item.state === 'checking' && (
        <button type="button" disabled={sending || !writable} onClick={confirm}>
          {operationId.endsWith('.first') ? '确认发送首条' : '按原请求投递'}
        </button>
      )}
      {item.state === 'checking' && (
        <button type="button" onClick={() => check((x) => x + 1)}>
          核对回执
        </button>
      )}
      {item.state !== 'posting' && (
        <Icon label="移除本地提示" onClick={() => dispatch({ type: 'ack', operationId })}>
          <X />
        </Icon>
      )}
    </div>
  )
}
type OperationReply = { operationId?: string; phase?: string; error?: string }

async function readOperation(spaceId: string, base: string, operationId: string) {
  const found = await request<OperationReply>(spaceId, base + '/operations/' + operationId)
  if (found?.operationId !== operationId) throw new Fault('not_found', 404)
  return found
}

function PendingCompression({ operationId }: { operationId: string }) {
  const { snapshot: s, space, base, writable, command, edit } = useTree()
  const { local, dispatch, notify } = useSite()
  const entry = local.compressions[operationId]
  const [sending, setSending] = useState(false)
  if (!entry) return null
  const omit = compressionMode(entry) === 'omit'
  const mode = modeLabel(omit ? 'omit' : 'summary')
  const range = rangeLabel(entry.span)
  // 原服务实例重启后，旧的“未受理”判断失效，必须按新实例重新确认。
  const finding = entry.finding === 'absent' && entry.epoch !== s.epoch ? 'foreign' : entry.finding
  const querying = !!entry.querying
  const drop = () => dispatch({ type: 'compressDrop', branch: entry.branch, operationId })
  async function query() {
    if (querying || !writable || !entry) return
    const branch = entry.branch
    dispatch({ type: 'compressQueryStart', branch, operationId })
    try {
      // 查询只读：只按原操作 ID 读取阶段，绝不提交新请求。
      const found = await readOperation(space.id, base, operationId)
      const phase = receiptPhase(found)
      if (phase === 'done' || phase === 'failed' || phase === 'cancelled') {
        dispatch({ type: 'compressAck', branch, operationId })
        notify(phaseNotice(omit, phase, found.error))
      } else {
        dispatch({ type: 'compressFinding', branch, operationId, finding: 'running' })
        if (phase === 'running')
          notify(omit ? '正在处理主动省略，可稍后重新查询。' : '正在生成摘要，可稍后重新查询。')
      }
    } catch (e) {
      if (e instanceof Fault && e.message === 'not_found') {
        const same = entry.epoch === s.epoch
        dispatch({
          type: 'compressFinding',
          branch,
          operationId,
          finding: same ? 'absent' : 'foreign',
        })
        notify(
          same
            ? omit
              ? '未查到这次主动省略，原对话未变。'
              : '未查到这次压缩，原对话未变。'
            : '服务已重启，这次压缩未受理，请重新确认。',
        )
      } else {
        dispatch({ type: 'compressProblem', branch, operationId, problem: describe(e) })
        notify(describe(e))
      }
    }
  }
  async function resubmit() {
    if (sending || querying || !writable || !entry?.body) return
    const branch = entry.branch
    if (entry.epoch !== s.epoch) {
      dispatch({ type: 'compressFinding', branch, operationId, finding: 'foreign' })
      notify('服务已重启，这次压缩未受理，请重新确认。')
      return
    }
    const body = entry.body
    const epoch = entry.epoch
    setSending(true)
    dispatch({ type: 'compressResend', branch, operationId })
    try {
      // 同一服务实例确认未受理后，用户明确选择才复用原操作 ID、原请求和原实例 epoch。
      const receipt = await command(body, operationId, epoch)
      const phase = receiptPhase(receipt)
      dispatch({ type: 'compressAck', branch, operationId })
      notify(phaseNotice(omit, phase, compressionError(receipt)))
    } catch (e) {
      const stale = e instanceof Fault && e.message === 'stale_range'
      const foreign = e instanceof Fault && e.message === 'stale_epoch'
      if (stale || foreign) {
        dispatch({
          type: 'compressFinding',
          branch,
          operationId,
          finding: stale ? 'stale' : 'foreign',
        })
        notify(describe(e))
      } else if (uncertain(e)) {
        dispatch({ type: 'compressCheck', branch, operationId })
        notify(describe(e))
      } else {
        dispatch({ type: 'compressFail', branch, operationId })
        notify(describe(e))
      }
    } finally {
      setSending(false)
    }
  }
  function reconfirm() {
    drop()
    edit('replace')
  }
  const scope = range ? ' · ' + range : ''
  const full = spanLabel(entry.span, omit ? 'omit' : 'summary')
  const note = entry.problem
    ? '暂时查不到压缩结果 · ' + entry.problem + ' · ' + full
    : finding === 'running'
      ? full + (omit ? ' · 正在处理' : ' · 正在生成摘要')
      : finding === 'absent'
        ? '未查到这次' + (omit ? '主动省略' : '压缩') + '，原对话未变' + scope
        : finding === 'foreign'
          ? '服务已重启，这次压缩未受理，请重新确认' + ' · ' + full
          : finding === 'stale'
            ? '原选区已被替换，请重新确认范围' + ' · ' + full
            : mode + '待核对' + scope
  const busy = querying || sending || !writable
  const showQuery = !finding || finding === 'running'
  const queryLabel = querying ? '正在查询' : finding || entry.problem ? '重新查询' : '查询压缩结果'
  const choose = finding === 'absent' || finding === 'foreign' || finding === 'stale'
  return (
    <div className={'queue-row compress-row' + (choose ? ' has-choices' : '')}>
      <span className="compress-note">{note}</span>
      {showQuery && (
        <button type="button" disabled={busy} onClick={() => void query()}>
          {queryLabel}
        </button>
      )}
      {choose && finding === 'absent' && (
        <button
          type="button"
          className="compress-choice"
          disabled={busy}
          onClick={() => void resubmit()}
        >
          按原范围重新提交
        </button>
      )}
      {choose && finding !== 'absent' && (
        <button type="button" className="compress-choice" onClick={reconfirm}>
          重新确认
        </button>
      )}
      {choose && (
        <button type="button" className="compress-choice" onClick={drop}>
          暂不提交
        </button>
      )}
    </div>
  )
}

export function CompressionSync() {
  const { branch: b, snapshot: s, space, base, writable } = useTree()
  const { local, dispatch, notify } = useSite()
  const signals = useRef(new Map<string, string>())
  const inflight = useRef(new Set<string>())
  const works = b.work ?? []
  const signal =
    s.epoch +
    '|' +
    b.source +
    '|' +
    (b.tip ?? '') +
    '|' +
    works.map((j) => j.id + ':' + j.phase).join(',')
  useEffect(() => {
    if (!writable) return
    for (const entry of Object.values(local.compressions)) {
      if (entry.branch !== b.id || entry.state !== 'unknown' || entry.finding !== 'running') continue
      if (entry.epoch !== s.epoch) continue
      const omit = compressionMode(entry) === 'omit'
      const job = works.find((j) => j.id === entry.operationId)
      if (job) {
        if (job.phase === 'failed') {
          signals.current.delete(entry.operationId)
          dispatch({ type: 'compressAck', branch: b.id, operationId: entry.operationId })
          notify(phaseNotice(omit, 'failed', job.error))
        } else {
          signals.current.set(entry.operationId, signal)
        }
        continue
      }
      const seen = signals.current.get(entry.operationId)
      if (seen === undefined) {
        signals.current.set(entry.operationId, signal)
        continue
      }
      if (seen === signal || inflight.current.has(entry.operationId)) continue
      signals.current.set(entry.operationId, signal)
      inflight.current.add(entry.operationId)
      const branch = b.id
      dispatch({ type: 'compressQueryStart', branch, operationId: entry.operationId })
      void readOperation(space.id, base, entry.operationId)
        .then((found) => {
          const phase = receiptPhase(found)
          if (phase === 'done' || phase === 'failed' || phase === 'cancelled') {
            dispatch({ type: 'compressAck', branch, operationId: entry.operationId })
            notify(phaseNotice(omit, phase, found.error))
          } else {
            dispatch({
              type: 'compressFinding',
              branch,
              operationId: entry.operationId,
              finding: 'running',
            })
          }
        })
        .catch((e) => {
          if (e instanceof Fault && e.message === 'not_found') {
            dispatch({
              type: 'compressFinding',
              branch,
              operationId: entry.operationId,
              finding: 'absent',
            })
            notify(omit ? '未查到这次主动省略，原对话未变。' : '未查到这次压缩，原对话未变。')
          } else {
            dispatch({
              type: 'compressProblem',
              branch,
              operationId: entry.operationId,
              problem: describe(e),
            })
          }
        })
        .finally(() => {
          inflight.current.delete(entry.operationId)
        })
    }
  }, [b.id, s.epoch, signal, writable, local.compressions, works, base, space.id, dispatch, notify])
  return null
}
export function Queue() {
  const { branch: b, snapshot: s, control, read, writable, inspect } = useTree()
  const { notify, local } = useSite(),
    { open } = useDialogs()
  const { value, error } = useLoad<{ items: Delivery[] }>(
    b.queue.length ? b.id + '/' + b.queue.join(',') : undefined,
    (signal) => read({ kind: 'queue', branch: b.id }, signal),
  )
  const items = value?.items
  const pending = Object.keys(local.outbox).filter((key) => local.outbox[key].branch === b.id)
  const checking = Object.values(local.compressions)
    .filter((entry) => entry.branch === b.id && entry.state === 'unknown')
    .map((entry) => entry.operationId)
  const waiting = b.initiator && b.initiator !== b.id
  const resume = action(b, 'resume'),
    drain = action(b, 'drain'),
    continuing = action(b, 'continue')
  const decision = action(b, 'processPrefix') || action(b, 'acceptReference', b.overflow?.referenceId)
  const work = b.work ?? []
  const show =
    checking.length ||
    pending.length ||
    b.queue.length ||
    b.stopped ||
    b.paused ||
    waiting ||
    work.length ||
    b.automatic
  if (!show) return null
  const go = (task: Promise<unknown>) => task.catch((e) => notify(describe(e)))
  return (
    <section className="queue" aria-label="分支工作与队列">
      {waiting && <p>正在等「{lookup(s, b.initiator)}」的共享响应结束。</p>}
      {b.automatic && (
        <p>
          <LoaderCircle className="spin" /> 正在自动压缩早期历史
        </p>
      )}
      {b.stopped && (
        <p className="muted" role="status">
          {describe(b.stopped)}
        </p>
      )}
      {b.paused && !b.stopped && <p>上次退出时仍有未完成工作。发送新消息会一起处理保留的队列。</p>}
      {work.map((j, i) => (
        <div className="queue-row" key={j.id}>
          <span>
            {j.kind === 'send'
              ? '发摘要给「' + lookup(s, j.to) + '」'
              : j.kind === 'omit'
                ? '主动省略'
                : '摘要压缩'}{' '}
            ·{' '}
            {j.error
              ? describe(j.error)
              : j.kind !== 'send' && work.slice(0, i).some((x) => x.kind !== 'send')
                ? '等前一项'
                : b.active && j.kind !== 'send'
                  ? '等当前响应'
                  : '等待生成或提交'}
          </span>
          {action(b, 'retryJob', j.id) && (
            <button
              type="button"
              disabled={!writable}
              onClick={() => go(control({ kind: 'retryJob', jobId: j.id }))}
            >
              重试
            </button>
          )}
          {action(b, 'cancelJob', j.id) && (
            <button
              type="button"
              disabled={!writable}
              onClick={() => go(control({ kind: 'cancelJob', jobId: j.id }))}
            >
              取消操作
            </button>
          )}
        </div>
      ))}
      {checking.map((key) => (
        <PendingCompression key={key} operationId={key} />
      ))}
      {pending.map((key) => (
        <Pending key={key} operationId={key} />
      ))}
      {!!b.queue.length && <small>已投递，等待写入 · {b.queue.length} 条</small>}
      {!!b.queue.length && !items && <Load error={error} />}
      {items?.map((m, i) => (
        <div className="queue-row" key={m.messageId}>
          <details>
            <summary>
              <ChevronDown />
              {i + 1} · {sender(m, (id) => lookup(s, id))}
              <span className="cut">{previewText(m)}</span>
            </summary>
            <p className="raw">{m.text}</p>
            {!!m.attachments?.length && <AttachmentItems attachments={m.attachments} label="排队附件" />}
            {m.from && (
              <button
                type="button"
                onClick={() => inspect({ kind: 'delivery', messageId: m.messageId })}
              >
                查看来源 · {short(m.messageId)}
              </button>
            )}
          </details>
          {action(b, 'cancelDelivery', m.messageId) && (
            <button
              type="button"
              disabled={!writable}
              onClick={() => go(control({ kind: 'cancelDelivery', messageId: m.messageId }))}
            >
              取消排队
            </button>
          )}
        </div>
      ))}
      {continuing && b.queue.length > 0 && (
        <p className="muted">继续原工作会先按旧要求执行一轮。要先看补充，请恢复处理队列。</p>
      )}
      {b.overflow && !decision && <p>队首消息超过预算，可取消自己的消息或换模型。</p>}
      {(drain || continuing || resume || decision) && (
        <div className="row wrap">
          {continuing && (
            <button
              type="button"
              className="secondary"
              disabled={!writable}
              onClick={() => go(control({ kind: 'continue' }))}
            >
              继续原工作
            </button>
          )}
          {drain && (
            <button
              type="button"
              className="secondary"
              disabled={!writable}
              onClick={() => go(control({ kind: 'drain' }))}
            >
              恢复处理队列
            </button>
          )}
          {resume && (
            <button
              type="button"
              className="secondary"
              disabled={!writable}
              onClick={() => go(control({ kind: 'resume' }))}
            >
              解除停止
            </button>
          )}
          {decision && items && (
            <button
              type="button"
              className="secondary"
              disabled={!writable || items.length !== b.queue.length}
              onClick={() => open(<ConfirmBatch target={b} items={items} />)}
            >
              {b.overflow?.referenceId ? '接收原文引用' : '先处理前几条'}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
