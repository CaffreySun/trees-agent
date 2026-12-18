import {
  ArrowLeft,
  Check,
  ChevronRight,
  KeyRound,
  LockKeyhole,
  Plus,
  RefreshCw,
  Search,
  Server,
} from 'lucide-react'
import { useState } from 'react'
import { customBaseUrl, localServices, loopback } from '../policy/local-models.ts'
import { defaultRetry, maxInterval, maxRetries } from '../policy/retry.ts'
import { LocalModels, Probe } from './ConnectionChecks.tsx'
import { describe, Fault, request } from './client.ts'
import { GatewayModels, useGatewayModels } from './GatewayModels.tsx'
import { useLoad } from './live.ts'
import { draftModel, ModelOptions, profile } from './ModelOptions.tsx'
import { levelList, levelText, windowText } from './thinking.ts'
import type { Connection, Provider, Space } from './types.ts'
import { Load, Modal, useDialogs, useSettings } from './ui.tsx'

const marks: Record<string, string> = {
  deepseek: 'D',
  openai: 'O',
  anthropic: 'A',
  google: '✦',
  dashscope: 'Q',
  'moonshotai-cn': 'K',
  'minimax-cn': 'M',
  'zai-coding-cn': 'Z',
  'qwen-token-plan-cn': 'Q',
  xai: 'x',
  openrouter: 'R',
}
function Mark({ id }: { id?: string }) {
  return (
    <span className="provider-mark" data-vendor={id} aria-hidden="true">
      {id ? marks[id] : <Server />}
    </span>
  )
}
function KeyField({ value, set }: { value: string; set: (s: string) => void }) {
  return (
    <label className="field">
      API 密钥
      <input
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        required
        maxLength={8192}
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder="粘贴服务商提供的 API Key"
      />
    </label>
  )
}
function Privacy({
  remember,
  set,
  keyless,
}: {
  remember: boolean
  set: (b: boolean) => void
  keyless?: boolean
}) {
  return (
    <div className="privacy">
      <label className="tick">
        <input type="checkbox" checked={remember} onChange={(e) => set(e.target.checked)} />
        记住连接地址和模型参数
      </label>
      <p className="muted">
        <LockKeyhole />
        {keyless ? '不发送密钥。本机服务也可能将请求转给云端。' : '密钥只在本次服务中使用。'}
        已信任的工作区共用连接，项目指令、对话和工具结果可能发送给该服务商。
      </p>
    </div>
  )
}
function groupNames(space: Pick<Space, 'connections'>, target: Connection) {
  return space.connections
    .filter((m) => m.group === target.group)
    .map((m) => m.model)
    .join('、')
}
function Credentials({ target, forget = false }: { target: Connection; forget?: boolean }) {
  const { space, online, refresh } = useSettings()
  const [apiKey, set] = useState('')
  const [version] = useState(space.version)
  return (
    <Modal
      title={forget ? '清除本次密钥' : '更新密钥'}
      danger={forget}
      submit={forget ? '确认清除' : '确认更新'}
      disabled={!online || (!forget && !apiKey.trim())}
      onSubmit={async () => {
        await request(space, forget ? '/credentials/forget' : '/credentials', {
          id: target.id,
          confirmed: true,
          version,
          apiKey: forget ? undefined : apiKey.trim(),
        })
        set('')
        refresh()
      }}
    >
      <div className="row">
        <Mark id={target.preset} />
        <div className="grow">
          <strong>{target.provider}</strong>
          <p className="muted">{target.baseUrl}</p>
        </div>
      </div>
      <p>
        {target.shared > 1 ? '同时影响 ' + target.shared + ' 个模型' : '适用于以下模型'} ·{' '}
        {groupNames(space, target)}
      </p>
      {forget ? (
        <p className="notice">
          所有已打开的工作区将无法再使用这把密钥。不删除连接和对话，已发出的请求仍可能完成。启动时提供的凭据下次仍可加载。
        </p>
      ) : (
        <>
          <KeyField value={apiKey} set={set} />
          <p className="muted">请核对服务地址。更新只在本次服务内生效，原密钥不会返回浏览器。</p>
        </>
      )}
    </Modal>
  )
}
function PresetForm({ provider, done }: { provider: Provider; done: () => void }) {
  const { space, online, refresh } = useSettings()
  const [version] = useState(space.version)
  const existing = space.connections.find((m) => m.preset === provider.id && m.available)
  const [chosen, choose] = useState<string[]>([]),
    [filter, search] = useState('')
  const [apiKey, key] = useState(''),
    [remember, save] = useState(true),
    [reuse, setReuse] = useState(!!existing)
  const current = reuse ? existing : undefined
  const list = provider.models.filter((m) =>
    (m.name + ' ' + m.model).toLowerCase().includes(filter.toLowerCase().trim()),
  )
  const amount = chosen.length
  return (
    <Modal
      medium
      title={'添加 ' + provider.name}
      submit={amount ? '添加 ' + amount + ' 个模型' : '添加模型'}
      disabled={!online || !amount || (!current && !apiKey.trim())}
      onSubmit={async () => {
        await request(space, '/presets', {
          confirmed: true,
          preset: provider.id,
          models: chosen,
          apiKey: current ? undefined : apiKey.trim(),
          existing: current?.id,
          version,
          remember: current ? !current.temporary : remember,
        })
        key('')
        refresh()
        done()
      }}
    >
      <div className="row provider-host">
        <Mark id={provider.id} />
        <div className="grow">
          <strong>{provider.name}</strong>
          <p className="muted">{provider.baseUrl}</p>
        </div>
      </div>
      {existing && (
        <label className="tick">
          <input
            type="checkbox"
            checked={reuse}
            onChange={(e) => {
              key('')
              setReuse(e.target.checked)
            }}
          />
          使用 {existing.model} 的密钥
        </label>
      )}
      {!current && <KeyField value={apiKey} set={key} />}
      <section className="model-picker">
        <div className="row">
          <h3 className="grow">选择模型</h3>
          <small className="muted">
            已选 {amount} / {provider.models.length}
          </small>
        </div>
        {provider.models.length > 5 && (
          <div className="filter-models">
            <Search />
            <input
              type="search"
              placeholder="搜索模型名称或 ID"
              aria-label="搜索模型"
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
          </div>
        )}
        <div className="models-scroll">
          {list.map((m) => {
            const added = space.connections.some((c) => c.preset === provider.id && c.model === m.model)
            const selected = chosen.includes(m.model)
            return (
              <label key={m.model} className="model-option" data-selected={selected} data-added={added}>
                <input
                  type="checkbox"
                  aria-label={m.model}
                  disabled={added}
                  checked={selected || added}
                  onChange={(e) =>
                    choose(e.target.checked ? [...chosen, m.model] : chosen.filter((x) => x !== m.model))
                  }
                />
                <span className="grow">
                  <b>{m.model}</b>
                  <small>
                    窗口 {windowText(m.contextWindow)} · 思考 {levelList(m.levels)}
                  </small>
                </span>
                <small className="model-default">
                  {added ? '已添加' : m.recommended ? '推荐 · ' + levelText[m.recommended] : ''}
                </small>
              </label>
            )
          })}
          {!list.length && <p className="muted">没有匹配的模型，请换个关键词。</p>}
        </div>
        <p className="muted">
          目录来自本地预设，实际可用模型取决于你的账号。{amount > 1 && '勾选的模型共用密钥。'}
        </p>
      </section>
      {current ? (
        <p className="muted">沿用原连接的保存方式。新模型也会使用上方的同一服务地址。</p>
      ) : (
        <Privacy remember={remember} set={save} />
      )}
    </Modal>
  )
}

