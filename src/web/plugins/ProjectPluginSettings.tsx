import { useCallback, useState } from 'react'
import type {
  PluginBinding,
  PluginPackage,
  PluginVersion,
  ProjectPluginChange,
  ProjectPlugins,
} from '../../protocol/plugin-packages.ts'
import { describe, request } from '../client.ts'
import { useT } from '../i18n.tsx'
import { Modal, useDialogs, useProjectSettings } from '../ui.tsx'
import { ImportButton, PackageEditor, PackageTitle, useLibrary, VersionInfo } from './Packages.tsx'
import { pluginRevision } from './state.ts'

type ProjectIntent<T = ProjectPluginChange> = T extends unknown
  ? Omit<T, 'scope' | 'confirmed' | 'revision'>
  : never
type Controls = {
  item: PluginPackage
  binding?: PluginBinding
  allowed: boolean
  disabled: boolean
  save: (intent: ProjectIntent) => Promise<void>
}

function Trust({
  item,
  selected,
  current,
  reload,
  save,
}: Pick<Controls, 'item' | 'save'> & {
  selected: PluginVersion
  current?: PluginVersion
  reload: boolean
}) {
  const tr = useT()
  const { space, online } = useProjectSettings()
  const switching = !!current && current.version !== selected.version
  return (
    <Modal
      title={tr(
        reload ? 'plugins.reloadTitle' : switching ? 'plugins.switchTitle' : 'plugins.enableTitle',
        { name: selected.name },
      )}
      disabled={!online}
      submit={tr(reload ? 'plugins.reload' : switching ? 'plugins.trustChange' : 'plugins.trust')}
      onSubmit={() =>
        save(
          reload
            ? { kind: 'reload', id: item.id }
            : { kind: 'enable', id: item.id, version: selected.version },
        )
      }
    >
      <strong className="path">{space.root}</strong>
      <small className="path">
        {tr('plugins.packageId')} · {item.id}
      </small>
      {switching && (
        <section className="setting">
          <strong>{tr('plugins.current')}</strong>
          <VersionInfo value={current} />
        </section>
      )}
      <section className="setting">
        <strong>{tr('plugins.next')}</strong>
        <VersionInfo value={selected} />
      </section>
      {switching && <p>{tr('plugins.dataHint')}</p>}
      <p className="notice">{tr('plugins.trustHint')}</p>
      <small>{tr('plugins.reloadHint')}</small>
    </Modal>
  )
}

