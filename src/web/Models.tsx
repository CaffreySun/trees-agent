import {
  ArrowLeft,
  Check,
  ChevronRight,
  KeyRound,
  LockKeyhole,
  Plus,
  Search,
  Server,
  SlidersHorizontal,
} from 'lucide-react'
import { useState } from 'react'
import { localServices, loopback } from '../policy/local-models.ts'
import { LocalModels, Probe } from './ConnectionChecks.tsx'
import { describe, Fault, request } from './client.ts'
import { useLoad } from './live.ts'
import { levelList, levelText, windowText } from './thinking.ts'
import type { Connection, Provider, Space } from './types.ts'
import { Load, Modal, useDialogs, useSite } from './ui.tsx'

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
function groupNames(space: Space, target: Connection) {
  return space.connections
    .filter((m) => m.group === target.group)
    .map((m) => m.model)
    .join('、')
}
function Credentials({ target, forget = false }: { target: Connection; forget?: boolean }) {
  const { space, online, refresh } = useSite()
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
  const { space, online, refresh } = useSite()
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

function Directory({ done }: { done: () => void }) {
  const { space, online } = useSite()
  const { open } = useDialogs()
  const { value, error } = useLoad<Provider[]>('providers', (signal) =>
    request(space, '/presets', undefined, signal),
  )
  return (
    <>
      <div className="provider-intro">
        <h3>选择服务商</h3>
        <p className="muted">选择云服务后，地址、窗口和思考选项会自动匹配。</p>
      </div>
      <div className="local-services row wrap">
        <Server />
        <span>本机服务</span>
        {localServices.map((service) => (
          <button
            type="button"
            key={service.id}
            disabled={!online}
            onClick={() => open(<CustomForm service={service} done={done} />)}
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
            onClick={() => open(<CustomForm done={done} />)}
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
}: {
  done: () => void
  service?: (typeof localServices)[number]
  template?: Connection
}) {
  const { space, online, refresh } = useSite()
  const [apiKey, key] = useState(''),
    [base, url] = useState<string>(template?.baseUrl ?? service?.baseUrl ?? ''),
    [model, setModel] = useState(template?.model ?? ''),
    [id, name] = useState('')
  const [keyless, skip] = useState(!!service || !!template?.keyless)
  const address = URL.parse(base.trim())
  const local = address && loopback(address)
  const named = localServices.find((s) => s.baseUrl === base.trim())
  const [provider, label] = useState<string>(template?.provider ?? service?.name ?? 'OpenAI 兼容'),
    [tokens, reserve] = useState(String(template?.maxTokens ?? 4096)),
    [context, limit] = useState(String(template?.contextWindow ?? '')),
    [bytes, cap] = useState(String(template?.maxBatchBytes ?? ''))
  const [remember, save] = useState(!template?.temporary),
    [reasoning, protocol] = useState<string>(template?.reasoning ?? '')
  function set(value: string) {
    if (value.trim() !== model.trim()) protocol('')
    setModel(value)
  }
  const family = /(?:^|\/)deepseek-(?:v4(?:\.\d+)?-)?(flash|pro)$/i.exec(model.trim())?.[1].toLowerCase()
  const connectionId = id.trim() || (named ? named.id + '/' + model.trim() : model.trim())
  const duplicate = space.connections.some((c) => c.id === connectionId)
  const valid =
    !duplicate && base.trim() && (keyless ? local : apiKey.trim()) && model.trim() && provider.trim()
  return (
    <Modal
      title={service?.name ?? '自定义兼容服务'}
      submit="确认连接"
      disabled={!online || !valid}
      onSubmit={async () => {
        const target = URL.parse(base.trim())
        if (!target || /[?#\\\s]/.test(base.trim())) throw new Fault('invalid_endpoint', 422)
        if (target.pathname === '/') target.pathname = '/v1'
        await request(space, '/connections', {
          provider: provider.trim(),
          id: connectionId,
          model: model.trim(),
          baseUrl: target.href,
          reasoning: reasoning || undefined,
          apiKey: keyless ? undefined : apiKey.trim(),
          keyless: keyless || undefined,
          remember,
          confirmed: true,
          maxTokens: Number(tokens),
          contextWindow: context ? Number(context) : undefined,
          maxBatchBytes: bytes ? Number(bytes) : undefined,
        })
        key('')
        refresh()
        done()
      }}
    >
      <p className="muted">
        使用 Chat Completions 接口。填写 HTTPS 或本机回环地址，根地址会自动补上 /v1。
      </p>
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
            url(e.target.value)
            protocol('')
            key('')
            skip(false)
          }}
        />
      </label>
      {named && <LocalModels key={named.id} service={named.id} value={model} select={set} />}
      <div className="row field-row">
        <label className="field grow">
          服务商
          <input required value={provider} onChange={(e) => label(e.target.value)} />
        </label>
        <label className="field grow">
          模型标识
          <input required value={model} onChange={(e) => set(e.target.value)} placeholder="模型 ID" />
        </label>
      </div>
      <label className="field">
        思考协议
        <select aria-label="思考协议" value={reasoning} onChange={(e) => protocol(e.target.value)}>
          <option value="">服务默认 · 不发送思考参数</option>
          <option value="effort">reasoning_effort · 低 / 中 / 高</option>
          <option value="deepseek">DeepSeek Flash · 关闭 / 低 / 高 / 最高</option>
          <option value="deepseek-pro">DeepSeek Pro · 关闭 / 高 / 最高</option>
          <option value="toggle">thinking.type · 开关</option>
          <option value="qwen">enable_thinking · 开关</option>
        </select>
      </label>
      {!reasoning && family && (
        <div className="row wrap">
          <small className="grow muted">网关支持原厂思考参数时可用。</small>
          <button
            type="button"
            className="secondary"
            onClick={() => protocol(family === 'flash' ? 'deepseek' : 'deepseek-pro')}
          >
            使用 DeepSeek {family === 'flash' ? 'Flash' : 'Pro'} 选项
          </button>
        </div>
      )}
      {local && (
        <label className="tick">
          <input
            type="checkbox"
            checked={keyless}
            onChange={(e) => {
              skip(e.target.checked)
              key('')
            }}
          />
          本机服务不需要密钥
        </label>
      )}
      {!keyless && <KeyField value={apiKey} set={key} />}
      {duplicate && (
        <p className="notice">
          连接名已使用。更换模型标识，或展开下方设置指定新名称。原连接和历史将保留。
        </p>
      )}
      <details className="advanced">
        <summary>
          <SlidersHorizontal />
          连接名称和容量
        </summary>
        <label className="field">
          连接名称
          <input
            value={id}
            onChange={(e) => name(e.target.value)}
            placeholder={model || '默认使用模型标识'}
          />
        </label>
        <div className="row field-row">
          <label className="field grow">
            上下文窗口
            <input
              type="number"
              min="1"
              value={context}
              placeholder="未知"
              onChange={(e) => limit(e.target.value)}
            />
          </label>
          <label className="field grow">
            输出预留
            <input
              required
              type="number"
              min="1"
              value={tokens}
              onChange={(e) => reserve(e.target.value)}
            />
          </label>
        </div>
        <label className="field">
          单批消息正文上限（UTF-8 字节）
          <input
            type="number"
            min="1"
            value={bytes}
            placeholder="不另设限制"
            onChange={(e) => cap(e.target.value)}
          />
        </label>
      </details>
      <Privacy remember={remember} set={save} keyless={keyless} />
    </Modal>
  )
}
export function Models() {
  const { space, online, refresh } = useSite()
  const { open } = useDialogs()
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
      await request<Space>(
        space,
        '/default',
        { model, source, version: space.version },
        undefined,
        'PUT',
      )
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
        <Directory done={() => add(false)} />
      </>
    )
  return (
    <>
      <header className="model-head">
        <div className="grow">
          <h3>模型连接</h3>
          <p className="muted">项目默认优先，已有分支保留原选择。</p>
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
            {space.source === 'project' ? '本项目单独指定了默认模型。' : '本项目使用全局默认模型。'}
          </small>
          {space.source === 'project' && (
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
                    {levelList(m.levels)}
                  </p>
                  <div className="row wrap model-actions">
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
                        <button
                          type="button"
                          disabled={busy || !online || !m.available || space.readOnly}
                          title={space.readOnly ? '无法向只读项目写入设置' : undefined}
                          onClick={() => choose(m.id, 'project')}
                        >
                          设为项目默认
                        </button>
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