function usePresets(enabled = true) {
  const { space } = useSettings()
  return useLoad<Provider[]>(enabled ? 'providers' : undefined, (signal) =>
    request(space, '/presets', undefined, signal),
  )
}
function Directory({ done }: { done: () => void }) {
  const { online } = useSettings()
  const { open } = useDialogs()
  const { value, error } = usePresets()
  return (
    <>
      <div className="provider-intro">
        <h3>选择服务商</h3>
        <p className="muted">选择服务商后可添加多个模型。每个模型有自己的窗口和思考选项。</p>
      </div>
      <div className="local-services row wrap">
        <Server />
        <span>本机服务</span>
        {localServices.map((service) => (
          <button
            type="button"
            key={service.id}
            disabled={!online}
            onClick={() => open(<CustomForm service={service} presets={value} done={done} />)}
          >
            {service.name}
          </button>
        ))}
      </div>
      {value ? (
        <section className="provider-grid">
          {value.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-label={p.name}
              disabled={!online}
              onClick={() => open(<PresetForm provider={p} done={done} />)}
            >
              <Mark id={p.id} />
              <span className="grow">
                <b>{p.name}</b>
                <small>{p.models.length} 个模型</small>
              </span>
              <ChevronRight />
            </button>
          ))}
          <button
            type="button"
            aria-label="自定义兼容服务"
            disabled={!online}
            onClick={() => open(<CustomForm presets={value} done={done} />)}
          >
            <Mark />
            <span className="grow">
              <b>自定义兼容服务</b>
              <small>本地模型或代理</small>
            </span>
            <ChevronRight />
          </button>
        </section>
      ) : (
        <Load error={error} />
      )}
      <p className="muted">
        <LockKeyhole /> 选择服务商不会发出模型请求。添加后可在输入框旁调整思考等级。
      </p>
    </>
  )
}

