import { History } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { PluginRevision } from '../../protocol/plugins.ts'
import { describe } from '../client.ts'
import { useLocale, useT } from '../i18n.tsx'
import { Load, Modal, useDialogs, useSite } from '../ui.tsx'
import { usePlugins } from './context.ts'
import type { Owner } from './state.ts'

function VersionList({ owner }: { owner: Owner }) {
  const { online, directory, refresh, go } = useSite()
  const { execute, active } = usePlugins()
  const { close } = useDialogs()
  const locale = useLocale()
  const tr = useT()
  const [versions, set] = useState<PluginRevision[]>()
  const [selected, pick] = useState('')
  const [name, edit] = useState('')
  const [error, fail] = useState('')
  const start = useRef(() => execute(owner, { kind: 'versions' }))
  useEffect(() => {
    let alive = true
    start.current().then(
      (step) => {
        if (alive && step.kind === 'versions') set(step.versions)
      },
      (e) => {
        if (alive) fail(describe(e))
      },
    )
    return () => {
      alive = false
    }
  }, [])
  const valid = active?.views.plugins.some((p) => p.instance === owner.plugin.instance)
  const writable = directory.folders
    .find((f) => f.space.id === owner.space.id)
    ?.active.some((s) => s.id === owner.target.session)
  useEffect(() => {
    if (!valid) close()
  }, [valid, close])
  return (
    <Modal
      medium
      title={tr('plugins.versions')}
      submit={tr('plugins.fork')}
      disabled={!selected || !writable || !online || !valid}
      onSubmit={async () => {
        const result = await execute(owner, {
          kind: 'fork',
          from: selected,
          name: name.trim() || undefined,
        })
        if (result.kind !== 'forked') return false
        refresh()
        go(owner.space.id, owner.target.session, result.branch)
      }}
    >
      <b>{owner.plugin.name}</b>
      {!versions ? (
        <Load error={error || undefined} />
      ) : !versions.length ? (
        <p>{tr('plugins.noVersions')}</p>
      ) : (
        <fieldset className="settings-fields">
          {versions.map((v) => (
            <label className="row plugin-revision" key={v.version}>
              <input
                name="version"
                type="radio"
                checked={v.version === selected}
                onChange={() => pick(v.version)}
              />
              <span className="grow">
                <strong>{new Date(v.created).toLocaleString(locale)}</strong>
                <small className="path">
                  {v.record ? tr('plugins.record', { record: v.record }) : tr('plugins.start')}
                </small>
                <small className="path">
                  {tr('plugins.version')} · {v.version}
                </small>
              </span>
            </label>
          ))}
          <label className="field">
            {tr('plugins.forkName')}
            <input value={name} onChange={(e) => edit(e.target.value)} />
          </label>
        </fieldset>
      )}
    </Modal>
  )
}

export function Versions({ owner }: { owner: Owner }) {
  const tr = useT()
  const { open } = useDialogs()
  const { online } = useSite()
  if (!owner.target.branch) return null
  return (
    <button type="button" disabled={!online} onClick={() => open(<VersionList owner={owner} />)}>
      <History />
      {tr('plugins.versions')}
    </button>
  )
}
