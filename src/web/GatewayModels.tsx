import { Search, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { describe, Fault, request } from './client.ts'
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
      const ids = await request<string[]>(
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
      else fail('未找到模型，可以手动填写模型标识。')
    } catch (e) {
      if (!controller.signal.aborted)
        fail(
          e instanceof Fault && e.message === 'unauthorized' && !apiKey
            ? '服务要求验证身份。请填入 API 密钥再获取，或手动填写模型标识。'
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
  const [value, set] = useState(model)
  const conflict = catalog.duplicate(value)
  const data = profile(value, presets)
  const invalid = data.contextWindow !== undefined && data.contextWindow <= data.maxTokens
  return (
    <Modal
      title="模型设置"
      submit="保存设置"
      disabled={conflict || invalid}
      onSubmit={async () => {
        catalog.choose((list) => list.map((item) => (item.model === value.model ? value : item)))
      }}
    >
      <h3>{value.model}</h3>
      <ModelOptions value={value} set={set} presets={presets} duplicate={conflict} />
      {invalid && <p className="negative">输出预留须小于上下文窗口。</p>}
    </Modal>
  )
}

export function GatewayModels({ catalog, presets }: { catalog: Catalog; presets?: Provider[] }) {
  const { open } = useDialogs()
  const [filter, search] = useState('')
  const { models = [], chosen, choose, reset } = catalog
  const list = models.filter((id) => id.toLowerCase().includes(filter.trim().toLowerCase()))
  return (
    <section className="model-picker">
      <div className="row">
        <h3 className="grow">选择模型</h3>
        <small className="muted">
          已选 {chosen.length} / {models.length}
        </small>
        <button type="button" onClick={reset}>
          手动填写
        </button>
      </div>
      {models.length >= 512 && (
        <small className="muted">列表最多显示 512 个模型。找不到时可手动填写。</small>
      )}
      {models.length > 5 && (
        <div className="filter-models">
          <Search />
          <input
            type="search"
            placeholder="搜索模型标识"
            aria-label="搜索模型"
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
                  aria-label={'配置 ' + id}
                  className={conflict ? 'negative' : 'accent'}
                  onClick={() =>
                    open(<ConfigureModel model={item} presets={presets} catalog={catalog} />)
                  }
                >
                  <SlidersHorizontal /> {conflict ? '连接名重复' : modeLabel(item, presets)}
                </button>
              )}
            </div>
          )
        })}
        {!list.length && <p className="muted">没有匹配的模型，请换个关键词。</p>}
      </div>
      <small className={catalog.conflict ? 'negative' : 'muted'}>
        {catalog.conflict
          ? '连接名重复。点击模型旁的设置修改名称。'
          : chosen.length >= 128
            ? '每次最多添加 128 个模型。'
            : chosen.length
              ? '点击模型旁的设置可单独调整思考方式和容量。'
              : '列表由网关提供，请选择支持对话和工具调用的模型。'}
      </small>
    </section>
  )
}
