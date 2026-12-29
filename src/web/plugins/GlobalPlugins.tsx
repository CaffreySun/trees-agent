import { useCallback } from 'react'
import type { GlobalPluginChange, PluginLibrary } from '../../protocol/plugin-packages.ts'
import { globalRequest } from '../client.ts'
import { useT } from '../i18n.tsx'
import { useSettings } from '../ui.tsx'
import {
  ImportButton,
  PackageEditor,
  type PackageIntent,
  PackageTitle,
  useLibrary,
} from './Packages.tsx'

export function GlobalPlugins() {
  const tr = useT()
  const {
    space: { grant, scope },
    online,
    refresh,
  } = useSettings()
  const read = useCallback(
    (signal: AbortSignal) =>
      globalRequest<PluginLibrary>({ scope, grant }, '/plugins', undefined, signal),
    [scope, grant],
  )
  const { value, save, disabled, error, reload } = useLibrary(
    online,
    read,
    (revision, intent: PackageIntent) => {
      const change: GlobalPluginChange = { ...intent, scope: 'global', revision, confirmed: true }
      return globalRequest<PluginLibrary>({ scope, grant }, '/plugins', change)
    },
    refresh,
  )
  return (
    <>
      <PackageTitle
        label={tr('plugins.shared')}
        disabled={disabled}
        error={error}
        loading={!value}
        reload={reload}
      >
        {value && <ImportButton save={save} disabled={disabled} />}
      </PackageTitle>
      <p className="muted">{tr('plugins.sharedHint')}</p>
      {value && !value.packages.length && <p className="muted">{tr('plugins.empty')}</p>}
      {value?.packages.map((item) => (
        <section className="setting" key={item.id}>
          <PackageEditor item={item} save={save} disabled={disabled} />
        </section>
      ))}
    </>
  )
}
