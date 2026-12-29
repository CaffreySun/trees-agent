import { Check, Circle, LoaderCircle } from 'lucide-react'
import { useRef } from 'react'
import type { PluginButton, PluginCard, PluginSnapshot } from '../../protocol/plugins.ts'
import { useT } from '../i18n.tsx'
import { useSite } from '../ui.tsx'
import { CustomCard } from './CustomCard.tsx'
import { usePlugins } from './context.ts'
import {
  currentBranch,
  type Entry,
  type LineClick,
  type Output,
  type Owner,
  sameTarget,
  viewKey,
  viewOf,
} from './state.ts'
import { useOperation } from './useOperation.ts'

type ButtonHandler = (button: PluginButton, version?: string | null) => void
type VersionHandler = (version: string | null) => void

export function Pending({ operation }: { operation: ReturnType<typeof useOperation> }) {
  const tr = useT()
  return (
    <>
      {operation.busy && (
        <div className="row" role="status">
          <LoaderCircle className="spin" />
          {tr('plugins.working')}
          <button type="button" onClick={operation.cancel}>
            {tr('plugins.cancel')}
          </button>
        </div>
      )}
      {operation.error && (
        <p className="negative" role="alert">
          {operation.error}
        </p>
      )}
    </>
  )
}

function Button({
  button,
  owner,
  run,
  disabled,
}: {
  button: PluginButton
  owner: Owner
  run?: ButtonHandler
  disabled: boolean
}) {
  const tr = useT()
  const edit = useRef<{ version?: string | null } | undefined>(undefined)
  const blocked = button.command && !owner.plugin.commands.some((c) => c.name === button.command)
  function capture() {
    edit.current = { version: owner.version }
  }
  return (
    <button
      type="button"
      className="secondary"
      disabled={disabled || !run || button.disabled || !!blocked}
      title={blocked ? tr('plugins.commandOff') : undefined}
      onPointerDown={capture}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') capture()
      }}
      onClick={(e) => {
        if (e.detail > 1) return
        run?.(button, edit.current ? edit.current.version : owner.version)
        edit.current = undefined
      }}
    >
      {button.label}
    </button>
  )
}

function Body({
  owner,
  card,
  run,
  disabled = false,
  memoryKey,
}: {
  owner?: Owner
  card: PluginCard
  run?: ButtonHandler
  disabled?: boolean
  memoryKey: string
}) {
  const tr = useT()
  const controls = (buttons?: PluginButton[]) =>
    owner &&
    run &&
    !!buttons?.length && (
      <div className="row wrap plugin-controls">
        {buttons.map((button) => (
          <Button key={button.id} button={button} owner={owner} run={run} disabled={disabled} />
        ))}
      </div>
    )
  const progress = card.progress
  const commandsOff =
    !!card.actions?.length &&
    card.actions.every(
      (button) => button.command && !owner?.plugin.commands.some((c) => c.name === button.command),
    )
  return (
    <div className="plugin-card">
      {card.title && <h3>{card.title}</h3>}
      {card.text && <div className="plugin-plain">{card.text}</div>}
      {card.component &&
        (owner ? (
          <CustomCard
            owner={owner}
            memoryKey={memoryKey}
            card={card}
            onAction={commandsOff ? undefined : run}
          />
        ) : (
          <small className="muted">{tr('plugins.componentUnavailable')}</small>
        ))}
      {!!card.items?.length && (
        <ul className="plugin-list">
          {card.items.map((item, index) => (
            <li key={JSON.stringify([item.text, index])}>
              {item.done !== undefined &&
                (item.done ? <Check className="accent" /> : <Circle className="muted" />)}
              <div className="grow">
                <div className="plugin-plain" data-done={item.done}>
                  {item.text}
                </div>
                {item.detail && <small className="plugin-plain">{item.detail}</small>}
                {controls(item.actions)}
              </div>
            </li>
          ))}
        </ul>
      )}
      {progress && (
        <div className="row">
          <progress
            className="grow"
            value={progress.value}
            max={Math.max(1, progress.total)}
            aria-label={card.title ?? tr('plugins.working')}
          />
          <small>{tr('plugins.progress', progress)}</small>
        </div>
      )}
      {card.component && commandsOff && run && <small>{tr('plugins.commandOff')}</small>}
      {!card.component && controls(card.actions)}
    </div>
  )
}

