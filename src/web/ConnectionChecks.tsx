import { Check } from 'lucide-react'
import { useState } from 'react'
import { describe, globalRequest } from './client.ts'
import { useT } from './i18n.tsx'
import { providerLabel } from './locale.ts'
import { levelText } from './thinking.ts'
import type { Connection } from './types.ts'
import { Modal, useSettings } from './ui.tsx'

export function LocalModels({
  service,
  value,
  select,
}: {
  service: string
  value: string
  select: (id: string) => void
}) {
  const tr = useT()
  const { space, online } = useSettings()
  const [models, set] = useState<string[]>()
  const [busy, reading] = useState(false)
  const [error, fail] = useState('')
  async function load() {
    reading(true)
    fail('')
    try {
      const values = await globalRequest<string[]>(space, '/connections/local-models', {
        service,
        confirmed: true,
      })
      set(values)
    } catch (e) {
      fail(describe(e))
      set(undefined)
    } finally {
      reading(false)
    }
  }
  return (
    <>
      <div className="row wrap">
        <button type="button" className="secondary" onClick={load} disabled={busy || !online}>
          {busy ? tr('common.reading') : tr('models.localModels.fetch')}
        </button>
        {models?.length ? (
          <select
            className="grow"
            aria-label={tr('models.localModels.list')}
            value={models.includes(value) ? value : ''}
            onChange={(e) => select(e.target.value)}
          >
            <option value="" disabled>
              {tr('common.model.choose')}
            </option>
            {models.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        ) : (
          <small>{models ? tr('models.localModels.empty') : tr('models.localModels.hint')}</small>
        )}
      </div>
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </>
  )
}

export function Probe({ target }: { target: Connection }) {
  const tr = useT()
  const { space, online } = useSettings()
  const [version] = useState(space.version)
  const [thinking, set] = useState(target.recommended)
  const [ok, passed] = useState(false)
  const [busy, testing] = useState(false)
  const stale = space.version !== version
  return (
    <Modal
      title={tr('models.probe.title')}
      back={ok ? tr('models.probe.done') : tr('common.cancel')}
      submit={ok ? tr('models.probe.again') : tr('models.probe.send')}
      disabled={!online || busy || stale}
      onSubmit={async () => {
        testing(true)
        passed(false)
        try {
          const result = await globalRequest<{ ok: true }>(space, '/connections/probe', {
            id: target.id,
            version,
            thinking,
            confirmed: true,
          })
          passed(result.ok)
          return false
        } finally {
          testing(false)
        }
      }}
    >
      <section className="setting">
        <strong>
          {providerLabel(target.provider)} / {target.model}
        </strong>
        <p dir="ltr">{target.baseUrl}</p>
      </section>
      {thinking && target.levels.length > 0 && (
        <label className="field">
          {tr('models.probe.level')}
          <select
            value={thinking}
            disabled={busy || stale || target.levels.length === 1}
            onChange={(e) => {
              set(target.levels[e.target.selectedIndex])
              passed(false)
            }}
          >
            {target.levels.map((level) => (
              <option value={level} key={level}>
                {target.levels.length === 1
                  ? tr('models.probe.levelFixed', { level: levelText[level] })
                  : level === target.recommended
                    ? tr('models.probe.levelRecommended', { level: levelText[level] })
                    : levelText[level]}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="muted">{tr('models.probe.hint')}</p>
      {stale ? (
        <p className="negative">{tr('models.probe.changed')}</p>
      ) : ok ? (
        <p className="accent row" role="status">
          <Check />
          {tr('models.probe.ok')}
        </p>
      ) : busy ? (
        <p role="status" className="muted">
          {tr('models.probe.waiting')}
        </p>
      ) : null}
    </Modal>
  )
}
