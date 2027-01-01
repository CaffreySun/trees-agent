import { ChevronDown, LoaderCircle, X } from 'lucide-react'
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Attachment, Delivery } from '../core/index.ts'
import { AttachmentItems, messageSize } from './Attachments.tsx'
import { PendingCompression } from './Compression.tsx'
import { describe, request, uncertain } from './client.ts'
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { t } from './locale.ts'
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
  return (
    (b.actor === 'agent' ? t('composer.queue.agent') : t('composer.queue.you')) +
    (b.from ? ' · ' + name(b.from) : '')
  )
}
function fileNames(attachments?: Attachment[]) {
  return attachments?.length
    ? t('composer.attachments.list', {
        names: attachments.map((x) => x.name).join(t('composer.attachments.separator')),
      })
    : ''
}
function previewText(value: { text: string; attachments?: Attachment[] }) {
  return value.text.trim() ? value.text : fileNames(value.attachments)
}
function queuedPreview(message: Delivery) {
  return [fileNames(message.attachments), message.text].filter(Boolean).join(' · ')
}
function ConfirmBatch({ target: b, items }: { target: Branch; items: Delivery[] }) {
  const tr = useT()
  const { snapshot: s, control, writable } = useTree()
  const batch = b.overflow
  const [count, choose] = useState(batch?.prefix.length || 1)
  if (!batch) return null
  const reference = batch.referenceId
  const active = s.branches.find((x) => x.id === b.id)?.overflow
  const stale = active?.basis !== batch.basis
  const budget = tr(
    batch.budget === 'body'
      ? 'composer.queue.budget.body'
      : batch.budget === 'serialized'
        ? 'composer.queue.budget.serialized'
        : 'composer.queue.budget.model',
  )
  const unit = tr(batch.unit === 'bytes' ? 'composer.queue.unit.bytes' : 'composer.queue.unit.tokens')
  return (
    <Modal
      title={tr(reference ? 'composer.queue.referenceTitle' : 'composer.queue.batchTitle')}
      submit={
        reference ? tr('composer.queue.referenceSubmit') : tr('composer.queue.batchSubmit', { count })
      }
      disabled={!writable || stale}
      onSubmit={() =>
        reference
          ? control({ kind: 'acceptReference', messageId: reference, confirmed: true }, b)
          : control({ kind: 'processPrefix', messages: batch.prefix.slice(0, count) }, b)
      }
    >
      <p>
        {tr('composer.queue.budget', {
          branch: lookup(s, b.id),
          budget,
          input: batch.input?.toLocaleString() ?? '',
          limit: batch.limit?.toLocaleString() ?? '',
          unit,
        })}
      </p>
      {reference ? (
        <p>{tr('composer.queue.referenceHint')}</p>
      ) : (
        <label className="field">
          {tr('composer.queue.processPrefix')}
          <select value={count} onChange={(e) => choose(Number(e.target.value))}>
            {batch.prefix.map((m, i) => (
              <option key={m} value={i + 1}>
                {tr('composer.queue.prefixOption', { count: i + 1 })}
              </option>
            ))}
          </select>
        </label>
      )}
      {items.length > count && (
        <p className="notice">{tr('composer.queue.remaining', { count: items.length - count })}</p>
      )}
      {items.map((m, i) => (
        <details key={m.messageId} className="batch-item">
          <summary>
            <ChevronDown />
            <span>
              <small>
                {tr('composer.queue.batchItem', {
                  index: i + 1,
                  place: tr(i < count ? 'composer.queue.placeNow' : 'composer.queue.placeLater'),
                  sender: sender(m, (id) => lookup(s, id)),
                  chars: messageSize(m),
                })}
              </small>
              <b className="cut">{queuedPreview(m).slice(0, 100)}</b>
            </span>
          </summary>
          {!!m.attachments?.length && (
            <AttachmentItems attachments={m.attachments} label={tr('composer.queue.attachmentsLabel')} />
          )}
          {m.text && <p className="raw">{m.text}</p>}
        </details>
      ))}
      {stale && (
        <p className="negative" role="alert">
          {tr('composer.queue.stale')}
        </p>
      )}
    </Modal>
  )
}

