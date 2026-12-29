import { X } from 'lucide-react'
import { useRef, useState } from 'react'
import { useT } from '../i18n.tsx'
import { t } from '../locale.ts'
import type { Option } from '../state/menu.ts'
import { Icon, useSite } from '../ui.tsx'
import { OutputView, Pending } from './Card.tsx'
import { usePlugins } from './context.ts'
import {
  type CommandChoice,
  commandKey,
  commands,
  currentBranch,
  entries,
  type SelectedCommand,
} from './state.ts'
import { useOperation } from './useOperation.ts'
import { Versions } from './Versions.tsx'

export function useCommandChoices() {
  const { active } = usePlugins()
  const target = currentBranch(useSite())
  const choices = commands(active, target)
  const quick = entries(active, 'toolbar', target)
  const options: Option[] = choices.map((choice) => {
    const { command, plugin } = choice
    const alias = quick.find(
      (v) => v.plugin.instance === plugin.instance && v.view.command === command.name,
    )
    return {
      id: commandKey(choice),
      kind: 'command',
      group: t('plugins.actions'),
      label: command.name + (command.name !== command.title ? ' · ' + command.title : ''),
      hint: [plugin.name, alias?.view.title, command.usage, command.description]
        .filter(Boolean)
        .join(' · '),
    }
  })
  return { options, quick, choices }
}

export function CommandPanel({
  selection,
  choice,
}: {
  selection: SelectedCommand
  choice: CommandChoice
}) {
  const operation = useOperation()
  const { selectCommand } = usePlugins()
  const { online } = useSite()
  const tr = useT()
  const { command, plugin } = choice
  const { name, title, description, usage, fields } = command
  const [values, edit] = useState<Record<string, string>>({})
  const editing = useRef(false)
  const [version, accept] = useState(selection.version ?? null)
  const [anchor, update] = useState(selection.anchor)
  const [error, fail] = useState('')
  const form = useRef<HTMLFormElement>(null)
  function dismiss() {
    selectCommand()
    selection.anchor?.element.focus()
  }
  function run() {
    if (!online || operation.busy || !form.current?.reportValidity()) return
    const args: Record<string, unknown> = Object.create(null)
    for (const field of fields ?? []) {
      const input = values[field.name]
      if (!input?.trim()) {
        if (field.required) {
          fail(tr('plugins.paramsRequired'))
          return
        }
        continue
      }
      args[field.name] = field.type === 'number' ? Number(input) : input
    }
    fail('')
    void operation.run({ ...choice, version }, { kind: 'command', name, args }, anchor).then((step) => {
      if (step?.kind === 'done') {
        editing.current = false
        if (step.version !== undefined) accept(step.version)
      }
    })
  }
  const result = operation.result?.kind === 'done' ? operation.result : undefined
  return (
    <form
      className="plugin-command"
      ref={form}
      aria-label={tr('plugins.parameters')}
      onSubmit={(e) => {
        e.preventDefault()
        run()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          dismiss()
        }
      }}
    >
      <header className="row wrap">
        <strong>
          /{name} · {title}
        </strong>
        <small className="grow">{plugin.name}</small>
        <Versions owner={choice} />
        <Icon label={tr('common.close')} onClick={dismiss}>
          <X />
        </Icon>
      </header>
      {description && <p>{description}</p>}
      {usage && <code>{usage}</code>}
      <div className="row wrap plugin-fields">
        {fields?.map((field) => {
          const props = {
            id: selection.key + '-' + field.name,
            required: field.required,
            disabled: operation.busy,
            value: values[field.name] ?? '',
            onChange: (e: { target: { value: string } }) => {
              editing.current = true
              edit({ ...values, [field.name]: e.target.value })
            },
          }
          return (
            <label className="field grow" key={field.name} htmlFor={props.id}>
              {field.label}
              {field.required ? ' *' : ''}
              {field.type === 'select' ? (
                <select {...props}>
                  <option value="">{tr('plugins.choose')}</option>
                  {field.options?.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              ) : (
                <input type={field.type ?? 'text'} {...props} />
              )}
            </label>
          )
        })}
        <button type="submit" className="primary" disabled={!online || operation.busy}>
          {tr('plugins.run')}
        </button>
      </div>
      {error && (
        <p className="negative" role="alert">
          {error}
        </p>
      )}
      <Pending operation={operation} />
      {operation.stale && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            accept(choice.version ?? null)
            update(undefined)
            operation.clear()
          }}
        >
          {tr('plugins.refresh')}
        </button>
      )}
      {result && (
        <OutputView
          owner={{ ...choice, version }}
          output={result}
          onVersion={(next) => {
            // Only this form's own completed actions can advance its base, and
            // never after the user has started editing a subsequent command.
            if (!editing.current) accept(next)
          }}
        />
      )}
    </form>
  )
}
