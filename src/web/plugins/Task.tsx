import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Delivery, Receipt } from '../../core/index.ts'
import type { Snapshot } from '../../protocol/index.ts'
import type { PluginRequest, TaskReceipt } from '../../protocol/plugins.ts'
import { MessageField, useDialogMessage } from '../Attachments.tsx'
import { command, describe, Fault, request, sessionPath, uncertain } from '../client.ts'
import { useT } from '../i18n.tsx'
import { hasDraft } from '../state/input.ts'
import type { Branch, LocalFolder, Space } from '../types.ts'
import { action, Dialogs, Load, lookup, Modal, modelTitle, useSite } from '../ui.tsx'

type Sent = { session: string; branch: string; operationId: string }
type Task = Extract<PluginRequest, { kind: 'task' }>

export function sessionName(folder: LocalFolder, id: string) {
  const sessions = [...folder.active, ...folder.archive]
  const item = sessions.find((s) => s.id === id)
  if (!item) return id
  return sessions.some((s) => s.id !== id && s.name === item.name)
    ? item.name + ' · ' + id.slice(0, 6)
    : item.name
}

function signature(target: Branch) {
  return action(target, 'model')?.guard
}

async function delivery(space: Space, sent: Sent, receipt?: Receipt): Promise<TaskReceipt> {
  const { session, branch, operationId } = sent
  const path = sessionPath(session)
  const saved = receipt ?? (await request<Receipt>(space, path + '/operations/' + operationId))
  if (saved.operationId !== operationId || !saved.messageId) throw new Fault('incomplete_reply')
  const item = await request<Delivery>(
    space,
    path + '/deliveries/' + encodeURIComponent(saved.messageId),
  )
  if (item.to !== branch || item.messageId !== saved.messageId) throw new Fault('incomplete_reply')
  return { session, branch, status: item.state }
}

