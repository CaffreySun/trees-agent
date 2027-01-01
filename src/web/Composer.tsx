import {
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  FileText,
  Folder,
  GitBranch,
  Plug,
  Plus,
  Search,
  Square,
  X,
} from 'lucide-react'
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { skillLocation } from '../core/skills.ts'
import { AttachmentItems, useAttachmentInput } from './Attachments.tsx'
import { useSubmitCompression } from './Compression.tsx'
import { ContextUsage } from './ContextUsage.tsx'
import { ControlDialog } from './Controls.tsx'
import { describe, request, uncertain } from './client.ts'
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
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
  edit,
  failedFiles,
  hasDraft,
  outgoing,
  type PendingCommand,
  pendingCompression,
  replaceToken,
  type Token,
  trigger,
  uploadingFiles,
} from './state/input.ts'
import { candidates, commandText, type Option } from './state/menu.ts'
import type { EditTarget, Folder as Entries, Segment } from './types.ts'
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
  const ref = useRef<HTMLTextAreaElement>(null),
    list = useRef<HTMLDivElement>(null)
  const [parent, folder] = useState('.'),
    [pos, move] = useState(0),
    [index, highlight] = useState(0),
    [closed, hide] = useState(true)
  const [shortcut, choose] = useState<Token>()
  const menuId = useId()
  const query = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const selection = useRef<number | undefined>(undefined)
  const token = shortcut ?? (closed ? undefined : trigger(draft, pos))
  const path = token && token.symbol !== '/' ? '/browse?parent=' + encodeURIComponent(parent) : undefined
  const entries = useLoad<Entries>(path, (signal) => request(space.id, path ?? '', undefined, signal))
  const { navigation, selectCommand } = usePlugins()
  const { options: pluginOptions, quick, choices } = useCommandChoices()
  const selectedCommand = navigation.command
  const currentChoice =
    selectedCommand && choices.find((choice) => commandKey(choice) === commandKey(selectedCommand))
  const extra = quick.filter((entry) => !entry.view.command)
  const options = candidates(token, space, s, entries.value, pluginOptions)
  const model = space.connections.find((m) => m.id === b.model)
  const reviewTarget = model && model.modelTarget !== b.modelTarget
  const hasModel = model?.available && !reviewTarget
  // The command receipt can arrive before the feed shows the new model and guard.
  const [modelVersion, expectModel] = useState<number | 'pending'>(0)
  const switching = modelVersion === 'pending' || s.version < modelVersion
  const next =
    b.executionModel &&
    (b.executionModel !== b.model || b.executionThinking !== (b.thinking ?? model?.recommended))
  const selected = Math.min(index, options.length - 1)
  const sending = useRef<Draft | undefined>(undefined)
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const pending = pendingCompression(local, b.id, draft)
  const samePending = !!pending
  const locked = busy || samePending
  const set = (draft: Draft) => dispatch({ type: 'edit', branch: b.id, draft })
  const close = useCallback(() => {
    choose(undefined)
    hide(true)
    highlight(0)
    folder('.')
  }, [])
  function toggleMenu() {
    close()
    if (shortcut) {
      ref.current?.focus()
      return
    }
    let at = ref.current?.selectionStart ?? draft.text.length
    for (const m of draft.mentions ?? []) if (m.span && m.span[0] < at && at < m.span[1]) at = m.span[1]
    choose({ symbol: '+', start: at, end: at, query: '' })
  }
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
          selection.current = start + value.length
          move(selection.current)
          dispatch({ type: 'insert', branch: b.id, at: start, text: value })
        }}
      />,
    )
  }
  const visible = !!token
  const fromButton = !!shortcut
  const listId = menuId + '-items'
  const selectionProps =
    visible && selected >= 0
      ? {
          'aria-autocomplete': 'list' as const,
          'aria-haspopup': 'grid' as const,
          'aria-controls': listId,
          'aria-activedescendant': listId + '-' + selected,
        }
      : undefined
  useEffect(() => {
    if (!visible) return
    function outside(e: Event) {
      const target = e.target
      if (
        !(target instanceof Element) ||
        list.current?.contains(target) ||
        (list.current?.querySelector('.plugin-extra') && target.closest('dialog,.plugin-popup')) ||
        target.closest('.compose-add')
      )
        return
      if (target === ref.current && !fromButton) return
      close()
    }
    function onEscape(e: globalThis.KeyboardEvent) {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        e.isComposing ||
        composing.current ||
        e.keyCode === 229
      )
        return
      e.preventDefault()
      close()
      ref.current?.focus()
    }
    document.addEventListener('keydown', onEscape)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('keydown', onEscape)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [visible, fromButton, close])
  function go(dir: string) {
    folder(dir)
    highlight(0)
    if (shortcut) {
      choose({ ...shortcut, symbol: '@', query: '' })
      query.current?.focus()
    } else ref.current?.focus()
  }
  function pick(item: Option) {
    if (!token) return
    if (item.kind === 'command') {
      if (!writable) return
      if (
        (item.id === 'fork' || item.id === 'replace' || item.id === 'customReplace') &&
        !b.tip.record
      ) {
        notify(tr('composer.notice.noContent'))
        return
      }
      if (item.id === 'direct' && s.branches.length < 2) {
        notify(tr('composer.notice.singleBranch'))
        return
      }
    }
    const next = replaceToken(draft, token, item)
    const caret = token.end + next.text.length - draft.text.length
    close()
    const choice = item.kind === 'command' && choices.find((choice) => commandKey(choice) === item.id)
    if (choice && ref.current) {
      set(next)
      selection.current = caret
      move(caret)
      selectCommand(choice, { element: ref.current, draft: next, branch: b.id, at: caret })
      return
    }
    if (item.kind === 'command' && (item.id === 'replace' || item.id === 'customReplace')) {
      set({ ...next, command: item.id as PendingCommand, commandId: crypto.randomUUID() })
      selection.current = caret
      move(caret)
      ref.current?.focus()
      return
    }
    set(next)
    selection.current = caret
    move(caret)
    if (item.kind === 'command') launch(item.id as EditTarget)
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (shortcut?.symbol) query.current?.focus()
    if (selection.current !== undefined) {
      el.focus()
      el.setSelectionRange(selection.current, selection.current)
      selection.current = undefined
    }
    el.style.height = 'auto'
    el.style.height = (draft.text ? Math.min(el.scrollHeight + 1, 220) : 46) + 'px'
  }, [draft.text, shortcut?.symbol])
  useEffect(() => {
    if (selected >= 0)
      list.current
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.scrollIntoView({ block: 'nearest' })
  }, [selected])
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
    if (!writable || switching || token || composing.current || submitting.current || samePending) return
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
  function press(e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) {
    if (e.nativeEvent.isComposing || composing.current || e.keyCode === 229) return
    if (token) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        if (options.length)
          highlight((selected + options.length + (e.key === 'ArrowDown' ? 1 : -1)) % options.length)
        return
      }
      if (
        e.key === 'ArrowRight' &&
        options[selected]?.folder &&
        (shortcut ? e.currentTarget.selectionStart === shortcut.query.length : pos === draft.text.length)
      ) {
        e.preventDefault()
        go(options[selected].id)
        return
      }
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    if (e.repeat) return
    if (token) {
      if (options[selected]) pick(options[selected])
      return
    }
    void send()
  }
  const stop = action(b, 'stop') && !!(b.active || b.jobs?.length || b.automatic)
  return (
    <div className="compose-wrap">
      <div className="content-width">
        <Queue />
        {selectedCommand && currentChoice && (
          <CommandPanel key={selectedCommand.key} selection={selectedCommand} choice={currentChoice} />
        )}
        <InputFeedback slot="above" />
        <div className={'compose' + (attach.dragging ? ' dragging' : '')} {...attach.pass}>
          {attach.dragging && (
            <div className="attachment-drop" aria-hidden="true">
              {tr('composer.drop')}
            </div>
          )}
          {token && (
            <div className="suggestions" ref={list} id={menuId}>
              {shortcut && (
                <div className="filter-options">
                  <div className="row filter-search">
                    <Search />
                    <input
                      ref={query}
                      className="grow"
                      aria-label={tr('composer.filter.label')}
                      {...selectionProps}
                      placeholder={filters.find((f) => f.symbol === shortcut.symbol)?.placeholder}
                      autoComplete="off"
                      spellCheck={false}
                      value={shortcut.query}
                      onChange={(e) => {
                        choose({ ...shortcut, query: e.target.value })
                        highlight(0)
                      }}
                      onKeyDown={press}
                    />
                    <Icon
                      label={tr('composer.filter.close')}
                      onClick={() => {
                        close()
                        ref.current?.focus()
                      }}
                    >
                      <X />
                    </Icon>
                  </div>
                  <fieldset className="row filter-categories" aria-label={tr('composer.filter.scope')}>
                    {filters.map(({ symbol, label }) => (
                      <button
                        type="button"
                        key={symbol}
                        aria-pressed={shortcut.symbol === symbol}
                        onClick={() => {
                          folder('.')
                          highlight(0)
                          choose({ ...shortcut, symbol })
                          query.current?.focus()
                        }}
                      >
                        {symbol !== '+' && <span aria-hidden="true">{symbol}</span>}
                        {label}
                      </button>
                    ))}
                  </fieldset>
                  {space.trusted && !space.readOnly && (
                    <button
                      type="button"
                      className="mcp-browse"
                      disabled={!writable || locked}
                      onClick={browseMcp}
                    >
                      <Plug />
                      {tr('mcp.browse')}
                      <ChevronRight />
                    </button>
                  )}
                  {!!extra.length && shortcut.symbol !== '@' && (
                    <div className="plugin-extra">
                      <small>{tr('plugins.actions')}</small>
                      {extra.map((entry) => (
                        <Action key={viewKey(entry)} entry={entry} close={close} inline />
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="suggestion-list" key={token.symbol + parent + token.query}>
                {token.symbol === '@' && parent !== '.' && (
                  <button
                    type="button"
                    onClick={() => go(parent.split('/').slice(0, -1).join('/') || '.')}
                  >
                    <ArrowLeft />
                    {parent}
                  </button>
                )}
                {!!options.length && (
                  // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: Arrow keys select rows in this grid. Directory rows also have an independent browse button.
                  <table role="grid" aria-label={tr('composer.suggestions')} id={listId}>
                    <tbody>
                      {options.map((x, i) => (
                        <tr
                          key={x.kind + '/' + x.id}
                          id={listId + '-' + i}
                          aria-selected={selected === i}
                          onFocus={() => highlight(i)}
                        >
                          <td>
                            {x.group !== options[i - 1]?.group && <small>{x.group}</small>}
                            <div className="option row" data-active={selected === i}>
                              <button
                                type="button"
                                className="grow"
                                title={
                                  pluginOptions.some((option) => option.id === x.id) ? x.hint : undefined
                                }
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => pick(x)}
                              >
                                {x.kind === 'branch' ? (
                                  <GitBranch />
                                ) : x.kind === 'path' ? (
                                  x.folder ? (
                                    <Folder />
                                  ) : (
                                    <FileText />
                                  )
                                ) : (
                                  <span>/</span>
                                )}
                                <span className="cut">{x.label}</span>
                                <span className="muted cut">{x.hint}</span>
                              </button>
                              {x.folder && (
                                <Icon
                                  label={tr('composer.suggestion.enterFolder', { name: x.label })}
                                  onClick={() => go(x.id)}
                                >
                                  <ChevronRight />
                                </Icon>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {!options.length && (
                  <small>
                    {entries.error ??
                      (path && !entries.value
                        ? tr('composer.suggestion.readingFolder')
                        : tr('composer.suggestion.empty'))}
                  </small>
                )}
              </div>
            </div>
          )}
          {(!!draft.files?.length ||
            !!draft.attachments?.length ||
            !!draft.skills?.length ||
            !!draft.mentions?.length ||
            !!draft.command) && (
            <div className="compose-top">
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
            </div>
          )}
          <textarea
            aria-label={tr('composer.input.label')}
            {...(!shortcut && selectionProps)}
            ref={ref}
            value={draft.text}
            rows={1}
            placeholder={
              b.active ? tr('composer.input.placeholderQueued') : tr('composer.input.placeholderIdle')
            }
            onChange={(e) => {
              const next = edit(draft, e.target.value, e.target.selectionStart)
              set(next)
              move(e.target.selectionStart)
              hide(false)
              highlight(0)
              if (!trigger(next, e.target.selectionStart)) folder('.')
            }}
            onCompositionStart={() => {
              composing.current = true
            }}
            onCompositionEnd={() => {
              composing.current = false
            }}
            onSelect={(e) => move(e.currentTarget.selectionStart)}
            onKeyDown={press}
          />
          <button
            type="button"
            className="icon compose-add"
            aria-label={tr('composer.add')}
            title={tr('composer.add')}
            aria-expanded={!!shortcut}
            aria-controls={shortcut ? menuId : undefined}
            onClick={toggleMenu}
          >
            <Plus />
          </button>
          <div className="row compose-actions">
            {reviewTarget || !space.connections.some((c) => c.available) ? (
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
            )}
            {!!quick.length && (
              <div className="plugin-quick">
                {quick.map((entry) => (
                  <Action key={viewKey(entry)} entry={entry} />
                ))}
              </div>
            )}
            <span className="grow" />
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
            <Icon
              label={tr('composer.send')}
              disabled={
                (!hasDraft(draft) && !draft.command) || !writable || switching || !!token || locked
              }
              onClick={(e) => {
                if (e.detail > 1) return
                void send()
              }}
              className="send"
            >
              <ArrowUp />
            </Icon>
          </div>
        </div>
        <InputFeedback slot="status" />
      </div>
    </div>
  )
}