function CustomForm({
  done,
  service,
  template,
  presets,
}: {
  done: () => void
  service?: (typeof localServices)[number]
  template?: Connection
  presets?: Provider[]
}) {
  const { space, online, refresh } = useSettings()
  const [apiKey, key] = useState(''),
    [base, url] = useState<string>(template?.baseUrl ?? service?.baseUrl ?? ''),
    [manual, edit] = useState(() => draftModel(template?.model ?? '', template))
  const { model } = manual
  const [keyless, skip] = useState(!!service || !!template?.keyless)
  const address = URL.parse(base.trim())
  const local = address && loopback(address)
  const named = localServices.find((s) => s.baseUrl === base.trim())
  const [provider, label] = useState<string>(template?.provider ?? service?.name ?? 'OpenAI 兼容')
  const [remember, save] = useState(!template?.temporary)
  function set(value: string) {
    edit({ ...manual, model: value, reasoning: value.trim() === model.trim() ? manual.reasoning : '' })
  }
  const fallback = usePresets(!presets)
  const catalog = presets ?? fallback.value
  const gateway = useGatewayModels()
  const [version, review] = useState(space.version)
  const changed = gateway.models && version !== space.version
  const baseUrl = customBaseUrl(base.trim())
  const localDiscovery = service && named && keyless
  const connectionId = manual.id.trim() || (named ? named.id + '/' + model.trim() : model.trim())
  const duplicate = space.connections.some((c) => c.id === connectionId)
  const valid =
    baseUrl &&
    (keyless ? local : apiKey.trim()) &&
    provider.trim() &&
    (gateway.models ? gateway.chosen.length && !gateway.conflict : !duplicate && model.trim())
  return (
    <Modal
      medium
      title={service?.name ?? '自定义兼容服务'}
      submit={
        gateway.models
          ? gateway.chosen.length
            ? '添加 ' + gateway.chosen.length + ' 个模型'
            : '添加模型'
          : '确认连接'
      }
      disabled={!online || !valid || gateway.busy || changed}
      onSubmit={async () => {
        if (!baseUrl) throw new Fault('invalid_endpoint', 422)
        const common = {
          provider: provider.trim(),
          baseUrl,
          apiKey: keyless ? undefined : apiKey.trim(),
          keyless: keyless || undefined,
          remember,
          confirmed: true,
        }
        if (gateway.models) {
          await request(space, '/connections/batch', {
            ...common,
            version,
            models: gateway.chosen.map((item) => profile(item, catalog)),
          })
        } else {
          await request(space, '/connections', {
            ...common,
            ...profile(manual, catalog),
            id: connectionId,
          })
        }
        key('')
        refresh()
        done()
      }}
    >
      <p className="muted">
        使用 Chat Completions 接口。填写 HTTPS 或本机回环地址，根地址会自动补上 /v1。
      </p>
      <div className="custom-endpoint">
        <label className="field">
          服务地址
          <input
            data-focus
            type="url"
            required
            autoComplete="off"
            value={base}
            placeholder="https://example.com/v1"
            onChange={(e) => {
              gateway.reset()
              url(e.target.value)
              edit({ ...manual, reasoning: '' })
              key('')
              skip(false)
            }}
          />
        </label>
        <label className="field">
          服务商
          <input required value={provider} onChange={(e) => label(e.target.value)} />
        </label>
      </div>
      {base.trim() && !baseUrl && (
        <small role="alert" className="negative">
          请用 HTTPS 或本机回环地址，不要包含账号、查询参数或片段。
        </small>
      )}
      {local && (
        <label className="tick">
          <input
            type="checkbox"
            checked={keyless}
            onChange={(e) => {
              if (!gateway.public || service) gateway.reset()
              skip(e.target.checked)
              key('')
            }}
          />
          本机服务不需要密钥
        </label>
      )}
      {!keyless && (
        <KeyField
          value={apiKey}
          set={(value) => {
            if (!gateway.public) gateway.reset()
            key(value)
          }}
        />
      )}
      {localDiscovery ? (
        <LocalModels key={named.id} service={named.id} value={model} select={set} />
      ) : (
        !gateway.models && (
          <div className="row wrap">
            <button
              type="button"
              className="secondary"
              disabled={!baseUrl || !online || gateway.busy}
              onClick={() => baseUrl && gateway.load(baseUrl, apiKey.trim() || undefined)}
            >
              {gateway.busy ? '正在读取…' : '获取模型'}
            </button>
            <small className="muted">
              {apiKey.trim() ? '仅向上方地址发送当前密钥，读取模型列表。' : '读取公开列表，不附带密钥。'}
            </small>
          </div>
        )
      )}
      {gateway.error && (
        <small role="alert" className="negative">
          {gateway.error}
        </small>
      )}
      {gateway.public && !keyless && !apiKey.trim() && (
        <small className="muted">
          已读取公开列表。添加模型前请填写 API 密钥{local && '，或确认本机服务无需密钥'}。
        </small>
      )}
      {gateway.public && apiKey.trim() && !gateway.chosen.length && (
        <div className="row wrap">
          <small className="muted grow">当前为公开列表。</small>
          <button
            type="button"
            className="secondary"
            disabled={!online || !baseUrl}
            onClick={() => baseUrl && gateway.load(baseUrl, apiKey.trim())}
          >
            用密钥重新获取
          </button>
        </div>
      )}
      {gateway.models ? (
        <GatewayModels catalog={gateway} presets={catalog} />
      ) : (
        <>
          <label className="field">
            模型标识
            <input required value={model} onChange={(e) => set(e.target.value)} placeholder="模型 ID" />
          </label>
          <ModelOptions value={manual} set={edit} presets={catalog} duplicate={duplicate} />
        </>
      )}
      {changed && (
        <div className="row wrap notice" role="alert">
          <small className="grow">连接设置已更新。请核对所选模型和连接名称。</small>
          <button type="button" className="secondary" onClick={() => review(space.version)}>
            已核对
          </button>
        </div>
      )}
      {!keyless && gateway.chosen.length > 1 && (
        <small className="muted">
          这 {gateway.chosen.length} 个模型共用密钥，后续更新或清除将同时生效。
        </small>
      )}
      <Privacy remember={remember} set={save} keyless={keyless} />
    </Modal>
  )
}
export function EditModel({
  target,
  version,
  focusCapacity,
}: {
  target: Connection
  version: string
  focusCapacity?: boolean
}) {
  const { space, online, refresh } = useSettings()
  const [value, set] = useState(() => draftModel(target.model, target))
  const catalog = usePresets()
  const data = profile(value, catalog.value)
  const invalid = data.contextWindow !== undefined && data.contextWindow <= data.maxTokens
  const stale = space.version !== version
  return (
    <Modal
      title="编辑模型"
      submit="保存设置"
      disabled={!online || invalid || stale}
      onSubmit={async () => {
        await request(
          space,
          '/connections/model',
          {
            id: target.id,
            version,
            confirmed: true,
            reasoning: data.reasoning,
            maxTokens: data.maxTokens,
            contextWindow: data.contextWindow,
            maxBatchBytes: data.maxBatchBytes,
          },
          undefined,
          'PUT',
        )
        refresh()
      }}
    >
      <strong className="path">
        {target.provider} / {target.model}
      </strong>
      <ModelOptions
        value={value}
        set={set}
        presets={catalog.value}
        duplicate={false}
        editing
        focusCapacity={focusCapacity}
      />
      {invalid && <p className="negative">输出预留须小于上下文窗口。</p>}
      {stale && <p className="notice">设置已在其他窗口更新，请重新打开编辑。</p>}
      <small className="muted">
        仅修改这个模型，保留原密钥和会话。更改思考方式后，使用此连接的旧分支会提示核对模型服务。
      </small>
    </Modal>
  )
}

