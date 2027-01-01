import { useEffect, useRef, useState } from 'react'
import { MessageField, useDialogMessage } from './Attachments.tsx'
import { useSubmitCompression } from './Compression.tsx'
import { Fault, uncertain } from './client.ts'
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { ModelChoice } from './ModelChoice.tsx'
import { activeCompression, hasDraft } from './state/input.ts'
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
  useSettingsLauncher,
  useSite,
  useTree,
} from './ui.tsx'

function ManageModels() {
  const tr = useT()
  const { available, show } = useSettingsLauncher()
  if (!available) return null
  return (
    <button type="button" className="secondary" onClick={() => show('models')}>
      {tr('composer.controls.manageModels')}
    </button>
  )
}
function Recipient({ from, value, set }: { from: Branch; value: string; set: (s: string) => void }) {
  const tr = useT()
  const { snapshot: s } = useTree()
  return (
    <label className="field">
      {tr('composer.controls.recipient')}
      <select required value={value} onChange={(e) => set(e.target.value)}>
        <option value="" disabled>
          {tr('composer.controls.recipientPlaceholder')}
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
  const tr = useT()
  const control = useDialogControl(from)
  const { snapshot: s, writable, space } = useTree(),
    { notify } = useSite()
  const [to, set] = useState('')
  const draft = useDialogMessage(space)
  return (
    <Modal
      title={tr('composer.controls.direct.title')}
      submit={tr('composer.controls.direct.submit')}
      disabled={!to || !hasDraft(draft.input) || draft.blocked || !writable}
      onSubmit={async () => {
        await control({ kind: 'sendDirect', to, ...draft.input })
        notify(tr('composer.controls.direct.sent', { branch: lookup(s, to) }))
      }}
    >
      <p>{tr('composer.controls.direct.hint', { branch: lookup(s, from.id) })}</p>
      <Recipient from={from} value={to} set={set} />
      <MessageField
        draft={draft}
        label={tr('composer.controls.message')}
        placeholder={tr('composer.controls.direct.placeholder')}
      />
    </Modal>
  )
}
type ActionKind = 'stop' | 'rename' | 'model' | 'pause' | 'grant'
export function ControlDialog({ kind, target: b }: { kind: ActionKind; target: Branch }) {
  const tr = useT()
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
  const title = tr(
    (
      {
        stop: 'composer.stop',
        rename: 'composer.controls.rename',
        model: 'composer.model.switch',
        pause: 'composer.controls.pause',
        grant: 'composer.controls.grant',
      } as const
    )[kind],
  )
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
          ? tr('composer.controls.submitStop')
          : kind === 'grant'
            ? tr('composer.controls.submitGrant')
            : kind === 'model' && reviewTarget
              ? tr('composer.controls.submitService')
              : tr('composer.controls.submitSave')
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
          {tr('composer.controls.branchName')}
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
              {tr(
                b.modelTarget ? 'composer.controls.review.changed' : 'composer.controls.review.missing',
                { branch: lookup(s, b.id) },
              )}
            </p>
          ) : (
            <p>{tr('composer.controls.model.nextOnly', { branch: lookup(s, b.id) })}</p>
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
            <p className="muted">
              {tr('composer.controls.model.confirmTarget', { url: selected.baseUrl })}
            </p>
          )}
        </>
      )}
      {kind === 'stop' && (
        <>
          <p>
            {tr(
              b.initiator && b.initiator !== b.id
                ? 'composer.controls.stop.shared'
                : b.active
                  ? 'composer.controls.stop.active'
                  : 'composer.controls.stop.idle',
              { branch: lookup(s, b.id), initiator: lookup(s, b.initiator) },
            )}
          </p>
          <p className="muted">{tr('composer.controls.stop.keep')}</p>
        </>
      )}
      {kind === 'pause' &&
        (impact ? (
          <>
            <p>
              {tr('composer.controls.pause.message', {
                name: s.info.name,
                count: s.branches.length,
              })}
            </p>
            <p>
              {tr('composer.controls.pause.impact', {
                running: impact.running.length,
                waiting: impact.waiting.length,
                queued: impact.queued,
                pending: impact.pending.length,
              })}
            </p>
          </>
        ) : (
          <Load error={error} />
        ))}
      {kind === 'grant' && <p>{tr('composer.controls.grant.message', { limit: quota?.limit ?? '' })}</p>}
    </Modal>
  )
}

