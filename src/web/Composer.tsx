import { ChevronRight, Plug, Square, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { skillLocation } from '../core/skills.ts'
import { AttachmentItems, useAttachmentInput } from './Attachments.tsx'
import { ComposerBox, SuggestionPanel, usePromptMenu } from './ComposerBox.tsx'
import { useSubmitCompression } from './Compression.tsx'
import { ContextUsage } from './ContextUsage.tsx'
import { ControlDialog } from './Controls.tsx'
import { describe, uncertain } from './client.ts'
import { useT } from './i18n.tsx'
import { McpBrowse } from './McpBrowse.tsx'
import { ModelChoice } from './ModelChoice.tsx'
import { Action } from './plugins/Action.tsx'
import { CommandPanel, useCommandChoices } from './plugins/Command.tsx'
import { usePlugins } from './plugins/context.ts'
import { InputFeedback } from './plugins/InputFeedback.tsx'
import { commandKey, viewKey } from './plugins/state.ts'
import { Queue } from './Queue.tsx'
import {
  type Draft,
  failedFiles,
  hasDraft,
  outgoing,
  type PendingCommand,
  pendingCompression,
  uploadingFiles,
} from './state/input.ts'
import { candidates, commandText } from './state/menu.ts'
import type { EditTarget, Segment } from './types.ts'
import { action, guarded, Icon, lookup, useDialogs, useSite, useTree } from './ui.tsx'

const filterSymbols = ['+', '@', '/'] as const
const filterText = {
  '+': ['composer.filter.all', 'composer.filter.allPlaceholder'],
  '@': ['composer.filter.filesBranches', 'composer.filter.filesBranchesPlaceholder'],
  '/': ['composer.filter.commands', 'composer.filter.commandsPlaceholder'],
} as const

export function Composer() {
  const tr = useT()
  const { branch: b, space, snapshot: s, edit: launch, command, writable, control, read } = useTree()
  const { dispatch, local, notify } = useSite()
  const { open } = useDialogs()
  const filters = filterSymbols.map((symbol) => ({
    symbol,
    label: tr(filterText[symbol][0]),
    placeholder: tr(filterText[symbol][1]),
  }))
  const draft = local.drafts[b.id] ?? { text: '' }
  const submitCompression = useSubmitCompression()
  const attach = useAttachmentInput(space, draft, b.id)
  const ref = useRef<HTMLTextAreaElement>(null)
  const { navigation, selectCommand } = usePlugins()
  const { options: pluginOptions, quick, choices } = useCommandChoices()
  const selectedCommand = navigation.command
  const currentChoice =
    selectedCommand && choices.find((choice) => commandKey(choice) === commandKey(selectedCommand))
  const extra = quick.filter((entry) => !entry.view.command)
  const model = space.connections.find((m) => m.id === b.model)
  const reviewTarget = model && model.modelTarget !== b.modelTarget
  const hasModel = model?.available && !reviewTarget
  // The command receipt can arrive before the feed shows the new model and guard.
  const [modelVersion, expectModel] = useState<number | 'pending'>(0)
  const switching = modelVersion === 'pending' || s.version < modelVersion
  const next =
    b.executionModel &&
    (b.executionModel !== b.model || b.executionThinking !== (b.thinking ?? model?.recommended))
  const sending = useRef<Draft | undefined>(undefined)
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const pending = pendingCompression(local, b.id, draft)
  const samePending = !!pending
  const locked = busy || samePending
  const set = (draft: Draft) => dispatch({ type: 'edit', branch: b.id, draft })
  const menu = usePromptMenu({
    space,
    draft,
    setDraft: set,
    textarea: ref,
    submit: () => void send(),
    candidates: (token, entries) => candidates(token, space, s, entries, pluginOptions),
    beforePick: (item) => {
      if (item.kind === 'command') {
        if (!writable) return false
        if (
          (item.id === 'fork' || item.id === 'replace' || item.id === 'customReplace') &&
          !b.tip.record
        ) {
          notify(tr('composer.notice.noContent'))
          return false
        }
        if (item.id === 'direct' && s.branches.length < 2) {
          notify(tr('composer.notice.singleBranch'))
          return false
        }
      }
      return true
    },
    onPick: (item, next, caret) => {
      const choice = item.kind === 'command' && choices.find((choice) => commandKey(choice) === item.id)
      if (choice && ref.current) {
        set(next)
        selectCommand(choice, { element: ref.current, draft: next, branch: b.id, at: caret })
        return
      }
      if (item.kind === 'command' && (item.id === 'replace' || item.id === 'customReplace')) {
        set({ ...next, command: item.id as PendingCommand, commandId: crypto.randomUUID() })
        return
      }
      set(next)
      if (item.kind === 'command') launch(item.id as EditTarget)
    },
  })
  const { token, shortcut, close } = menu
  function browseMcp() {
    if (!shortcut) return
    const at = shortcut.start
    close()
    ref.current?.focus()
    open(
      <McpBrowse
        branch={b.id}
        insert={(text) => {
          const current = ref.current
          if (!current) return
          const start = current.value === draft.text ? at : current.value.length
          const value = (start ? '\n\n' : '') + text + (start < current.value.length ? '\n\n' : '')
          menu.place(start + value.length)
          dispatch({ type: 'insert', branch: b.id, at: start, text: value })
        }}
      />,
    )
  }
  async function compressAll() {
    if (submitting.current || samePending) return
    if (!b.tip.record) {
      notify(tr('composer.notice.noContent'))
      return
    }
    const operationId = crypto.randomUUID()
    const commandId = draft.commandId ?? crypto.randomUUID()
    submitting.current = true
    setBusy(true)
    dispatch({
      type: 'compressBegin',
      branch: b.id,
      operationId,
      command: draft.command ?? 'replace',
      commandId,
      epoch: s.epoch,
    })
    try {
      const data = await read<{ source: string; segments: Segment[] }>({
        kind: 'segments',
        source: b.source,
      })
      const first = data.segments[0],
        last = data.segments.at(-1)
      if (!first || !last) {
        dispatch({ type: 'compressFail', branch: b.id, operationId })
        notify(tr('composer.notice.noContent'))
        return
      }
      const body = guarded(b, {
        kind: 'replace',
        range: { view: data.source, firstSegment: first.id, lastSegment: last.id, confirmed: true },
        mode: 'summary',
      })
      const span = {
        mode: 'summary' as const,
        first: 1,
        last: data.segments.length,
        records: data.segments.reduce((total, row) => total + row.count, 0),
      }
      await submitCompression({ branch: b.id, operationId, epoch: s.epoch, body, span }, 'command')
    } catch (e) {
      dispatch({ type: 'compressFail', branch: b.id, operationId })
      notify(describe(e))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  async function send() {
    if (!writable || switching || token || menu.composing() || submitting.current || samePending) return
    if (draft.command === 'customReplace') {
      if (!b.tip.record) {
        notify(tr('composer.notice.noContent'))
        return
      }
      set({ ...draft, command: undefined, commandId: undefined })
      launch('replace', { source: b.source })
      ref.current?.focus()
      return
    }
    if (draft.command === 'replace') {
      await compressAll()
      return
    }
    if (!hasDraft(draft)) return
    if (failedFiles(draft)) {
      notify(tr('error.attachment_failed'))
      return
    }
    if (uploadingFiles(draft)) {
      notify(tr('error.attachment_uploading'))
      return
    }
    if (!hasModel) {
      open(<ControlDialog target={b} kind="model" />)
      return
    }
    if (sending.current === draft) return
    const input = outgoing(draft)
    const op = crypto.randomUUID()
    const branch = b.id
    sending.current = draft
    dispatch({ type: 'begin', branch, operationId: op, draft: input })
    close()
    ref.current?.focus()
    try {
      await command({ ...input, kind: 'send', to: branch }, op)
      dispatch({ type: 'ack', operationId: op })
    } catch (e) {
      dispatch({ type: uncertain(e) ? 'uncertain' : 'failed', operationId: op })
      notify(uncertain(e) ? tr('composer.notice.uncertain') : describe(e))
    } finally {
      if (sending.current === draft) sending.current = undefined
    }
  }
  const stop = action(b, 'stop') && !!(b.active || b.jobs?.length || b.automatic)
  const hasTop = !!(
    draft.files?.length ||
    draft.attachments?.length ||
    draft.skills?.length ||
    draft.mentions?.length ||
    draft.command
  )
  const top = hasTop ? (
    <>
      <AttachmentItems
        files={draft.files}
        attachments={draft.attachments}
        onRetry={attach.retry}
        onRemove={attach.remove}
        onRemoveAttachment={attach.removeAttachment}
      />
      {(!!draft.skills?.length || !!draft.mentions?.length || !!draft.command) && (
        <div className="chips">
          {draft.command && (
            <button
              type="button"
              className="command-tag"
              aria-label={tr('composer.command.remove', {
                command: commandText(draft.command).label,
              })}
              title={tr('composer.command.removeHint')}
              onClick={() => set({ ...draft, command: undefined, commandId: undefined })}
            >
              / {commandText(draft.command).label}
              <span>
                {pending?.state === 'unknown'
                  ? tr('composer.command.pendingCheck')
                  : commandText(draft.command).hint}
              </span>
              <X />
            </button>
          )}
          {draft.skills?.map((key) => (
            <button
              type="button"
              key={key}
              onClick={() => set({ ...draft, skills: draft.skills?.filter((s) => s !== key) })}
            >
              /{' '}
              {space.skills.find((s) => skillLocation(s.id) === skillLocation(key))?.name ??
                tr('composer.skill.changed')}
              <X />
            </button>
          ))}
          {draft.mentions?.map((m) => (
            <span key={m.id + '/' + m.span?.[0]} title={m.id}>
              @ {m.kind === 'branch' ? lookup(s, m.id) : m.id}
            </span>
          ))}
        </div>
      )}
    </>
  ) : undefined
  const browse =
    space.trusted && !space.readOnly ? (
      <button type="button" className="mcp-browse" disabled={!writable || locked} onClick={browseMcp}>
        <Plug />
        {tr('mcp.browse')}
        <ChevronRight />
      </button>
    ) : null
  const extraPanel =
    extra.length && shortcut?.symbol !== '@' ? (
      <div className="plugin-extra">
        <small>{tr('plugins.actions')}</small>
        {extra.map((entry) => (
          <Action key={viewKey(entry)} entry={entry} close={close} inline />
        ))}
      </div>
    ) : null
  return (
    <ComposerBox
      attach={attach}
      dropLabel={tr('composer.drop')}
      suggestions={
        <SuggestionPanel
          menu={menu}
          filters={filters}
          browse={browse}
          extra={extraPanel}
          title={(x) => (pluginOptions.some((option) => option.id === x.id) ? x.hint : undefined)}
        />
      }
      top={top}
      above={
        <>
          <Queue />
          {selectedCommand && currentChoice && (
            <CommandPanel key={selectedCommand.key} selection={selectedCommand} choice={currentChoice} />
          )}
          <InputFeedback slot="above" />
        </>
      }
      below={<InputFeedback slot="status" />}
      textareaRef={ref}
      textarea={{
        label: tr('composer.input.label'),
        placeholder: b.active
          ? tr('composer.input.placeholderQueued')
          : tr('composer.input.placeholderIdle'),
        value: draft.text,
        bind: menu.bind,
      }}
      add={{
        label: tr('composer.add'),
        expanded: !!shortcut,
        controls: shortcut ? menu.menuId : undefined,
        onClick: menu.toggle,
      }}
      leading={
        reviewTarget || !space.connections.some((c) => c.available) ? (
          <button
            type="button"
            className="model-btn"
            aria-label={tr('composer.model.switch')}
            disabled={!writable || switching}
            onClick={() => open(<ControlDialog target={b} kind="model" />)}
          >
            {reviewTarget ? tr('composer.model.review') : tr('composer.model.configure')}
          </button>
        ) : (
          <ModelChoice
            key={b.id + '/' + b.model}
            space={space}
            value={b.model}
            thinking={b.thinking}
            next={!!next}
            disabled={!writable || switching}
            change={async (model, thinking) => {
              expectModel('pending')
              try {
                const receipt = await control({ kind: 'model', model, thinking }, b)
                expectModel(receipt.version)
                ref.current?.focus()
              } catch (e) {
                expectModel(0)
                notify(describe(e))
              }
            }}
          />
        )
      }
      actionsExtra={
        quick.length ? (
          <div className="plugin-quick">
            {quick.map((entry) => (
              <Action key={viewKey(entry)} entry={entry} />
            ))}
          </div>
        ) : null
      }
      trailing={
        <>
          {model && !reviewTarget && <ContextUsage model={model} />}
          {stop && (
            <Icon
              label={tr('composer.stop')}
              className="stop"
              disabled={!writable}
              onClick={() => open(<ControlDialog target={b} kind="stop" />)}
            >
              <Square />
            </Icon>
          )}
        </>
      }
      send={{
        label: tr('composer.send'),
        disabled: (!hasDraft(draft) && !draft.command) || !writable || switching || !!token || locked,
        onClick: () => void send(),
      }}
    />
  )
}
