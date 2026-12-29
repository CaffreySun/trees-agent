import { Plus, RefreshCw } from 'lucide-react'
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react'
import type {
  GlobalPluginChange,
  PluginLibrary,
  PluginPackage,
  PluginVersion,
} from '../../protocol/plugin-packages.ts'
import { describe, Fault } from '../client.ts'
import { useLocale, useT } from '../i18n.tsx'
import { Icon, Load, Modal, useDialogs } from '../ui.tsx'

type Intent<T> = T extends unknown ? Omit<T, 'scope' | 'revision' | 'confirmed'> : never
export type PackageIntent = Intent<GlobalPluginChange>
type PackageControls = {
  root?: string
  save: (intent: PackageIntent) => Promise<void>
  disabled: boolean
}

// Every confirmation keeps its original revision. Never rebase a switch or a
// removal onto a new version loaded by a different tab.
export function useLibrary<T extends PluginLibrary, I>(
  online: boolean,
  read: (signal: AbortSignal) => Promise<T>,
  change: (revision: string, intent: I) => Promise<T>,
  refresh: () => void,
  revision?: number,
) {
  const [value, set] = useState<T>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const reading = useRef<AbortController | null>(null)
  const active = useRef(false)
  const writing = useRef(false)
  const previous = useRef(revision)
  const reload = useCallback(() => {
    if (!active.current) return
    reading.current?.abort()
    const controller = new AbortController()
    reading.current = controller
    read(controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return
        set(result)
        fail('')
      },
      (error) => {
        if (!controller.signal.aborted) fail(describe(error))
      },
    )
  }, [read])
  useLayoutEffect(() => {
    active.current = online
    if (online) reload()
    return () => {
      active.current = false
      reading.current?.abort()
    }
  }, [online, reload])
  useLayoutEffect(() => {
    if (revision !== previous.current) reload()
    previous.current = revision
  }, [revision, reload])
  async function save(intent: I) {
    if (!value || !active.current || writing.current) throw new Fault('stale_action', 409)
    writing.current = true
    wait(true)
    const before = reading.current
    try {
      const result = await change(value.revision, intent)
      if (!active.current) return
      if (reading.current !== before) reload()
      else {
        before?.abort()
        set(result)
        fail('')
      }
    } catch (e) {
      reload()
      throw e
    } finally {
      writing.current = false
      wait(false)
      refresh()
    }
  }
  return { value, error, save, disabled: !online || busy, reload }
}

export function PackageTitle({
  label,
  reload,
  disabled,
  error,
  loading,
  children,
}: {
  label: string
  reload: () => void
  disabled: boolean
  error: string
  loading: boolean
  children?: ReactNode
}) {
  const tr = useT()
  return (
    <>
      <div className="row wrap">
        <h3 className="grow">{label}</h3>
        <Icon label={tr('plugins.refresh')} onClick={reload} disabled={disabled}>
          <RefreshCw />
        </Icon>
        {children}
      </div>
      {(error || loading) && <Load error={error || undefined} />}
    </>
  )
}

export function VersionInfo({ value }: { value: PluginVersion }) {
  const locale = useLocale()
  const tr = useT()
  return (
    <div className="plugin-version">
      <b>{value.name}</b>
      <small> · {new Date(value.installedAt).toLocaleString(locale)}</small>
      <p className="path">{value.source}</p>
      <small className="path">
        {tr('plugins.entry')} · {value.entry}
      </small>
      <small className="path">
        {tr('plugins.version')} · {value.version}
      </small>
    </div>
  )
}

function ImportDialog({
  root,
  save,
  item,
  source,
}: { item?: PluginPackage; source?: string } & Omit<PackageControls, 'disabled'>) {
  const tr = useT()
  const [path, set] = useState(source ?? item?.versions[0]?.source ?? '')
  const title = item ? tr('plugins.update') : tr(root ? 'plugins.addPrivate' : 'plugins.add')
  return (
    <Modal
      title={title}
      submit={tr(item ? 'plugins.update' : 'plugins.import')}
      disabled={!path.trim()}
      onSubmit={() => save({ kind: 'import', id: item?.id, source: path.trim() })}
    >
      {root && <p className="path">{root}</p>}
      {item && (
        <>
          <b>{item.versions[0]?.name}</b>
          <small className="path">
            {tr('plugins.packageId')} · {item.id}
          </small>
        </>
      )}
      <p>{tr(item ? 'plugins.updateHint' : 'plugins.newHint')}</p>
      <label className="field">
        {tr('plugins.source')}
        <input
          data-focus
          autoComplete="off"
          spellCheck={false}
          value={path}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <small>{tr('plugins.sourceHint')}</small>
    </Modal>
  )
}
export function ImportButton({ source, ...controls }: PackageControls & { source?: string }) {
  const { open } = useDialogs()
  const tr = useT()
  return (
    <button
      type="button"
      className="secondary"
      disabled={controls.disabled}
      onClick={() => open(<ImportDialog {...controls} source={source} />)}
    >
      <Plus />
      {tr(controls.root ? 'plugins.addPrivate' : 'plugins.add')}
    </button>
  )
}

export function PackageEditor({
  item,
  root,
  save,
  disabled,
}: PackageControls & { item: PluginPackage }) {
  const tr = useT()
  const { open } = useDialogs()
  function remove(value: PluginVersion) {
    open(
      <Modal
        title={tr('plugins.removeTitle', { name: value.name })}
        submit={tr('plugins.remove')}
        danger
        onSubmit={() => save({ kind: 'remove', id: item.id, version: value.version })}
      >
        {root && <p className="path">{root}</p>}
        <VersionInfo value={value} />
        {!root && <strong>{tr('plugins.used', { count: value.usedBy })}</strong>}
        <p className="negative">{tr(root ? 'plugins.removePrivateHint' : 'plugins.removeHint')}</p>
      </Modal>,
    )
  }
  return (
    <div className="plugin-packages">
      <div className="row wrap">
        <small className="grow path">
          {tr('plugins.packageId')} · {item.id}
        </small>
        <button
          type="button"
          className="secondary"
          disabled={disabled}
          onClick={() => open(<ImportDialog item={item} root={root} save={save} />)}
        >
          {tr('plugins.update')}
        </button>
      </div>
      {item.versions.map((value) => (
        <div className="row wrap plugin-version-row" key={value.version}>
          <div className="grow">
            <VersionInfo value={value} />
            {!root && <small>{tr('plugins.used', { count: value.usedBy })}</small>}
          </div>
          <button type="button" className="negative" disabled={disabled} onClick={() => remove(value)}>
            {tr('plugins.remove')}
          </button>
        </div>
      ))}
    </div>
  )
}
