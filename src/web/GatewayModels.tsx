import { Search, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { describe, Fault, globalRequest } from './client.ts'
import { useT } from './i18n.tsx'
import { t } from './locale.ts'
import { draftModel, type ModelDraft, ModelOptions, modeLabel, profile } from './ModelOptions.tsx'
import type { Provider } from './types.ts'
import { Modal, useDialogs, useSettings } from './ui.tsx'

export function useGatewayModels() {
  const { space } = useSettings()
  const pending = useRef<AbortController | undefined>(undefined)
  const [busy, reading] = useState(false)
  const [error, fail] = useState('')
  const [result, set] = useState<{ models: string[]; public: boolean }>()
  const [chosen, choose] = useState<ModelDraft[]>([])
  function duplicate(value: ModelDraft) {
    const id = profile(value).id
    return (
      space.connections.some((c) => c.id === id) ||
      chosen.some((other) => other.model !== value.model && profile(other).id === id)
    )
  }
  const conflict = chosen.some(duplicate)
  useEffect(() => () => pending.current?.abort(), [])
  function reset() {
    pending.current?.abort()
    pending.current = undefined
    reading(false)
    fail('')
    set(undefined)
    choose([])
  }
  async function load(baseUrl: string, apiKey?: string) {
    reset()
    const controller = new AbortController()
    pending.current = controller
    reading(true)
    try {
      const ids = await globalRequest<string[]>(
        space,
        '/connections/models',
        {
          baseUrl,
          apiKey,
          confirmed: true,
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (ids.length) set({ models: ids, public: !apiKey })
      else fail(t('models.gateway.noneFound'))
    } catch (e) {
      if (!controller.signal.aborted)
        fail(
          e instanceof Fault && e.message === 'unauthorized' && !apiKey
            ? t('models.gateway.unauthorized')
            : describe(e),
        )
    } finally {
      if (!controller.signal.aborted) reading(false)
    }
  }
  return {
    models: result?.models,
    public: result?.public,
    chosen,
    choose,
    load,
    busy,
    error,
    reset,
    conflict,
    duplicate,
  }
}

type Catalog = ReturnType<typeof useGatewayModels>
function ConfigureModel({
  model,
  presets,
  catalog,
}: {
  model: ModelDraft
  presets?: Provider[]
  catalog: Catalog
}) {
  const tr = useT()
  const [value, set] = useState(model)
  const conflict = catalog.duplicate(value)
  const data = profile(value, presets)
  const invalid = data.contextWindow !== undefined && data.contextWindow <= data.maxTokens
  return (
    <Modal
      title={tr('models.gateway.settings')}
      submit={tr('models.action.saveSettings')}
      disabled={conflict || invalid}
      onSubmit={async () => {
        catalog.choose((list) => list.map((item) => (item.model === value.model ? value : item)))
      }}
    >
      <h3>{value.model}</h3>
      <ModelOptions value={value} set={set} presets={presets} duplicate={conflict} />
      {invalid && <p className="negative">{tr('models.edit.reserveInvalid')}</p>}
    </Modal>
  )
}

export function GatewayModels({ catalog, presets }: { catalog: Catalog; presets?: Provider[] }) {
  const tr = useT()
  const { open } = useDialogs()
  const [filter, search] = useState('')
  const { models = [], chosen, choose, reset } = catalog
  const list = models.filter((id) => id.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <section className="model-picker">
      <div className="row">
        <h3 className="grow">{tr('models.picker.choose')}</h3>
        <small className="muted">
          {tr('models.picker.selected', { count: chosen.length, total: models.length })}
        </small>
        <button type="button" onClick={reset}>
          {tr('models.gateway.manual')}
        </button>
      </div>
      {models.length >= 512 && <small className="muted">{tr('models.gateway.limit')}</small>}
      {models.length > 5 && (
        <div className="filter-models">
          <Search />
          <input
            type="search"
            placeholder={tr('models.gateway.searchPlaceholder')}
            aria-label={tr('models.picker.search')}
            value={filter}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault()
            }}
            onChange={(e) => search(e.target.value)}
          />
        </div>
      )}
      <div className="models-scroll">
        {list.map((id) => {
          const item = chosen.find((m) => m.model === id)
          const conflict = item && catalog.duplicate(item)
          return (
            <div key={id} className="gateway-entry" data-selected={!!item}>
              <label className="model-option grow">
                <input
                  type="checkbox"
                  aria-label={id}
                  checked={!!item}
                  disabled={!item && chosen.length >= 128}
                  onChange={(e) =>
                    choose(
                      e.target.checked
                        ? [...chosen, draftModel(id)]
                        : chosen.filter((x) => x.model !== id),
                    )
                  }
                />
                <span className="grow">
                  <b>{id}</b>
                  {item?.id.trim() && <small>{item.id.trim()}</small>}
                </span>
              </label>
              {item && (
                <button
                  type="button"
                  aria-label={tr('models.gateway.configure', { id })}
                  className={conflict ? 'negative' : 'accent'}
                  onClick={() =>
                    open(<ConfigureModel model={item} presets={presets} catalog={catalog} />)
                  }
                >
                  <SlidersHorizontal />{' '}
                  {conflict ? tr('models.gateway.conflict') : modeLabel(item, presets)}
                </button>
              )}
            </div>
          )
        })}
        {!list.length && <p className="muted">{tr('models.picker.empty')}</p>}
      </div>
      <small className={catalog.conflict ? 'negative' : 'muted'}>
        {catalog.conflict
          ? tr('models.gateway.duplicate')
          : chosen.length >= 128
            ? tr('models.gateway.maxAdd')
            : chosen.length
              ? tr('models.gateway.tip')
              : tr('models.gateway.source')}
      </small>
    </section>
  )
}
