import { ChevronDown, LoaderCircle, X } from 'lucide-react'
import { type MouseEvent, useEffect, useRef, useState } from 'react'
import type { Attachment, Delivery } from '../core/index.ts'
import { AttachmentItems } from './Attachments.tsx'
import { PendingCompression } from './Compression.tsx'
import { describe, request, uncertain } from './client.ts'
import { useLoad } from './live.ts'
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
function fileNames(attachments?: Attachment[]) {
  return attachments?.length ? '附件：' + attachments.map((x) => x.name).join('、') : ''
}
function previewText(value: { text: string; attachments?: Attachment[] }) {
  return value.text || fileNames(value.attachments)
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
  const canRetry =
    (code === 'not_found' && item.state === 'checking') ||
    (item.state === 'failed' && !!item.draft.attachments?.length)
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
      if (item.state === 'failed' && uncertain(e)) dispatch({ type: 'uncertain', operationId })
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
        {canRetry && !!item.draft.text && !!item.draft.attachments?.length && (
          <span className="queue-files">{fileNames(item.draft.attachments)}</span>
        )}
      </span>
      {item.draft.text && <CopyText text={item.draft.text} />}
      {canRetry && (
        <button type="button" disabled={sending || !writable} onClick={confirm}>
          {item.state === 'checking' && operationId.endsWith('.first') ? '确认发送首条' : '重试'}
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
export function Queue() {
  const { branch: b, snapshot: s, control, read, writable, inspect } = useTree()
  const { notify, local } = useSite(),
    { open } = useDialogs()
  // Removing a row can put a different action under the pointer. Browsers can
  // count the second activation on the new target as another single click.
  const queue = useRef<HTMLElement>(null)
  const lastClick = useRef<{ button: Element; x: number; y: number; at: number } | undefined>(undefined)
  useEffect(() => {
    function resetOutside(event: PointerEvent) {
      if (event.target instanceof Node && !queue.current?.contains(event.target))
        lastClick.current = undefined
    }
    document.addEventListener('pointerdown', resetOutside, true)
    return () => document.removeEventListener('pointerdown', resetOutside, true)
  }, [])
  function guardClick(event: MouseEvent) {
    if (!event.detail || !(event.target instanceof Element)) return
    const button = event.target.closest('button')
    if (!button) return
    const { clientX: x, clientY: y, timeStamp: at } = event
    const last = lastClick.current
    if (
      event.detail > 1 ||
      (last && last.button !== button && at - last.at < 500 && Math.hypot(x - last.x, y - last.y) < 8)
    ) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    lastClick.current = { button, x, y, at }
  }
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
  const continueButton = continuing && (
    <button
      type="button"
      className="secondary"
      disabled={!writable}
      onClick={() => go(control({ kind: 'continue' }))}
    >
      继续
    </button>
  )
  return (
    <section ref={queue} className="queue" aria-label="分支工作与队列" onClickCapture={guardClick}>
      {waiting && <p>正在等「{lookup(s, b.initiator)}」的共享响应结束。</p>}
      {b.automatic && (
        <p>
          <LoaderCircle className="spin" /> 正在自动压缩早期历史
        </p>
      )}
      {b.stopped && (
        <div className="row wrap">
          <p className="muted" role="status">
            {describe(b.stopped)}
          </p>
          {continueButton}
        </div>
      )}
      {b.paused && !b.stopped && (
        <div className="row wrap">
          <p>上次退出时仍有未完成工作。发送新消息会一起处理保留的队列。</p>
          {continueButton}
        </div>
      )}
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
        <p className="muted">点「继续」会先按旧要求执行一轮。要先看补充，请恢复处理队列。</p>
      )}
      {b.overflow && !decision && <p>队首消息超过预算，可取消自己的消息或换模型。</p>}
      {(drain || resume || decision) && (
        <div className="row wrap">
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
