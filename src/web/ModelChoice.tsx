import { Check, ChevronLeft, ChevronRight, ChevronUp, Search, X } from 'lucide-react'
import { type KeyboardEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Thinking } from '../core/index.ts'
import { useT } from './i18n.tsx'
import { providerLabel } from './locale.ts'
import { EditModel } from './Models.tsx'
import { levelText } from './thinking.ts'
import type { Space } from './types.ts'
import { Icon, modelName, useDialogs, useHasSettings } from './ui.tsx'

type View = 'main' | 'models' | 'levels'

type Props = {
  space: Space
  value?: string
  thinking?: Thinking
  change: (model: string, thinking?: Thinking) => void
  disabled?: boolean
  next?: boolean
  modelsOnly?: boolean
}

// Keep the list in the top layer, including when its trigger is inside a scrolling dialog.
function positionMenu(menu: HTMLElement, trigger: HTMLElement) {
  const rect = trigger.getBoundingClientRect()
  const viewport = window.visualViewport
  const x = viewport?.offsetLeft ?? 0
  const y = viewport?.offsetTop ?? 0
  const right = x + (viewport?.width ?? innerWidth) - 10
  const bottom = y + (viewport?.height ?? innerHeight) - 10
  const above = rect.top - y - 16
  const below = bottom - rect.bottom - 6
  const up = above >= below
  menu.style.maxWidth = right - x - 10 + 'px'
  menu.style.maxHeight = Math.min(398, Math.max(above, below)) + 'px'
  menu.style.left = Math.max(x + 10, Math.min(rect.left, right - menu.offsetWidth)) + 'px'
  menu.style.top = up ? 'auto' : rect.bottom + 6 + 'px'
  menu.style.bottom = up ? innerHeight - rect.top + 6 + 'px' : 'auto'
}

function ModelList({
  space,
  value,
  select,
  back,
}: Pick<Props, 'space' | 'value'> & {
  select: (id: string) => void
  back?: () => void
}) {
  const tr = useT()
  const [query, search] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const items = useMemo(
    () =>
      space.connections.map((model) => ({
        id: model.id,
        provider: model.provider,
        available: model.available,
        name: modelName(space, model),
      })),
    [space],
  )
  const terms = query.toLowerCase().trim().split(/\s+/)
  const providers = new Map<string, typeof items>()
  for (const item of items) {
    const text = (item.provider + ' ' + providerLabel(item.provider) + ' ' + item.name).toLowerCase()
    if (!terms.every((term) => text.includes(term))) continue
    const group = providers.get(item.provider) ?? []
    group.push(item)
    providers.set(item.provider, group)
  }
  return (
    <>
      <div className="picker-heading">
        {back && (
          <Icon label={tr('models.choice.back')} onClick={back}>
            <ChevronLeft />
          </Icon>
        )}
        <Search />
        <input
          ref={input}
          type="search"
          aria-label={tr('models.choice.search')}
          placeholder={tr('models.choice.searchPlaceholder')}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {query && (
          <Icon
            label={tr('models.choice.clearSearch')}
            onClick={() => {
              search('')
              input.current?.focus()
            }}
          >
            <X />
          </Icon>
        )}
      </div>
      <div className="picker-list">
        {!providers.size && (
          <div className="picker-empty" role="status">
            {tr('models.choice.empty')}
          </div>
        )}
        {Array.from(providers, ([provider, rows]) => (
          <fieldset key={provider}>
            <legend className="picker-provider">{providerLabel(provider)}</legend>
            {rows.map((row) => (
              <button
                type="button"
                data-choice
                key={row.id}
                disabled={!row.available}
                aria-pressed={row.id === value}
                onClick={() => select(row.id)}
              >
                <span>{row.name}</span>
                {!row.available ? (
                  <small>{tr('models.key.missing')}</small>
                ) : (
                  row.id === value && <Check />
                )}
              </button>
            ))}
          </fieldset>
        ))}
      </div>
    </>
  )
}

