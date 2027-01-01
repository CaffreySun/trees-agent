import { FilePenLine, PanelLeft, ShieldAlert, ShieldCheck, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { skillLocation } from '../core/skills.ts'
import type { Snapshot } from '../protocol/index.ts'
import { AttachmentItems, useAttachmentInput } from './Attachments.tsx'
import { ComposerBox, type PromptFilter, SuggestionPanel, usePromptMenu } from './ComposerBox.tsx'
import { command, describe, Fault, request, sessionPath, uncertain } from './client.ts'
import { useT } from './i18n.tsx'
import { ModelChoice } from './ModelChoice.tsx'
import { ApprovalNotice } from './Projects.tsx'
import {
  type Draft,
  failedFiles,
  hasAttachments,
  hasDraft,
  type Opening,
  orderedAttachments,
  outgoing,
  uploadingFiles,
} from './state/input.ts'
import { openingCandidates } from './state/menu.ts'
import type { Space } from './types.ts'
import { Icon, useSettingsLauncher, useSite } from './ui.tsx'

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
  const { go, refresh, notify, directory, local, dispatch } = useSite()
  const tr = useT()
  const space = directory.folders.find((f) => f.space.id === target.id)?.space ?? target
  const workspace = space.id
  const draft = local.openings[workspace] ?? { name: '', task: '' }
  const { name, task, operationId } = draft
  const model = draft.model ?? space.model
  const selected = space.connections.find((m) => m.id === model)
  const prepare = (change: Partial<Opening>) =>
    dispatch({ type: 'prepare', workspace, value: { ...draft, model, ...change } })
  const first = hasDraft({ text: task, files: draft.files, attachments: draft.attachments })
  const fallback = orderedAttachments(draft)[0]?.name ?? task.trim().split(/\r?\n/)[0]
  const title = name.trim() || Array.from(fallback).slice(0, 28).join('')
  async function create() {
    if (failedFiles(draft)) throw new Fault('attachment_failed', 409)
    if (uploadingFiles(draft)) throw new Fault('attachment_uploading', 409)
    if (!title) throw new Fault('invalid_request', 422)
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
      const input = outgoing({
        text: task,
        skills: draft.skills,
        mentions: draft.mentions,
        attachments: draft.attachments,
      })
      await command(space, snapshot, { ...input, kind: 'send', to: branch }, child)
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
  }
}

