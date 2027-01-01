import {
  FilePenLine,
  Folder,
  LoaderCircle,
  PanelLeft,
  Settings2,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Snapshot } from '../protocol/index.ts'
import { AttachmentItems, useAttachmentInput } from './Attachments.tsx'
import { command, describe, Fault, request, sessionPath, uncertain } from './client.ts'
import { useT } from './i18n.tsx'
import { ModelChoice } from './ModelChoice.tsx'
import { ApprovalNotice } from './Projects.tsx'
import { failedFiles, type Opening, orderedAttachments, uploadingFiles } from './state/input.ts'
import type { Space } from './types.ts'
import { Icon, lastName, useSettingsLauncher, useSite } from './ui.tsx'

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
  const { available: settings, show } = useSettingsLauncher()
  const adjustProject = space.missingDefault && space.source === 'project'
  const tr = useT()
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
              : (state.configure ?? (() => show('models')))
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
function OpeningForm({
  state,
  compose,
  choice,
  cancel,
}: {
  state: ReturnType<typeof useOpening>
  compose: boolean
  choice: boolean
  cancel: () => void
}) {
  const tr = useT()
  const {
    draft: { name, task, operationId },
    prepare,
    disabled,
    create,
    first,
  } = state
  const attach = useAttachmentInput(state.space, state.draft)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const nameInput = useRef<HTMLInputElement>(null)
  const taskInput = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (compose) nameInput.current?.focus()
  }, [compose])
  async function submit() {
    if (busy || disabled) return
    setBusy(true)
    setProblem('')
    try {
      await create()
    } catch (e) {
      setProblem(describe(e))
    } finally {
      setBusy(false)
    }
  }
  const label = operationId
    ? tr('shell.session.submit.createResume')
    : first
      ? tr('shell.session.submit.createAndSend')
      : tr('shell.session.submit.create')
  return (
    <form
      className={'opening-form' + (attach.dragging ? ' dragging' : '')}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {attach.dragging && (
        <div className="attachment-drop" aria-hidden="true">
          {tr('shell.opening.dropRelease')}
        </div>
      )}
      <p className="row muted opening-path">
        <Folder />
        <span>{state.space.root}</span>
      </p>
      <label className="field">
        {tr('shell.session.name')}
        <input
          ref={nameInput}
          value={name}
          maxLength={200}
          readOnly={!!operationId}
          onChange={(e) => prepare({ name: e.target.value })}
          placeholder={tr('shell.session.namePlaceholder')}
        />
      </label>
      <div className="field attachment-field" {...attach.pass}>
        <label className="field">
          {tr('shell.opening.firstTask')}
          <textarea
            ref={taskInput}
            rows={3}
            readOnly={busy || !!operationId}
            value={task}
            onChange={(e) => prepare({ task: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                if (!e.repeat && first && !operationId) void submit()
              }
            }}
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
      {choice && (
        <div className="row wrap start-choices">
          <Choice state={state} onChoose={() => taskInput.current?.focus()} />
        </div>
      )}
      {operationId && <p className="notice">{tr('shell.opening.resumeNotice')}</p>}
      {problem && (
        <p className="notice negative" role="alert">
          {problem}
        </p>
      )}
      <div className="row wrap opening-actions">
        {!name.trim() && !first && !operationId && (
          <p className="opening-hint">{tr('shell.opening.nameOrTaskHint')}</p>
        )}
        <span className="grow" />
        {compose && (
          <button type="button" className="secondary" onClick={cancel} disabled={busy}>
            {tr('common.cancel')}
          </button>
        )}
        <button type="submit" className="primary" disabled={busy || disabled}>
          {busy ? (
            <>
              <LoaderCircle className="spin" />
              {tr('common.processing')}
            </>
          ) : (
            label
          )}
        </button>
      </div>
    </form>
  )
}

export function OpeningPage({ error, compose }: { error?: string; compose?: boolean }) {
  const tr = useT()
  const { space, online, left, setLeft, directory, go, openingOrigin, projectSettings } = useSite()
  const { available: settings, show } = useSettingsLauncher()
  const state = useOpening(space)
  const { selected, draft } = state
  const configured = space.connections.some((m) => m.available)
  const adjustProject = space.missingDefault && space.source === 'project'
  function cancel() {
    const origin = openingOrigin
    if (!origin) {
      go(space.id, '')
      return
    }
    const folder = directory.folders.find((f) => f.space.id === origin.workspace)
    if (!folder) {
      const first = directory.folders[0]
      go(first?.space.id ?? '', first?.active[0]?.id)
      return
    }
    if (!origin.session) {
      go(folder.space.id, '')
      return
    }
    const available = [...folder.active, ...folder.archive].some((s) => s.id === origin.session)
    if (available) go(folder.space.id, origin.session, origin.branch)
    else go(folder.space.id, folder.active[0]?.id)
  }
  const message = !settings
    ? tr('models.settings.restricted')
    : space.missingDefault
      ? tr('app.welcome.missingDefault')
      : space.connections.length
        ? tr('app.welcome.needKey')
        : tr('app.welcome.firstModel')
  return (
    <main className="welcome opening-page" data-compose={compose ? 'true' : undefined}>
      <Icon label={tr('app.welcome.nav')} className="welcome-nav" onClick={() => setLeft(!left)}>
        <PanelLeft />
      </Icon>
      <section>
        <img src="/icon.svg" width="44" height="44" alt="" />
        <h1>
          {!space.trusted
            ? tr('error.untrusted_workspace')
            : compose
              ? tr('shell.session.new')
              : configured
                ? tr('app.welcome.start')
                : tr('app.welcome.connectModel')}
        </h1>
        <div className="welcome-project row">
          <span className="row muted cut" title={space.root}>
            <Folder />
            <span className="cut">{space.label ?? lastName(space.directory)}</span>
          </span>
          {space.trusted && <Access />}
        </div>
        <ApprovalNotice />
        {error && (
          <p className="negative" role="alert">
            {error}
          </p>
        )}
        {!space.trusted ? (
          <p>{tr('models.settings.restricted')}</p>
        ) : (
          <>
            {!configured ? (
              <>
                <p>{message}</p>
                {(settings || adjustProject) && (
                  <div className="row wrap welcome-actions">
                    {settings && (
                      <button
                        className="primary"
                        type="button"
                        disabled={!online}
                        onClick={() => show('models')}
                      >
                        <Settings2 />
                        {tr('app.welcome.configure')}
                      </button>
                    )}
                    {adjustProject && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={!online}
                        onClick={() => projectSettings(space, 'models')}
                      >
                        {tr('shell.model.adjustDefault')}
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              !selected?.available && !draft.operationId && <p>{tr('shell.opening.modelUnavailable')}</p>
            )}
            <OpeningForm
              key={space.id}
              state={state}
              compose={!!compose}
              choice={configured}
              cancel={cancel}
            />
          </>
        )}
      </section>
    </main>
  )
}