export function ModelChoice({ space, value, thinking, change, disabled, next, modelsOnly }: Props) {
  const tr = useT()
  const dialogs = useDialogs()
  const model = space.connections.find((c) => c.id === value)
  const configure = useHasSettings() && model?.editable && model.available && model.levels.length === 0
  const level =
    !modelsOnly && model?.available && model.levels.length ? (thinking ?? model.recommended) : undefined
  const name = model ? modelName(space, model) : tr('common.model.choose')
  const prefix = name === model?.model && !name.endsWith('/') ? name.lastIndexOf('/') + 1 : 0
  const label = model
    ? model.available
      ? tr('models.choice.label', { name, provider: providerLabel(model.provider) })
      : tr('models.choice.labelMissingKey', { name, provider: providerLabel(model.provider) })
    : name
  const [view, show] = useState<View>()
  const menu = useRef<HTMLFieldSetElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const open = !!view && !disabled

  function close() {
    show(undefined)
    trigger.current?.focus({ preventScroll: true })
  }
  function back() {
    if (view === 'main' || modelsOnly) return close()
    show('main')
  }
  useLayoutEffect(() => {
    const popover = menu.current
    const anchor = trigger.current
    if (!open || !popover || !anchor) return
    popover.showPopover()
    const place = () => positionMenu(popover, anchor)
    const outside = (event: Event) => {
      const node = event.target
      if (!(node instanceof Node) || popover.contains(node) || anchor.contains(node)) return
      show(undefined)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    window.visualViewport?.addEventListener('resize', place)
    window.visualViewport?.addEventListener('scroll', place)
    return () => {
      popover.hidePopover()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.visualViewport?.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('scroll', place)
    }
  }, [open])
  useLayoutEffect(() => {
    const popover = menu.current
    const anchor = trigger.current
    if (!open || !popover || !anchor) return
    popover.style.height = ''
    positionMenu(popover, anchor)
    // Filtering must not move the search box under the pointer.
    if (view === 'models') popover.style.height = popover.offsetHeight + 'px'
    const focus = view === 'models' ? 'input' : view === 'main' ? 'button' : '[aria-pressed=true]'
    popover.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true })
  }, [open, view])

  function press(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    const rows = Array.from(
      menu.current?.querySelectorAll<HTMLButtonElement>('button[data-choice]:enabled') ?? [],
    )
    const index = event.target instanceof HTMLButtonElement ? rows.indexOf(event.target) : -1
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      back()
    } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault()
      if (!event.repeat) rows[0]?.click()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!rows.length) return
      const down = event.key === 'ArrowDown'
      const position =
        index < 0 ? (down ? 0 : rows.length - 1) : (index + (down ? 1 : -1) + rows.length) % rows.length
      rows[position].focus()
    }
  }

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="model-btn"
        aria-label={tr('models.choice.switchModel')}
        aria-description={
          level ? tr('models.choice.levelDescription', { label, level: levelText[level] }) : label
        }
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled}
        title={label}
        onClick={() => (open ? close() : show(modelsOnly ? 'models' : 'main'))}
      >
        {next && <span>{tr('models.choice.nextTurn')}</span>}
        <span className="cut">
          {prefix > 0 && <span className="model-route">{name.slice(0, prefix)}</span>}
          {name.slice(prefix)}
        </span>
        {model && <span className="provider-name cut">· {providerLabel(model.provider)}</span>}
        {model && !model.available && <span>{tr('models.key.missing')}</span>}
        {level && <span className="model-level">{levelText[level]}</span>}
        <ChevronUp />
      </button>
      {open && (
        <fieldset
          ref={menu}
          id={id}
          popover="manual"
          aria-label={tr('models.choice.menu')}
          className="model-picker"
          data-view={view}
          onKeyDown={press}
        >
          {view === 'main' ? (
            <>
              <button
                type="button"
                data-choice
                aria-label={tr('models.choice.model')}
                aria-description={label}
                onClick={() => show('models')}
              >
                {tr('models.choice.model')}
                <span className="cut" title={label}>
                  {name}
                </span>
                <ChevronRight />
              </button>
              <button
                type="button"
                data-choice
                aria-label={tr('models.choice.reasoning')}
                aria-description={level ? levelText[level] : tr('models.mode.serviceDefault')}
                disabled={!configure && (!level || model?.levels.length === 1)}
                onClick={() => {
                  if (configure) {
                    close()
                    dialogs.open(<EditModel id={model.id} />)
                  } else show('levels')
                }}
              >
                {tr('models.choice.reasoning')}
                <span>
                  {level
                    ? model?.levels.length === 1
                      ? tr('models.choice.levelFixed', { level: levelText[level] })
                      : levelText[level]
                    : tr('models.mode.serviceDefault')}
                </span>
                <ChevronRight />
              </button>
            </>
          ) : view === 'models' ? (
            <ModelList
              space={space}
              value={value}
              back={modelsOnly ? undefined : back}
              select={(id) => {
                close()
                if (id !== value) change(id)
              }}
            />
          ) : (
            <>
              <div className="picker-heading">
                <Icon label={tr('models.choice.back')} onClick={back}>
                  <ChevronLeft />
                </Icon>
                {tr('models.choice.reasoning')}
              </div>
              <div className="picker-list">
                {model?.levels.map((item) => (
                  <button
                    type="button"
                    data-choice
                    key={item}
                    aria-label={levelText[item]}
                    aria-pressed={item === level}
                    onClick={() => {
                      close()
                      if (item !== level) change(model.id, item)
                    }}
                  >
                    <span>
                      {levelText[item]}
                      {item === model.recommended && <small>{tr('models.choice.recommended')}</small>}
                    </span>
                    {item === level && <Check />}
                  </button>
                ))}
              </div>
            </>
          )}
        </fieldset>
      )}
    </>
  )
}