export function OutputView({
  owner,
  output,
  message,
  onVersion,
}: {
  owner: Owner
  output: Output
  message?: LineClick
  onVersion?: VersionHandler
}) {
  const { active, projects } = usePlugins()
  const site = useSite()
  const latest = (
    owner.target.branch && sameTarget(site, owner) ? active : projects.get(owner.space.id)
  )?.views.plugins.find((p) => p.instance === owner.plugin.instance)
  const current = latest ? { ...owner, plugin: latest } : owner
  const entry = output.view ? viewOf(current, output.view) : undefined
  const seen = useRef({ output, version: latest?.stateVersion, sequence: 0 })
  if (seen.current.output !== output)
    seen.current = { output, version: latest?.stateVersion, sequence: seen.current.sequence + 1 }
  const refreshed =
    !!entry?.view.card && !!entry.target.branch && latest?.stateVersion !== seen.current.version
  const card = refreshed ? entry?.view.card : (output.card ?? entry?.view.card)
  const version = refreshed
    ? latest?.stateVersion
    : output.version === undefined
      ? owner.version
      : output.version
  return (
    <div className="plugin-result">
      {output.text && <div className="plugin-plain">{output.text}</div>}
      {card &&
        (entry ? (
          <ViewCard
            key={viewKey(entry) + '/' + seen.current.sequence}
            onVersion={onVersion}
            entry={{ ...entry, version }}
            card={card}
            message={
              entry.view.slot === 'message' || entry.view.slot === 'selection' ? message : undefined
            }
          />
        ) : (
          <Body
            owner={current}
            card={card}
            memoryKey={JSON.stringify([owner.plugin.instance, owner.target, 'output'])}
          />
        ))}
    </div>
  )
}

export function ViewCard({
  entry,
  card = entry.view.card,
  message,
  onVersion,
}: {
  entry: Entry
  card?: PluginCard
  message?: LineClick
  onVersion?: VersionHandler
}) {
  const operation = useOperation()
  const { online } = useSite()
  const tr = useT()
  const { view, plugin } = entry
  const output = operation.result?.kind === 'done' ? operation.result : undefined
  const original = useRef(entry.version)
  const same = !!output && output.view === view.id
  const immediate = same && output.card && original.current === entry.version
  const displayed = immediate
    ? { ...entry, version: output.version === undefined ? entry.version : output.version }
    : entry
  const shown = immediate ? output.card : card
  async function run(button: PluginButton, version = displayed.version) {
    if (button.disabled || operation.busy || !online) return
    original.current = entry.version
    const owner = { ...entry, version }
    if (button.command && !plugin.commands.some((c) => c.name === button.command)) return
    const step = await operation.run(
      owner,
      button.command
        ? {
            kind: 'command',
            name: button.command,
            args: button.data as Record<string, unknown> | undefined,
          }
        : {
            kind: 'action',
            view: view.id,
            action: button.id,
            data: button.data,
            message,
          },
    )
    if (entry.target.branch && step?.kind === 'done' && step.version !== undefined)
      onVersion?.(step.version)
  }
  const allowed = !entry.archived || view.readOnly
  return (
    <>
      {shown ? (
        <Body
          owner={displayed}
          card={shown}
          memoryKey={viewKey(entry)}
          run={allowed ? run : undefined}
          disabled={!online || operation.busy}
        />
      ) : (
        <p className="muted">{tr('plugins.emptyView')}</p>
      )}
      <Pending operation={operation} />
      {same && output.text && (
        <div className="plugin-plain" role="status">
          {output.text}
        </div>
      )}
      {output && !same && (output.card || output.text) && (
        <OutputView owner={entry} output={output} message={message} onVersion={onVersion} />
      )}
    </>
  )
}

export function SnapshotCard({
  snapshot,
  identity,
  turn = false,
}: {
  snapshot: PluginSnapshot
  identity: string
  turn?: boolean
}) {
  const site = useSite()
  const { active } = usePlugins()
  const tr = useT()
  const card = turn ? snapshot.turn : snapshot.card
  if (!card) return null
  const plugin = active?.views.plugins.find(
    (p) => p.id === snapshot.pluginId && p.version === snapshot.version,
  )
  const owner = plugin && { space: site.space, plugin, target: currentBranch(site) }
  return (
    <section className="plugin-snapshot" aria-label={snapshot.name}>
      <small>
        {snapshot.name} · {tr('plugins.readOnly')}
      </small>
      <Body owner={owner} card={card} memoryKey={JSON.stringify([plugin?.instance, identity, turn])} />
    </section>
  )
}