function OpeningComposer({ state, error }: { state: ReturnType<typeof useOpening>; error?: string }) {
  const tr = useT()
  const { space, online, approvals, projectSettings } = useSite()
  const { available: settings, show } = useSettingsLauncher()
  const { draft, selected, prepare, create, first } = state
  const attach = useAttachmentInput(space, draft)
  const ref = useRef<HTMLTextAreaElement>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const { operationId } = draft
  const frozen = !!operationId
  const configured = space.connections.some((m) => m.available)
  const available = !!selected?.available
  const disabled = !space.trusted || (!frozen && !available)
  const adjustProject = space.missingDefault && space.source === 'project'
  const view: Draft = {
    text: draft.task,
    ...(draft.skills?.length ? { skills: draft.skills } : {}),
    ...(draft.mentions?.length ? { mentions: draft.mentions } : {}),
    ...(draft.files?.length ? { files: draft.files } : {}),
    ...(draft.attachments?.length ? { attachments: draft.attachments } : {}),
  }
  const setView = (next: Draft) =>
    prepare({ task: next.text, skills: next.skills, mentions: next.mentions })
  async function submit() {
    if (busy || !online) return
    if (!frozen && (disabled || !available || !first)) return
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
  const menu = usePromptMenu({
    space,
    draft: view,
    setDraft: setView,
    textarea: ref,
    submit: () => void submit(),
    candidates: (token, entries) => openingCandidates(token, space, entries),
  })
  useEffect(() => {
    ref.current?.focus()
  }, [])
  const filters: PromptFilter[] = [
    {
      symbol: '+',
      label: tr('composer.filter.all'),
      placeholder: tr('composer.filter.openingAllPlaceholder'),
    },
    {
      symbol: '@',
      label: tr('composer.filter.filesFolders'),
      placeholder: tr('composer.filter.filesFoldersPlaceholder'),
    },
    {
      symbol: '/',
      label: tr('composer.filter.skills'),
      placeholder: tr('composer.filter.skillsPlaceholder'),
    },
  ]
  const modelMessage =
    !space.trusted || available
      ? undefined
      : !settings
        ? tr('models.settings.restricted')
        : space.missingDefault
          ? tr('app.welcome.missingDefault')
          : space.connections.length
            ? configured
              ? tr('shell.opening.modelUnavailable')
              : tr('app.welcome.needKey')
            : tr('app.welcome.firstModel')
  const modelButton =
    !space.trusted || available ? null : space.connections.length === 0 ? (
      adjustProject ? (
        <button
          type="button"
          className="opening-action"
          disabled={!online || frozen || busy}
          onClick={() => projectSettings(space, 'models')}
        >
          {tr('shell.model.adjustDefault')}
        </button>
      ) : null
    ) : space.missingDefault ? (
      (settings || adjustProject) && (
        <button
          type="button"
          className="opening-action"
          disabled={!online || frozen || busy}
          onClick={() => {
            if (adjustProject) projectSettings(space, 'models')
            else if (settings) show('models')
          }}
        >
          {tr('shell.model.adjustDefault')}
        </button>
      )
    ) : settings ? (
      <button
        type="button"
        className="opening-action"
        disabled={!online || frozen || busy}
        onClick={() => show('models')}
      >
        {selected ? tr('shell.model.addKey') : tr('app.welcome.configure')}
      </button>
    ) : null
  const hasTop = hasAttachments(draft) || !!view.skills?.length || !!view.mentions?.length
  const top = hasTop ? (
    <>
      <AttachmentItems
        space={space}
        files={draft.files}
        attachments={draft.attachments}
        onRetry={frozen || busy ? undefined : attach.retry}
        onRemove={frozen || busy ? undefined : attach.remove}
        onRemoveAttachment={frozen || busy ? undefined : attach.removeAttachment}
      />
      {(!!view.skills?.length || !!view.mentions?.length) && (
        <div className="chips">
          {view.skills?.map((key) => (
            <button
              type="button"
              key={key}
              disabled={frozen || busy}
              onClick={() => setView({ ...view, skills: view.skills?.filter((item) => item !== key) })}
            >
              /{' '}
              {space.skills.find((skill) => skillLocation(skill.id) === skillLocation(key))?.name ??
                tr('composer.skill.changed')}
              <X />
            </button>
          ))}
          {view.mentions?.map((mention) => (
            <span key={mention.id + '/' + mention.span?.[0]} title={mention.id}>
              @ {mention.id}
            </span>
          ))}
        </div>
      )}
    </>
  ) : undefined
  const sendDisabled = !online || busy || frozen || disabled || !available || !first || !!menu.token
  const leading = !space.trusted ? null : space.connections.length ? (
    <ModelChoice
      key={space.id}
      space={space}
      value={selected?.id}
      thinking={draft.thinking}
      disabled={frozen || busy}
      change={(model, thinking) => {
        prepare({ model, thinking })
        ref.current?.focus()
      }}
    />
  ) : settings ? (
    <button
      type="button"
      className="model-btn"
      disabled={!online || frozen || busy}
      onClick={() => show('models')}
    >
      {tr('app.welcome.configure')}
    </button>
  ) : null
  const hasNotices = !!(
    error ||
    problem ||
    modelMessage ||
    operationId ||
    !space.trusted ||
    (space.trusted && !online) ||
    approvals.pending(space).length
  )
  return (
    <ComposerBox
      attach={attach}
      dropLabel={tr('composer.drop')}
      suggestions={<SuggestionPanel menu={menu} filters={filters} />}
      top={top}
      above={
        hasNotices ? (
          <div className="opening-notices">
            <ApprovalNotice />
            {error && (
              <p className="notice negative" role="alert">
                {error}
              </p>
            )}
            {!space.trusted && <p className="notice">{tr('error.untrusted_workspace')}</p>}
            {space.trusted && !online && <p className="notice">{tr('shell.opening.offline')}</p>}
            {modelMessage && (
              <div className="notice opening-status">
                <span>{modelMessage}</span>
                {modelButton}
              </div>
            )}
            {operationId && (
              <div className="notice opening-resume">
                <span>{tr('shell.opening.resumeNotice')}</span>
                <button
                  type="button"
                  className="opening-action"
                  disabled={!online || busy}
                  onClick={() => void submit()}
                >
                  {tr('shell.opening.checkResult')}
                </button>
              </div>
            )}
            {problem && (
              <p className="notice negative" role="alert">
                {problem}
              </p>
            )}
          </div>
        ) : undefined
      }
      textareaRef={ref}
      textarea={{
        label: tr('composer.input.label'),
        placeholder: tr('shell.opening.placeholder'),
        value: draft.task,
        disabled,
        readOnly: frozen || busy,
        bind: menu.bind,
      }}
      add={{
        label: tr('composer.add'),
        expanded: !!menu.shortcut,
        controls: menu.shortcut ? menu.menuId : undefined,
        disabled: disabled || frozen || busy,
        onClick: menu.toggle,
      }}
      leading={leading}
      send={{
        label: tr('composer.send'),
        disabled: sendDisabled,
        onClick: () => void submit(),
      }}
    />
  )
}

export function OpeningPage({ error, compose }: { error?: string; compose?: boolean }) {
  const tr = useT()
  const { space, left, setLeft } = useSite()
  const state = useOpening(space)
  const configured = space.connections.some((m) => m.available)
  const title = !space.trusted
    ? tr('error.untrusted_workspace')
    : compose
      ? tr('shell.session.new')
      : configured
        ? tr('app.welcome.start')
        : tr('app.welcome.connectModel')
  return (
    <main className="welcome opening-page" data-compose={compose ? 'true' : undefined}>
      <Icon label={tr('app.welcome.nav')} className="welcome-nav" onClick={() => setLeft(!left)}>
        <PanelLeft />
      </Icon>
      <section className="opening-body">
        <img src="/icon.svg" width="44" height="44" alt="" />
        <h1>{title}</h1>
        <OpeningComposer key={space.id} state={state} error={error} />
      </section>
    </main>
  )
}