export function BranchDelete({ id }: { id: string }) {
  const tr = useT()
  const { snapshot: s, space, writable, control } = useTree()
  const { go, online, notify } = useSite()
  const { close } = useDialogs()
  const b = s.branches.find((x) => x.id === id)
  useEffect(() => {
    if (!b) close()
  }, [b, close])
  if (!b) return null
  const only = s.branches.length <= 1
  const running = b.busy
  const readOnly = space.readOnly
  const next = s.branches.find((x) => x.id !== b.id)?.id ?? ''
  const submit = running ? tr('shell.branch.delete.stopAndSubmit') : tr('shell.branch.delete.submit')
  return (
    <Modal
      title={tr('shell.branch.delete.title')}
      submit={submit}
      danger
      disabled={!online || !writable || readOnly || only}
      onSubmit={async () => {
        const intent = {
          kind: 'deleteBranch' as const,
          confirmed: true as const,
          ...(running ? { stop: true as const } : {}),
        }
        await control(intent, b)
        notify(tr('shell.branch.notify.delete'))
        go(space.id, s.sessionId, next)
      }}
    >
      <h3>{b.name}</h3>
      {only && <p className="negative">{tr('shell.branch.delete.only')}</p>}
      {readOnly && !only && <p className="negative">{tr('shell.branch.delete.readOnly')}</p>}
      {running && !only && !readOnly && (
        <p className="negative" role="alert">
          {tr('shell.branch.delete.running')}
        </p>
      )}
      {!only && <p className="negative">{tr('shell.branch.delete.warning')}</p>}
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
  const tr = useT()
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
  const task = useDialogMessage(space)
  const [to, send] = useState(''),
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
  const title = tr(
    (
      {
        fork: 'composer.edit.title.fork',
        blank: 'composer.edit.title.blank',
        replace: 'composer.edit.title.replace',
        sendSummary: 'composer.sendSummary',
      } as const
    )[mode],
  )
  const commit = async () => {
    if (forking) {
      const result = await control({
        kind: 'forkSegment',
        at: root ? 'root' : { view: range.source, segment: end.id },
        name: name.trim() || undefined,
        model: model === from.model ? undefined : model,
        task: task.input.attachments?.length
          ? task.input
          : task.input.text.trim()
            ? task.input.text
            : undefined,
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
      notify(tr('composer.edit.summarySubmitted'))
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
      submit={
        forking
          ? tr('composer.edit.submit.fork')
          : sending
            ? tr('composer.edit.submit.sendSummary')
            : tr(omit ? 'composer.edit.submit.omit' : 'composer.edit.submit.compact')
      }
      disabled={invalid || (forking && task.blocked)}
      onSubmit={commit}
    >
      <p className="muted">
        {lookup(s, from.id)} ·{' '}
        {root
          ? tr('composer.edit.fromRoot')
          : view === live.source
            ? tr('composer.edit.currentView')
            : tr('composer.edit.versionView', { id: short(view) })}
      </p>
      {forking && (
        <label className="field">
          {tr('composer.controls.branchName')}
          <input
            data-focus
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={tr('composer.edit.namePlaceholder')}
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
                  {tr('composer.edit.start')}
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
                {tr(forking ? 'composer.edit.inheritTo' : 'composer.edit.end')}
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
                  {tr(forking ? 'composer.edit.inheritCount' : 'composer.edit.selectedCount', {
                    records: recordCount(chosen),
                  })}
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
                    {tr('composer.edit.selectAll')}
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
                      title: tr('composer.edit.checkEndTitle'),
                    })
                  }
                >
                  {tr('composer.edit.viewSource')}
                </button>
              </div>
              {chosen.some((x) => x.running) && (
                <p>{tr(forking ? 'composer.edit.sharedRunning' : 'composer.edit.runningInSelection')}</p>
              )}
              {changed && !refreshed.value && <Load error={refreshed.error} />}
              {stale && refreshed.value && <p>{tr('error.stale_range')}</p>}
              {sending && <p>{tr('composer.edit.sendSummaryHint', { id: short(live.tip.record) })}</p>}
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
          <MessageField
            draft={task}
            label={tr('composer.edit.firstTask')}
            placeholder={tr('composer.edit.firstTaskPlaceholder')}
          />
        </>
      ) : (
        <>
          {sending ? (
            <Recipient from={from} value={to} set={send} />
          ) : (
            <div className="switches">
              <button type="button" aria-pressed={!omit} onClick={() => hide(false)}>
                {tr('composer.compression.summary')}
              </button>
              <button type="button" aria-pressed={omit} onClick={() => hide(true)}>
                {tr('composer.compression.omit')}
              </button>
            </div>
          )}
          {omit ? (
            <p className="notice">{tr('composer.edit.omitNotice')}</p>
          ) : (
            <TextArea
              label={tr('composer.edit.focus')}
              value={focus}
              set={hint}
              placeholder={tr('composer.edit.focusPlaceholder')}
            />
          )}
        </>
      )}
    </Modal>
  )
}
