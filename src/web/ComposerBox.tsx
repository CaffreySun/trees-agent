import {
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  FileText,
  Folder,
  GitBranch,
  Plus,
  Search,
  X,
} from 'lucide-react'
import {
  type ChangeEvent,
  type ClipboardEvent,
  type CompositionEvent,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { request } from './client.ts'
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import type { Draft, Token } from './state/input.ts'
import { edit, replaceToken, trigger } from './state/input.ts'
import type { Option } from './state/menu.ts'
import type { Folder as Entries, Space } from './types.ts'
import { Icon } from './ui.tsx'

export type PromptFilter = { symbol: '+' | '@' | '/'; label: string; placeholder: string }

type AttachmentPass = {
  onPaste: (e: ClipboardEvent<HTMLElement>) => void
  onDragOver: (e: DragEvent<HTMLElement>) => void
  onDragLeave: (e: DragEvent<HTMLElement>) => void
  onDrop: (e: DragEvent<HTMLElement>) => void
}
export type PromptAttach = { dragging: boolean; pass: AttachmentPass }

type MenuOptions = {
  space: Space
  draft: Draft
  setDraft: (draft: Draft) => void
  textarea: RefObject<HTMLTextAreaElement | null>
  candidates: (token: Token | undefined, entries: Entries | undefined) => Option[]
  submit: () => void
  beforePick?: (item: Option) => boolean
  onPick?: (item: Option, next: Draft, caret: number) => void
}

export function usePromptMenu({
  space,
  draft,
  setDraft,
  textarea,
  candidates,
  submit,
  beforePick,
  onPick,
}: MenuOptions) {
  const list = useRef<HTMLDivElement>(null)
  const query = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const selection = useRef<number | undefined>(undefined)
  const [parent, folder] = useState('.')
  const [pos, move] = useState(0)
  const [index, highlight] = useState(0)
  const [closed, hide] = useState(true)
  const [shortcut, choose] = useState<Token>()
  const menuId = useId()
  const token = shortcut ?? (closed ? undefined : trigger(draft, pos))
  const path = token && token.symbol !== '/' ? '/browse?parent=' + encodeURIComponent(parent) : undefined
  const entries = useLoad<Entries>(path, (signal) => request(space.id, path ?? '', undefined, signal))
  const options = candidates(token, entries.value)
  const selected = Math.min(index, options.length - 1)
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
  const focus = useCallback(() => textarea.current?.focus(), [textarea])
  const close = useCallback(() => {
    choose(undefined)
    hide(true)
    highlight(0)
    folder('.')
  }, [])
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
      if (target === textarea.current && !fromButton) return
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
      textarea.current?.focus()
    }
    document.addEventListener('keydown', onEscape)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('keydown', onEscape)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [visible, fromButton, close, textarea])
  function toggle() {
    close()
    if (shortcut) {
      focus()
      return
    }
    let at = textarea.current?.selectionStart ?? draft.text.length
    for (const m of draft.mentions ?? []) if (m.span && m.span[0] < at && at < m.span[1]) at = m.span[1]
    choose({ symbol: '+', start: at, end: at, query: '' })
  }
  function go(dir: string) {
    folder(dir)
    highlight(0)
    if (shortcut) {
      choose({ ...shortcut, symbol: '@', query: '' })
      query.current?.focus()
    } else focus()
  }
  function pick(item: Option) {
    if (!token) return
    if (beforePick && beforePick(item) === false) return
    const next = replaceToken(draft, token, item)
    const caret = token.end + next.text.length - draft.text.length
    close()
    selection.current = caret
    move(caret)
    if (onPick) onPick(item, next, caret)
    else setDraft(next)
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
    void submit()
  }
  useLayoutEffect(() => {
    const el = textarea.current
    if (!el) return
    if (shortcut?.symbol) query.current?.focus()
    if (selection.current !== undefined) {
      el.focus()
      el.setSelectionRange(selection.current, selection.current)
      selection.current = undefined
    }
    el.style.height = 'auto'
    el.style.height = (draft.text ? Math.min(el.scrollHeight + 1, 220) : 46) + 'px'
  }, [draft.text, shortcut?.symbol, textarea])
  useEffect(() => {
    if (selected >= 0)
      list.current
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  function place(caret: number) {
    selection.current = caret
    move(caret)
  }
  function change(value: string, caret: number) {
    const next = edit(draft, value, caret)
    setDraft(next)
    move(caret)
    hide(false)
    highlight(0)
    if (!trigger(next, caret)) folder('.')
  }
  const bind = {
    onChange: (e: ChangeEvent<HTMLTextAreaElement>) => change(e.target.value, e.target.selectionStart),
    onCompositionStart: (_e: CompositionEvent<HTMLTextAreaElement>) => {
      composing.current = true
    },
    onCompositionEnd: (_e: CompositionEvent<HTMLTextAreaElement>) => {
      composing.current = false
    },
    onSelect: (e: FocusEvent<HTMLTextAreaElement>) => move(e.currentTarget.selectionStart),
    onKeyDown: press,
    ...(!shortcut ? selectionProps : undefined),
  }
  return {
    list,
    query,
    menuId,
    listId,
    token,
    shortcut,
    queryText: shortcut?.query ?? '',
    parent,
    options,
    selected,
    visible,
    fromButton,
    entries,
    path,
    bind,
    selectionProps,
    composing: () => composing.current,
    place,
    close,
    focus,
    go,
    pick,
    press,
    toggle,
    highlight,
    setQuery: (value: string) => {
      if (!shortcut) return
      choose({ ...shortcut, query: value })
      highlight(0)
    },
    setSymbol: (symbol: '+' | '@' | '/') => {
      if (!shortcut) return
      folder('.')
      highlight(0)
      choose({ ...shortcut, symbol })
      query.current?.focus()
    },
  }
}

export type PromptMenu = ReturnType<typeof usePromptMenu>

export function SuggestionPanel({
  menu,
  filters,
  browse,
  extra,
  title,
}: {
  menu: PromptMenu
  filters: PromptFilter[]
  browse?: ReactNode
  extra?: ReactNode
  title?: (item: Option) => string | undefined
}) {
  const tr = useT()
  const { token, shortcut, options, selected, parent, entries, path } = menu
  if (!token) return null
  return (
    <div className="suggestions" ref={menu.list} id={menu.menuId}>
      {shortcut && (
        <div className="filter-options">
          <div className="row filter-search">
            <Search />
            <input
              ref={menu.query}
              className="grow"
              aria-label={tr('composer.filter.label')}
              {...menu.selectionProps}
              placeholder={filters.find((f) => f.symbol === shortcut.symbol)?.placeholder}
              autoComplete="off"
              spellCheck={false}
              value={shortcut.query}
              onChange={(e) => menu.setQuery(e.target.value)}
              onKeyDown={menu.press}
            />
            <Icon
              label={tr('composer.filter.close')}
              onClick={() => {
                menu.close()
                menu.focus()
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
                onClick={() => menu.setSymbol(symbol)}
              >
                {symbol !== '+' && <span aria-hidden="true">{symbol}</span>}
                {label}
              </button>
            ))}
          </fieldset>
          {browse}
          {extra}
        </div>
      )}
      <div className="suggestion-list" key={token.symbol + parent + token.query}>
        {token.symbol === '@' && parent !== '.' && (
          <button type="button" onClick={() => menu.go(parent.split('/').slice(0, -1).join('/') || '.')}>
            <ArrowLeft />
            {parent}
          </button>
        )}
        {!!options.length && (
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: Arrow keys select rows in this grid. Directory rows also have an independent browse button.
          <table role="grid" aria-label={tr('composer.suggestions')} id={menu.listId}>
            <tbody>
              {options.map((x, i) => (
                <tr
                  key={x.kind + '/' + x.id}
                  id={menu.listId + '-' + i}
                  aria-selected={selected === i}
                  onFocus={() => menu.highlight(i)}
                >
                  <td>
                    {x.group !== options[i - 1]?.group && <small>{x.group}</small>}
                    <div className="option row" data-active={selected === i}>
                      <button
                        type="button"
                        className="grow"
                        title={title?.(x)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => menu.pick(x)}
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
                          onClick={() => menu.go(x.id)}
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
  )
}

export function ComposerBox({
  attach,
  dropLabel,
  suggestions,
  top,
  above,
  below,
  textareaRef,
  textarea,
  add,
  leading,
  actionsExtra,
  trailing,
  send,
}: {
  attach: PromptAttach
  dropLabel: string
  suggestions?: ReactNode
  top?: ReactNode
  above?: ReactNode
  below?: ReactNode
  textareaRef: RefObject<HTMLTextAreaElement | null>
  textarea: {
    label: string
    placeholder: string
    value: string
    readOnly?: boolean
    disabled?: boolean
    bind: {
      onChange: (e: ChangeEvent<HTMLTextAreaElement>) => void
      onCompositionStart: (e: CompositionEvent<HTMLTextAreaElement>) => void
      onCompositionEnd: (e: CompositionEvent<HTMLTextAreaElement>) => void
      onSelect: (e: FocusEvent<HTMLTextAreaElement>) => void
      onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => void
      'aria-autocomplete'?: 'list'
      'aria-haspopup'?: 'grid'
      'aria-controls'?: string
      'aria-activedescendant'?: string
    }
  }
  add: {
    label: string
    expanded: boolean
    controls?: string
    onClick: () => void
    disabled?: boolean
  }
  leading?: ReactNode
  actionsExtra?: ReactNode
  trailing?: ReactNode
  send: { label: string; disabled: boolean; onClick: () => void }
}) {
  return (
    <div className="compose-wrap">
      <div className="content-width">
        {above}
        <div className={'compose' + (attach.dragging ? ' dragging' : '')} {...attach.pass}>
          {attach.dragging && (
            <div className="attachment-drop" aria-hidden="true">
              {dropLabel}
            </div>
          )}
          {suggestions}
          {top ? <div className="compose-top">{top}</div> : null}
          <textarea
            aria-label={textarea.label}
            ref={textareaRef}
            value={textarea.value}
            rows={1}
            readOnly={textarea.readOnly}
            disabled={textarea.disabled}
            placeholder={textarea.placeholder}
            {...textarea.bind}
          />
          <button
            type="button"
            className="icon compose-add"
            aria-label={add.label}
            title={add.label}
            aria-expanded={add.expanded}
            aria-controls={add.controls}
            disabled={add.disabled}
            onClick={add.onClick}
          >
            <Plus />
          </button>
          <div className="row compose-actions">
            {leading}
            {actionsExtra}
            <span className="grow" />
            {trailing}
            <Icon
              label={send.label}
              disabled={send.disabled}
              onClick={(e) => {
                if (e.detail > 1) return
                send.onClick()
              }}
              className="send"
            >
              <ArrowUp />
            </Icon>
          </div>
        </div>
        {below}
      </div>
    </div>
  )
}