// A handoff never enters the ordinary composer outbox. It has its own uploads
// and operation ID, and recovery only reads that operation and its delivery.
export function TaskDialog({
  task,
  folder,
  name,
  finish,
}: {
  task: Task
  folder: LocalFolder
  name: string
  finish: (value: TaskReceipt) => void
}) {
  const { space } = folder
  const { online, refresh } = useSite()
  const tr = useT()
  const draft = useDialogMessage(space, task.text)
  const [session, select] = useState(task.session ?? '')
  const [branch, pick] = useState(task.branch ?? '')
  const [snapshot, show] = useState<Snapshot>()
  const [error, fail] = useState('')
  const [changed, review] = useState(false)
  const [pending, wait] = useState<Sent>()
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = online
    return () => {
      mounted.current = false
    }
  }, [online])
  const problem = useRef<string | undefined>(undefined)
  const { id, grant } = space
  const listed = folder.active.find((s) => s.id === session)
  const current = snapshot?.sessionId === session ? snapshot : undefined
  const target = current?.branches.find((b) => b.id === branch)
  const connection = space.connections.find((c) => c.id === target?.model)
  const ready = !!connection?.available && connection.modelTarget === target?.modelTarget
  const unavailable =
    !!session &&
    (!listed || current?.info.archived || current?.storagePending || (current && branch && !target))
  useEffect(() => {
    if (!session || !online) return
    const controller = new AbortController()
    request<Snapshot>(
      { id, grant },
      sessionPath(session) + '/snapshot',
      undefined,
      controller.signal,
    ).then(
      (value) => {
        if (!controller.signal.aborted) show(value)
      },
      (err) => {
        if (!controller.signal.aborted) fail(describe(err))
      },
    )
    return () => controller.abort()
  }, [id, grant, session, online])
  const blocked =
    !online ||
    busy ||
    !!unavailable ||
    !target ||
    !signature(target) ||
    !ready ||
    changed ||
    draft.blocked ||
    !hasDraft(draft.input)

  function cancel() {
    if (sending.current) return
    const why = problem.current
    finish({
      session: session || undefined,
      branch: branch || undefined,
      status: pending ? 'unknown' : why ? 'failed' : 'cancelled',
      reason: why,
    })
  }
  function reset() {
    fail('')
    review(false)
    problem.current = undefined
  }
  async function check(sent: Sent, receipt?: Receipt) {
    try {
      const result = await delivery(space, sent, receipt)
      refresh()
      finish(result)
    } catch {
      problem.current = 'unknown'
      wait(sent)
    }
  }
  async function send() {
    if (sending.current || !online) return
    if (!pending && (blocked || !target || !current)) return
    sending.current = true
    setBusy(true)
    try {
      if (pending) return await check(pending)
      if (!target || !current) return
      reset()
      const next = await request<Snapshot>(space, sessionPath(session) + '/snapshot')
      if (!mounted.current) return
      const actual = next.branches.find((b) => b.id === branch)
      show(next)
      if (!actual || next.info.archived || next.storagePending || next.sessionId !== session) {
        problem.current = 'stale_action'
        fail(tr('plugins.cannotSend'))
        return
      }
      if (
        next.epoch !== current.epoch ||
        signature(actual) !== signature(target) ||
        !signature(actual)
      ) {
        review(true)
        refresh()
        return
      }
      const operationId = crypto.randomUUID()
      const sent = { session, branch, operationId }
      let receipt: Receipt | undefined
      try {
        receipt = await command(space, next, { kind: 'send', to: branch, ...draft.input }, operationId)
      } catch (e) {
        if (!uncertain(e)) throw e
      }
      await check(sent, receipt)
    } catch (e) {
      problem.current = e instanceof Fault ? e.message : 'stale_action'
      fail(describe(e))
      refresh()
      if (e instanceof Fault && e.message === 'model_changed') {
        review(true)
        request<Snapshot>(space, sessionPath(session) + '/snapshot').then(show, () => {})
      }
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return (
    <Dialogs onDismiss={cancel}>
      <Modal
        title={tr('plugins.task')}
        medium
        foot={
          <button
            type="button"
            className="primary"
            disabled={pending ? !online || busy : blocked}
            onClick={(e) => {
              if (e.detail <= 1) void send()
            }}
          >
            {tr(busy ? 'common.processing' : pending ? 'plugins.check' : 'plugins.send')}
          </button>
        }
      >
        <strong>{tr('plugins.origin', { name })}</strong>
        <p className="path">{space.root}</p>
        <p className="muted">{tr('plugins.taskHint')}</p>
        <fieldset disabled={busy || !!pending} className="settings-fields">
          <label className="field">
            {tr('plugins.session')}
            <select
              data-focus
              value={session}
              onChange={(e) => {
                select(e.target.value)
                pick('')
                show(undefined)
                reset()
              }}
            >
              <option disabled value="">
                {tr('plugins.chooseSession')}
              </option>
              {session && !listed && (
                <option disabled value={session}>
                  {sessionName(folder, session)}
                </option>
              )}
              {folder.active.map((s) => (
                <option value={s.id} key={s.id}>
                  {sessionName(folder, s.id)}
                </option>
              ))}
            </select>
          </label>
          {session && !current && !error && <Load />}
          {session && (
            <label className="field">
              {tr('plugins.branch')}
              <select
                value={branch}
                onChange={(e) => {
                  pick(e.target.value)
                  reset()
                }}
              >
                <option disabled value="">
                  {tr('plugins.chooseBranch')}
                </option>
                {branch && !target && (
                  <option disabled value={branch}>
                    {branch}
                  </option>
                )}
                {current?.branches.map((b) => (
                  <option value={b.id} key={b.id}>
                    {lookup(current, b.id)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {target && (
            <p className="path">
              {tr('plugins.model')} · <b>{modelTitle(space, target.model)}</b>
            </p>
          )}
          {(unavailable || (target && !ready)) && (
            <p className="negative" role="alert">
              {tr(unavailable ? 'plugins.cannotSend' : 'plugins.noModel')}
            </p>
          )}
          {changed && (
            <div className="notice" role="alert">
              {tr('plugins.modelChanged')}
              <button type="button" className="secondary" disabled={!ready} onClick={reset}>
                {tr('plugins.acceptModel')}
              </button>
            </div>
          )}
          <MessageField
            draft={draft}
            label={tr('plugins.taskBody')}
            placeholder={tr('plugins.taskBody')}
          />
        </fieldset>
        {error && (
          <p role="alert" className="negative">
            {error}
          </p>
        )}
        {pending && (
          <p role="alert" className="notice">
            {tr('plugins.unknown')} <code>{pending.operationId}</code>
          </p>
        )}
      </Modal>
    </Dialogs>
  )
}