function RetryDialog() {
  const { space, online, refresh } = useSettings()
  const [version] = useState(space.version)
  const [count, setCount] = useState(String(space.retry.count))
  const [interval, setInterval] = useState(String(space.retry.interval))
  const stale = version !== space.version
  return (
    <Modal
      title="模型自动重试"
      submit="保存设置"
      disabled={!online || stale}
      onSubmit={async () => {
        await request(
          space,
          '/retry',
          { count: Number(count), interval: Number(interval), version },
          undefined,
          'PUT',
        )
        refresh()
      }}
    >
      <p>遇到网络中断、服务繁忙或限流时，自动重试尚未输出正文或调用工具的模型请求。</p>
      <div className="row field-row">
        <label className="field grow">
          最多重试次数
          <input
            type="number"
            data-focus
            required
            min={0}
            max={maxRetries}
            step={1}
            value={count}
            onChange={(e) => setCount(e.target.value)}
          />
          <small>0 至 {maxRetries} 次，0 表示关闭</small>
        </label>
        <label className="field grow">
          重试间隔（秒）
          <input
            type="number"
            required
            min={1}
            max={maxInterval}
            step={1}
            value={interval}
            onChange={(e) => setInterval(e.target.value)}
          />
          <small>1 至 {maxInterval} 秒</small>
        </label>
      </div>
      <p className="muted">
        适用于所有项目的后续请求。服务要求等待更久时会延长间隔，超过 {maxInterval}{' '}
        秒会暂停。重试可能产生额外费用。
      </p>
      <div className="row">
        <button
          type="button"
          onClick={() => {
            setCount(String(defaultRetry.count))
            setInterval(String(defaultRetry.interval))
          }}
        >
          恢复默认
        </button>
      </div>
      {stale && <p className="notice">设置已更新，请重新打开核对。</p>}
    </Modal>
  )
}
function RetryButton() {
  const { space, online } = useSettings()
  const { open } = useDialogs()
  return (
    <button
      type="button"
      className="retry-option row"
      aria-label="自动重试"
      disabled={!online}
      onClick={() => open(<RetryDialog />)}
    >
      <RefreshCw />
      <span className="grow">自动重试</span>
      <small>
        {space.retry.count
          ? '最多 ' + space.retry.count + ' 次 · 间隔 ' + space.retry.interval + ' 秒'
          : '已关闭'}
      </small>
      <ChevronRight />
    </button>
  )
}
export function Models() {
  const { space, online, refresh } = useSettings()
  const { open } = useDialogs()
  const project = 'id' in space
  const [adding, add] = useState(false),
    [problem, fail] = useState(''),
    [busy, pending] = useState(false)
  const [filter, search] = useState('')
  const query = filter.trim().toLowerCase()
  const visible = space.connections.filter(
    (c) =>
      !query ||
      [c.id, c.provider, c.model, c.baseUrl].some((value) => value.toLowerCase().includes(query)),
  )
  const groups = new Set(visible.map((c) => c.group))
  async function choose(model: string | null, source: 'global' | 'project') {
    fail('')
    pending(true)
    try {
      await request(space, '/default', { model, source, version: space.version }, undefined, 'PUT')
      refresh()
    } catch (e) {
      fail(describe(e))
    } finally {
      pending(false)
    }
  }
  if (!space.connections.length || adding)
    return (
      <>
        {adding && (
          <div className="row">
            <button type="button" onClick={() => add(false)}>
              <ArrowLeft />
              已添加的模型
            </button>
          </div>
        )}
        {!adding && <RetryButton />}
        <Directory done={() => add(false)} />
      </>
    )
  return (
    <>
      <header className="model-head">
        <div className="grow">
          <h3>模型连接</h3>
          <p className="muted">
            {project ? '项目默认优先，已有分支保留原选择。' : '这些连接供本机工作台的所有项目使用。'}
          </p>
        </div>
        <button
          className="primary"
          type="button"
          disabled={!online}
          onClick={() => {
            search('')
            add(true)
          }}
        >
          <Plus />
          添加模型
        </button>
      </header>
      <RetryButton />
      {problem && (
        <p className="negative" role="alert">
          {problem}
        </p>
      )}
      {space.missingDefault && (
        <p className="notice">默认连接缺失，请补充连接或重新选择同一范围的默认模型。</p>
      )}
      {(space.source === 'project' || space.explicitGlobal) && (
        <div className="row wrap default-row">
          <small className="grow">
            {!project
              ? '已设置全局默认模型。'
              : space.source === 'project'
                ? '本项目单独指定了默认模型。'
                : '本项目使用全局默认模型。'}
          </small>
          {project && space.source === 'project' && (
            <button
              type="button"
              disabled={busy || !online || space.readOnly}
              title={space.readOnly ? '项目只读' : undefined}
              onClick={() => choose(null, 'project')}
            >
              恢复跟随全局
            </button>
          )}
          {space.explicitGlobal && (
            <button
              type="button"
              disabled={busy || !online}
              title="清除后按启动参数和连接顺序选择"
              onClick={() => choose(null, 'global')}
            >
              取消全局默认
            </button>
          )}
        </div>
      )}
      {space.connections.length > 5 && (
        <div className="filter-models">
          <Search />
          <input
            type="search"
            placeholder="搜索服务商、模型、连接名称或地址"
            aria-label="筛选已添加的模型"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        </div>
      )}
      {!visible.length && (
        <p className="muted" role="status">
          没有匹配的连接。
        </p>
      )}
      {space.connections
        .filter((c) => c.id === c.group && groups.has(c.id))
        .map((p) => (
          <section className="connection-group" key={p.id}>
            <div className="provider-bar">
              <Mark id={p.preset} />
              <div className="grow">
                <b>{p.provider}</b>
                <p className="muted">{p.baseUrl}</p>
              </div>
              <span className={p.available ? 'accent' : 'negative'}>
                {p.keyless ? '本机免密' : p.available ? '已配置密钥' : '缺少密钥'}
              </span>
            </div>
            {visible
              .filter((c) => c.group === p.id)
              .map((m) => (
                <div className="connection-row" key={m.id}>
                  <div className="row wrap">
                    <strong>
                      {m.provider} / {m.model}
                    </strong>
                    {m.id === space.model && (
                      <span className="chip accent">
                        <Check />
                        {space.source === 'project'
                          ? '项目默认'
                          : space.explicitGlobal
                            ? '全局默认'
                            : '默认'}
                      </span>
                    )}
                    {space.source === 'project' && m.id === space.globalModel && (
                      <span className="chip">全局默认</span>
                    )}
                  </div>
                  <p className="muted">
                    窗口 {m.contextWindow?.toLocaleString() ?? '未知'} · 输出预留{' '}
                    {m.maxTokens.toLocaleString()}
                    {m.maxBatchBytes ? ' · 正文上限 ' + m.maxBatchBytes + ' 字节' : ''} · 思考{' '}
                    {m.preset || m.protocol
                      ? (!m.preset && !m.reasoning ? '自动 · ' : '') + levelList(m.levels)
                      : '服务默认'}
                  </p>
                  <div className="row wrap model-actions">
                    {m.editable && (
                      <button
                        type="button"
                        className="accent"
                        disabled={!online || busy}
                        onClick={() => open(<EditModel target={m} version={space.version} />)}
                      >
                        编辑模型
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!m.available || busy || !online}
                      onClick={() => open(<Probe target={m} />)}
                    >
                      测试连接
                    </button>
                    {!m.preset && (
                      <button
                        type="button"
                        disabled={!online}
                        onClick={() => open(<CustomForm template={m} done={() => add(false)} />)}
                      >
                        按此配置新增
                      </button>
                    )}
                    {!m.preset && m.id !== m.model && <small className="muted">{m.id}</small>}
                    {m.temporary ? (
                      <small>临时连接</small>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy || !online || !m.available}
                          onClick={() => choose(m.id, 'global')}
                        >
                          设为全局默认
                        </button>
                        {project && (
                          <button
                            type="button"
                            disabled={busy || !online || !m.available || space.readOnly}
                            title={space.readOnly ? '无法向只读项目写入设置' : undefined}
                            onClick={() => choose(m.id, 'project')}
                          >
                            设为项目默认
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            {!p.keyless && (
              <div className="key-bar row wrap">
                <small className="muted grow">
                  {p.shared > 1
                    ? p.shared + ' 个模型共用密钥'
                    : p.temporary
                      ? '临时连接'
                      : '仅在服务内保存密钥'}
                </small>
                <button
                  type="button"
                  disabled={!online}
                  onClick={() => open(<Credentials target={p} />)}
                >
                  <KeyRound />
                  更新密钥
                </button>
                {p.available && (
                  <button
                    type="button"
                    disabled={!online}
                    onClick={() => open(<Credentials target={p} forget />)}
                  >
                    清除密钥
                  </button>
                )}
              </div>
            )}
          </section>
        ))}
    </>
  )
}