function ProjectEntry({ item, binding, allowed, disabled, save }: Controls) {
  const tr = useT()
  const { open } = useDialogs()
  const { space } = useProjectSettings()
  const [version, select] = useState<string>()
  const [error, fail] = useState('')
  const current = item.versions.find((v) => v.version === binding?.version)
  const selected = item.versions.find((v) => v.version === version) ?? current ?? item.versions[0]
  if (!selected) return null
  const running = binding?.enabled
  const switching = !!current && current.version !== selected.version
  function confirm(reload = false) {
    open(
      <Trust
        item={item}
        selected={reload && current ? current : selected}
        current={current}
        save={save}
        reload={reload}
      />,
    )
  }
  async function apply(intent: ProjectIntent) {
    fail('')
    try {
      await save(intent)
    } catch (error) {
      fail(describe(error))
    }
  }
  return (
    <section className="setting plugin-project" aria-label={selected.name}>
      <div className="row wrap">
        <strong>{selected.name}</strong>
        <small className="chip">
          {tr(item.scope === 'global' ? 'plugins.shared' : 'plugins.private')}
        </small>
        <span className="grow" />
        {running && (
          <span className={binding.instance ? 'accent' : 'negative'}>
            {tr(binding.instance ? 'plugins.enabled' : 'plugins.inactive')}
          </span>
        )}
      </div>
      <small className="path">
        {tr('plugins.packageId')} · {item.id}
      </small>
      <label className="field">
        {tr('plugins.version')}
        <select value={selected.version} disabled={disabled} onChange={(e) => select(e.target.value)}>
          {item.versions.map((v) => (
            <option key={v.version} value={v.version}>
              {v.name} · {v.version.slice(0, 12)} {current === v ? ' · ' + tr('plugins.current') : ''}
            </option>
          ))}
        </select>
      </label>
      <p className="path muted">{selected.source}</p>
      {binding?.error && (
        <p className="negative" role="alert">
          {tr('plugins.problem', { reason: binding.error })}
        </p>
      )}
      <div className="row wrap">
        {(!running || switching) && (
          <button
            type="button"
            className="primary"
            disabled={!allowed || disabled}
            onClick={() => confirm()}
          >
            {tr(switching ? 'plugins.change' : 'plugins.enable')}
          </button>
        )}
        {running && (
          <>
            <button
              type="button"
              className="secondary"
              disabled={!allowed || disabled || !current || switching}
              onClick={() => confirm(true)}
            >
              {tr('plugins.reload')}
            </button>
            <button
              type="button"
              className="negative"
              disabled={disabled}
              onClick={() => apply({ kind: 'disable', id: item.id })}
            >
              {tr('plugins.disable')}
            </button>
          </>
        )}
      </div>
      {running && (
        <div className="row wrap">
          {(['commands', 'tools'] as const).map((key) => (
            <label className="row" key={key}>
              <input
                type="checkbox"
                disabled={disabled || !allowed || switching}
                checked={binding[key]}
                onChange={(e) =>
                  apply({
                    kind: 'switches',
                    id: item.id,
                    commands: binding.commands,
                    tools: binding.tools,
                    [key]: e.target.checked,
                  })
                }
              />
              {tr(key === 'commands' ? 'plugins.commands' : 'plugins.tools')}
            </label>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
      {item.scope === 'project' && (
        <details>
          <summary>{tr('plugins.private')}</summary>
          <PackageEditor item={item} root={space.root} save={save} disabled={disabled || !allowed} />
        </details>
      )}
    </section>
  )
}

export function ProjectPluginSettings() {
  const { online, space, refresh } = useProjectSettings()
  const { id, grant } = space
  const tr = useT()
  const revision = pluginRevision(space)
  const read = useCallback(
    (signal: AbortSignal) => request<ProjectPlugins>({ id, grant }, '/plugins', undefined, signal),
    [id, grant],
  )
  const { value, disabled, save, error, reload } = useLibrary(
    online,
    read,
    (revision, intent: ProjectIntent) => {
      const change: ProjectPluginChange = { ...intent, scope: 'project', revision, confirmed: true }
      return request<ProjectPlugins>({ id, grant }, '/plugins', change)
    },
    refresh,
    revision,
  )
  const controls = { save, root: space.root, disabled: disabled || !value?.allowed }
  return (
    <>
      <PackageTitle
        label={tr('plugins.tab')}
        disabled={disabled}
        error={error}
        loading={!value}
        reload={reload}
      >
        {value && <ImportButton {...controls} />}
      </PackageTitle>
      <p className="muted">{tr('plugins.privateHint')}</p>
      {value && !value.allowed && <p className="notice">{tr('plugins.blocked')}</p>}
      {value?.warnings.map((reason) => (
        <p className="notice" role="alert" key={reason}>
          {tr(reason.startsWith('plugin_cleanup_') ? 'plugins.cleanup' : 'plugins.warning', { reason })}
        </p>
      ))}
      {!!value?.discovered.length && (
        <>
          <h3>{tr('plugins.discovered')}</h3>
          {value.discovered.map((source) => (
            <div className="row wrap" key={source}>
              <span className="path grow">{source}</span>
              <ImportButton source={source} {...controls} />
            </div>
          ))}
        </>
      )}
      {value && !value.packages.length && <p className="muted">{tr('plugins.empty')}</p>}
      {value?.packages.map((item) => (
        <ProjectEntry
          key={item.id}
          item={item}
          binding={value.bindings.find((b) => b.id === item.id)}
          allowed={value.allowed}
          disabled={disabled}
          save={save}
        />
      ))}
    </>
  )
}