function Pending({ operationId }: { operationId: string }) {
  const tr = useT()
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
      notify(tr('composer.queue.deliveryConfirmed'))
    }
  }, [value, operationId, dispatch, notify, tr])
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
          ? tr('composer.queue.posting')
          : item.state === 'failed'
            ? tr('composer.queue.notPosted')
            : error
              ? tr('composer.queue.noReceipt')
              : tr('composer.queue.checking')}{' '}
        · {previewText(item.draft)}
        {canRetry && !!item.draft.text.trim() && !!item.draft.attachments?.length && (
          <span className="queue-files">{fileNames(item.draft.attachments)}</span>
        )}
      </span>
      {item.draft.text && <CopyText text={item.draft.text} />}
      {canRetry && (
        <button type="button" disabled={sending || !writable} onClick={confirm}>
          {item.state === 'checking' && operationId.endsWith('.first')
            ? tr('composer.queue.confirmFirst')
            : tr('common.retry')}
        </button>
      )}
      {item.state === 'checking' && (
        <button type="button" onClick={() => check((x) => x + 1)}>
          {tr('composer.queue.checkReceipt')}
        </button>
      )}
      {item.state !== 'posting' && (
        <Icon
          label={tr('composer.queue.dismiss')}
          onClick={() => dispatch({ type: 'ack', operationId })}
        >
          <X />
        </Icon>
      )}
    </div>
  )
}
export function Queue() {
  const tr = useT()
  const { branch: b, snapshot: s, control, read, writable, inspect } = useTree()
  const { notify, local } = useSite(),
    { open } = useDialogs()
  // Removing a row can put a different action under the pointer. Browsers can
  // count the second activation on the new target as another single click.
  const queue = useRef<HTMLElement>(null)
  const lastClick = useRef<
    { button: Element; x: number; y: number; at: number; movedAt?: number } | undefined
  >(undefined)
  useEffect(() => {
    function resetOutside(event: PointerEvent) {
      if (event.target instanceof Node && !queue.current?.contains(event.target))
        lastClick.current = undefined
    }
    document.addEventListener('pointerdown', resetOutside, true)
    return () => document.removeEventListener('pointerdown', resetOutside, true)
  }, [])
  // A slow action can remove the clicked control long after the click. Record
  // when it leaves the DOM so a different button that shifts under the pointer
  // stays guarded for the same 500 ms window counted from the shift too.
  useLayoutEffect(() => {
    const last = lastClick.current
    if (last && last.movedAt === undefined && !last.button.isConnected) last.movedAt = performance.now()
  })
  function guardClick(event: MouseEvent) {
    if (!event.detail || !(event.target instanceof Element)) return
    const button = event.target.closest('button')
    if (!button) return
    const { clientX: x, clientY: y } = event
    const at = performance.now()
    const last = lastClick.current
    if (
      event.detail > 1 ||
      (last &&
        last.button !== button &&
        Math.hypot(x - last.x, y - last.y) < 8 &&
        (at - last.at < 500 || (last.movedAt !== undefined && at - last.movedAt < 500)))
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
  const head = items?.[0]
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
      {tr('composer.queue.continue')}
    </button>
  )
  return (
    <section
      ref={queue}
      className="queue"
      aria-label={tr('composer.queue.label')}
      onClickCapture={guardClick}
    >
      {waiting && <p>{tr('composer.queue.waiting', { branch: lookup(s, b.initiator) })}</p>}
      {b.automatic && (
        <p>
          <LoaderCircle className="spin" /> {tr('composer.queue.autoCompacting')}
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
          <p>{tr('composer.queue.paused')}</p>
          {continueButton}
        </div>
      )}
      {work.map((j, i) => (
        <div className="queue-row" key={j.id}>
          <span>
            {j.kind === 'send'
              ? tr('composer.queue.job.send', { to: lookup(s, j.to) })
              : tr(
                  j.kind === 'omit' ? 'composer.compression.omit' : 'composer.compression.summary',
                )}{' '}
            ·{' '}
            {j.error
              ? describe(j.error)
              : j.kind !== 'send' && work.slice(0, i).some((x) => x.kind !== 'send')
                ? tr('composer.queue.job.waitPrev')
                : b.active && j.kind !== 'send'
                  ? tr('composer.queue.job.waitReply')
                  : tr('composer.queue.job.waitQueued')}
          </span>
          {action(b, 'retryJob', j.id) && (
            <button
              type="button"
              disabled={!writable}
              onClick={() => go(control({ kind: 'retryJob', jobId: j.id }))}
            >
              {tr('common.retry')}
            </button>
          )}
          {action(b, 'cancelJob', j.id) && (
            <button
              type="button"
              disabled={!writable}
              onClick={() => go(control({ kind: 'cancelJob', jobId: j.id }))}
            >
              {tr('composer.queue.cancelJob')}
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
      {!!b.queue.length && <small>{tr('composer.queue.heading', { count: b.queue.length })}</small>}
      {!!b.queue.length && !items && <Load error={error} />}
      {items?.map((m, i) => (
        <div className="queue-row" key={m.messageId}>
          <details>
            <summary>
              <ChevronDown />
              {i + 1} · {sender(m, (id) => lookup(s, id))}
              <span className="cut">{queuedPreview(m)}</span>
            </summary>
            {!!m.attachments?.length && (
              <AttachmentItems
                attachments={m.attachments}
                label={tr('composer.queue.attachmentsLabel')}
              />
            )}
            {m.text && <p className="raw">{m.text}</p>}
            {m.from && (
              <button
                type="button"
                onClick={() => inspect({ kind: 'delivery', messageId: m.messageId })}
              >
                {tr('composer.queue.source', { id: short(m.messageId) })}
              </button>
            )}
          </details>
          {action(b, 'cancelDelivery', m.messageId) && (
            <button
              type="button"
              disabled={!writable}
              onClick={() => go(control({ kind: 'cancelDelivery', messageId: m.messageId }))}
            >
              {tr('composer.queue.cancelDelivery')}
            </button>
          )}
        </div>
      ))}
      {continuing && b.queue.length > 0 && <p className="muted">{tr('composer.queue.continueHint')}</p>}
      {b.overflow && !decision && head && (
        <p>
          {head.attachments?.length ? (
            <>
              {tr('composer.queue.attachmentOverflow')}{' '}
              {action(b, 'cancelDelivery', head.messageId) && tr('composer.queue.attachmentResend')}
            </>
          ) : (
            tr('composer.queue.overflow')
          )}
        </p>
      )}
      {(drain || resume || decision) && (
        <div className="row wrap">
          {drain && (
            <button
              type="button"
              className="secondary"
              disabled={!writable}
              onClick={() => go(control({ kind: 'drain' }))}
            >
              {tr('composer.queue.drain')}
            </button>
          )}
          {resume && (
            <button
              type="button"
              className="secondary"
              disabled={!writable}
              onClick={() => go(control({ kind: 'resume' }))}
            >
              {tr('composer.queue.resume')}
            </button>
          )}
          {decision && items && (
            <button
              type="button"
              className="secondary"
              disabled={!writable || items.length !== b.queue.length}
              onClick={() => open(<ConfirmBatch target={b} items={items} />)}
            >
              {tr(
                b.overflow?.referenceId
                  ? 'composer.queue.acceptReference'
                  : 'composer.queue.processPrefixButton',
              )}
            </button>
          )}
        </div>
      )}
    </section>
  )
}
