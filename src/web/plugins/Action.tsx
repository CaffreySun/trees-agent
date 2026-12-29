import { useState } from 'react'
import { useT } from '../i18n.tsx'
import { useSite } from '../ui.tsx'
import { OutputView, Pending, ViewCard } from './Card.tsx'
import { usePlugins } from './context.ts'
import { Floating } from './Popup.tsx'
import { type DraftAnchor, type Entry, type LineClick, sameTarget, viewLabel } from './state.ts'
import { useOperation } from './useOperation.ts'

export function Action({
  entry,
  message,
  reason,
  inline = false,
  anchor,
  icon = false,
  close,
}: {
  entry: Entry
  message?: LineClick
  reason?: string
  inline?: boolean
  anchor?: DraftAnchor
  icon?: boolean
  close?: () => void
}) {
  const site = useSite()
  const { navigation, selectCommand } = usePlugins()
  const tr = useT()
  const operation = useOperation()
  const { plugin, view } = entry
  const [preview, set] = useState<{ trigger: HTMLElement; point: DOMRect }>()
  const label = viewLabel(entry)
  const command = view.command && plugin.commands.find((c) => c.name === view.command)
  const disabled =
    !site.online ||
    operation.busy ||
    !!reason ||
    (!!view.command && !command) ||
    (!!entry.archived && !view.readOnly)
  function perform(trigger: HTMLElement) {
    if (disabled) return
    if (command) {
      if (
        sameTarget(site, entry) &&
        site.branch &&
        !navigation.page &&
        !navigation.tab &&
        navigation.mode === 'chat'
      ) {
        selectCommand(
          {
            ...entry,
            target: { session: site.session, branch: site.branch.id },
            version: entry.version ?? plugin.stateVersion,
            command,
          },
          anchor,
        )
        close?.()
      } else site.notify(tr('plugins.draftChanged'))
      return
    }
    set({ trigger, point: trigger.getBoundingClientRect() })
    if (view.action)
      void operation
        .run(entry, { kind: 'action', view: view.id, action: view.action, message }, anchor)
        .then((result) => {
          if (result?.kind === 'done' && !result.text && !result.card && !result.view) {
            set(undefined)
            close?.()
          }
        })
  }
  const output = operation.result
  const content = (
    <>
      <Pending operation={operation} />
      {output?.kind === 'done' && <OutputView owner={entry} output={output} message={message} />}
      {!view.action && !command && <ViewCard entry={entry} message={message} />}
    </>
  )
  return (
    <>
      <button
        className="plugin-action"
        onMouseDown={(e) => {
          if (message?.selection) e.preventDefault()
        }}
        type="button"
        aria-label={label}
        title={reason ?? label}
        disabled={disabled}
        onClick={(e) => {
          if (e.detail <= 1) perform(e.currentTarget)
        }}
      >
        {view.icon && <span aria-hidden="true">{view.icon}</span>}
        {(!icon || !view.icon) && <span className="cut">{view.title}</span>}
        {inline && <small className="cut">{plugin.name}</small>}
      </button>
      {preview &&
        (inline ? (
          content
        ) : (
          <Floating
            anchor={preview.point}
            trigger={preview.trigger}
            label={label}
            focus={!operation.busy}
            close={() => {
              operation.cancel()
              operation.clear()
              set(undefined)
            }}
          >
            {content}
          </Floating>
        ))}
    </>
  )
}
