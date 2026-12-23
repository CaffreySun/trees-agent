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
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { activeLocale, providerLabel } from './locale.ts'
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
  const tr = useT()
  return (
    <label className="field">
      {tr('models.field.apiKey')}
      <input
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        required
        maxLength={8192}
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder={tr('models.field.apiKeyPlaceholder')}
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
  const tr = useT()
  return (
    <div className="privacy">
      <label className="tick">
        <input type="checkbox" checked={remember} onChange={(e) => set(e.target.checked)} />
        {tr('models.privacy.remember')}
      </label>
      <p className="muted">
        <LockKeyhole />
        {keyless ? tr('models.privacy.noKey') : tr('models.privacy.sessionKey')}
        {tr('models.privacy.shared')}
      </p>
    </div>
  )
}
function groupNames(space: Pick<Space, 'connections'>, target: Connection) {
  return new Intl.ListFormat(activeLocale(), { type: 'conjunction', style: 'narrow' }).format(
    space.connections.filter((m) => m.group === target.group).map((m) => m.model),
  )
}
function Credentials({ target, forget = false }: { target: Connection; forget?: boolean }) {
  const tr = useT()
  const { space, online, refresh } = useSettings()
  const [apiKey, set] = useState('')
  const [version] = useState(space.version)
  return (
    <Modal
      title={forget ? tr('models.credentials.clearTitle') : tr('models.credentials.updateTitle')}
      danger={forget}
      submit={forget ? tr('models.credentials.clearSubmit') : tr('models.credentials.updateSubmit')}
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
          <strong>{providerLabel(target.provider)}</strong>
          <p className="muted">{target.baseUrl}</p>
        </div>
      </div>
      <p>
        {target.shared > 1
          ? tr('models.credentials.shared', { count: target.shared })
          : tr('models.credentials.appliesTo')}{' '}
        · {groupNames(space, target)}
      </p>
      {forget ? (
        <p className="notice">{tr('models.credentials.clearNotice')}</p>
      ) : (
        <>
          <KeyField value={apiKey} set={set} />
          <p className="muted">{tr('models.credentials.updateHint')}</p>
        </>
      )}
    </Modal>
  )
}
function PresetForm({ provider, done }: { provider: Provider; done: () => void }) {
  const tr = useT()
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
      title={tr('models.preset.addProvider', { provider: providerLabel(provider.name) })}
      submit={amount ? tr('models.action.addModels', { count: amount }) : tr('models.action.addModel')}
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
          <strong>{providerLabel(provider.name)}</strong>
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
          {tr('models.preset.useExistingKey', { model: existing.model })}
        </label>
      )}
      {!current && <KeyField value={apiKey} set={key} />}
      <section className="model-picker">
        <div className="row">
          <h3 className="grow">{tr('models.picker.choose')}</h3>
          <small className="muted">
            {tr('models.picker.selected', { count: amount, total: provider.models.length })}
          </small>
        </div>
        {provider.models.length > 5 && (
          <div className="filter-models">
            <Search />
            <input
              type="search"
              placeholder={tr('models.preset.searchNamePlaceholder')}
              aria-label={tr('models.picker.search')}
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
                    {tr('models.preset.windowMeta', {
                      window: windowText(m.contextWindow),
                      levels: levelList(m.levels),
                    })}
                  </small>
                </span>
                <small className="model-default">
                  {added
                    ? tr('models.preset.added')
                    : m.recommended
                      ? tr('models.preset.recommended', { level: levelText[m.recommended] })
                      : ''}
                </small>
              </label>
            )
          })}
          {!list.length && <p className="muted">{tr('models.picker.empty')}</p>}
        </div>
        <p className="muted">
          {tr('models.preset.catalogNote')}
          {amount > 1 && tr('models.preset.sharedKeyNote')}
        </p>
      </section>
      {current ? (
        <p className="muted">{tr('models.preset.storedLikeOriginal')}</p>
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
  const tr = useT()
  const { online } = useSettings()
  const { open } = useDialogs()
  const { value, error } = usePresets()
  return (
    <>
      <div className="provider-intro">
        <h3>{tr('models.directory.choose')}</h3>
        <p className="muted">{tr('models.directory.intro')}</p>
      </div>
      <div className="local-services row wrap">
        <Server />
        <span>{tr('models.directory.localServices')}</span>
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
              aria-label={providerLabel(p.name)}
              disabled={!online}
              onClick={() => open(<PresetForm provider={p} done={done} />)}
            >
              <Mark id={p.id} />
              <span className="grow">
                <b>{providerLabel(p.name)}</b>
                <small>{tr('models.directory.modelCount', { count: p.models.length })}</small>
              </span>
              <ChevronRight />
            </button>
          ))}
          <button
            type="button"
            aria-label={tr('models.custom.title')}
            disabled={!online}
            onClick={() => open(<CustomForm presets={value} done={done} />)}
          >
            <Mark />
            <span className="grow">
              <b>{tr('models.custom.title')}</b>
              <small>{tr('models.directory.customHint')}</small>
            </span>
            <ChevronRight />
          </button>
        </section>
      ) : (
        <Load error={error} />
      )}
      <p className="muted">
        <LockKeyhole /> {tr('models.directory.noRequest')}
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
  const tr = useT()
  const { space, online, refresh } = useSettings()
  const [apiKey, key] = useState(''),
    [base, url] = useState<string>(template?.baseUrl ?? service?.baseUrl ?? ''),
    [manual, edit] = useState(() => draftModel(template?.model ?? '', template))
  const { model } = manual
  const [keyless, skip] = useState(!!service || !!template?.keyless)
  const address = URL.parse(base.trim())
  const local = address && loopback(address)
  const named = localServices.find((s) => s.baseUrl === base.trim())
  const [provider, label] = useState<string>(
    template?.provider ?? service?.name ?? tr('models.custom.defaultProvider'),
  )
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
      title={service?.name ?? tr('models.custom.title')}
      submit={
        gateway.models
          ? gateway.chosen.length
            ? tr('models.action.addModels', { count: gateway.chosen.length })
            : tr('models.action.addModel')
          : tr('models.custom.connect')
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
      <p className="muted">{tr('models.custom.apiHint')}</p>
      <div className="custom-endpoint">
        <label className="field">
          {tr('models.custom.address')}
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
          {tr('models.custom.provider')}
          <input required value={provider} onChange={(e) => label(e.target.value)} />
        </label>
      </div>
      {base.trim() && !baseUrl && (
        <small role="alert" className="negative">
          {tr('models.custom.invalidUrl')}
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
          {tr('models.custom.keyless')}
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
              {gateway.busy ? tr('common.reading') : tr('models.custom.fetch')}
            </button>
            <small className="muted">
              {apiKey.trim()
                ? tr('models.custom.fetchWithKeyHint')
                : tr('models.custom.fetchPublicHint')}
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
          {local ? tr('models.custom.publicNeedKeyOrLocal') : tr('models.custom.publicNeedKey')}
        </small>
      )}
      {gateway.public && apiKey.trim() && !gateway.chosen.length && (
        <div className="row wrap">
          <small className="muted grow">{tr('models.custom.publicList')}</small>
          <button
            type="button"
            className="secondary"
            disabled={!online || !baseUrl}
            onClick={() => baseUrl && gateway.load(baseUrl, apiKey.trim())}
          >
            {tr('models.custom.refetch')}
          </button>
        </div>
      )}
      {gateway.models ? (
        <GatewayModels catalog={gateway} presets={catalog} />
      ) : (
        <>
          <label className="field">
            {tr('models.custom.modelId')}
            <input
              required
              value={model}
              onChange={(e) => set(e.target.value)}
              placeholder={tr('models.custom.modelIdPlaceholder')}
            />
          </label>
          <ModelOptions value={manual} set={edit} presets={catalog} duplicate={duplicate} />
        </>
      )}
      {changed && (
        <div className="row wrap notice" role="alert">
          <small className="grow">{tr('models.custom.changed')}</small>
          <button type="button" className="secondary" onClick={() => review(space.version)}>
            {tr('models.custom.reviewed')}
          </button>
        </div>
      )}
      {!keyless && gateway.chosen.length > 1 && (
        <small className="muted">
          {tr('models.custom.sharedKey', { count: gateway.chosen.length })}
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
  const tr = useT()
  const { space, online, refresh } = useSettings()
  const [value, set] = useState(() => draftModel(target.model, target))
  const catalog = usePresets()
  const data = profile(value, catalog.value)
  const invalid = data.contextWindow !== undefined && data.contextWindow <= data.maxTokens
  const stale = space.version !== version
  return (
    <Modal
      title={tr('models.edit.title')}
      submit={tr('models.action.saveSettings')}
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
        {providerLabel(target.provider)} / {target.model}
      </strong>
      <ModelOptions
        value={value}
        set={set}
        presets={catalog.value}
        duplicate={false}
        editing
        focusCapacity={focusCapacity}
      />
      {invalid && <p className="negative">{tr('models.edit.reserveInvalid')}</p>}
      {stale && <p className="notice">{tr('models.edit.stale')}</p>}
      <small className="muted">{tr('models.edit.hint')}</small>
    </Modal>
  )
}

function RetryDialog() {
  const tr = useT()
  const { space, online, refresh } = useSettings()
  const [version] = useState(space.version)
  const [count, setCount] = useState(String(space.retry.count))
  const [interval, setInterval] = useState(String(space.retry.interval))
  const stale = version !== space.version
  return (
    <Modal
      title={tr('models.retry.title')}
      submit={tr('models.action.saveSettings')}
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
      <p>{tr('models.retry.dialogHint')}</p>
      <div className="row field-row">
        <label className="field grow">
          {tr('models.retry.count')}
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
          <small>{tr('models.retry.countHint', { max: maxRetries })}</small>
        </label>
        <label className="field grow">
          {tr('models.retry.interval')}
          <input
            type="number"
            required
            min={1}
            max={maxInterval}
            step={1}
            value={interval}
            onChange={(e) => setInterval(e.target.value)}
          />
          <small>{tr('models.retry.intervalHint', { max: maxInterval })}</small>
        </label>
      </div>
      <p className="muted">{tr('models.retry.applies', { max: maxInterval })}</p>
      <div className="row">
        <button
          type="button"
          onClick={() => {
            setCount(String(defaultRetry.count))
            setInterval(String(defaultRetry.interval))
          }}
        >
          {tr('models.action.resetDefaults')}
        </button>
      </div>
      {stale && <p className="notice">{tr('models.retry.stale')}</p>}
    </Modal>
  )
}
function RetryButton() {
  const tr = useT()
  const { space, online } = useSettings()
  const { open } = useDialogs()
  return (
    <button
      type="button"
      className="retry-option row"
      aria-label={tr('models.retry.button')}
      disabled={!online}
      onClick={() => open(<RetryDialog />)}
    >
      <RefreshCw />
      <span className="grow">{tr('models.retry.button')}</span>
      <small>
        {space.retry.count
          ? tr('models.retry.summary', {
              count: space.retry.count,
              interval: space.retry.interval,
            })
          : tr('models.retry.off')}
      </small>
      <ChevronRight />
    </button>
  )
}
export function Models() {
  const tr = useT()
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
      [c.id, c.provider, providerLabel(c.provider), c.model, c.baseUrl].some((value) =>
        value.toLowerCase().includes(query),
      ),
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
              {tr('models.list.added')}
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
          <h3>{tr('models.list.heading')}</h3>
          <p className="muted">
            {project ? tr('models.list.projectNote') : tr('models.list.globalNote')}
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
          {tr('models.action.addModel')}
        </button>
      </header>
      <RetryButton />
      {problem && (
        <p className="negative" role="alert">
          {problem}
        </p>
      )}
      {space.missingDefault && <p className="notice">{tr('models.list.missingDefault')}</p>}
      {(space.source === 'project' || space.explicitGlobal) && (
        <div className="row wrap default-row">
          <small className="grow">
            {!project
              ? tr('models.list.globalDefaultSet')
              : space.source === 'project'
                ? tr('models.list.projectDefaultOwn')
                : tr('models.list.projectUsesGlobal')}
          </small>
          {project && space.source === 'project' && (
            <button
              type="button"
              disabled={busy || !online || space.readOnly}
              title={space.readOnly ? tr('models.project.readOnly') : undefined}
              onClick={() => choose(null, 'project')}
            >
              {tr('models.list.followGlobal')}
            </button>
          )}
          {space.explicitGlobal && (
            <button
              type="button"
              disabled={busy || !online}
              title={tr('models.list.clearGlobalHint')}
              onClick={() => choose(null, 'global')}
            >
              {tr('models.list.clearGlobal')}
            </button>
          )}
        </div>
      )}
      {space.connections.length > 5 && (
        <div className="filter-models">
          <Search />
          <input
            type="search"
            placeholder={tr('models.list.searchPlaceholder')}
            aria-label={tr('models.list.filter')}
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        </div>
      )}
      {!visible.length && (
        <p className="muted" role="status">
          {tr('models.list.noMatch')}
        </p>
      )}
      {space.connections
        .filter((c) => c.id === c.group && groups.has(c.id))
        .map((p) => (
          <section className="connection-group" key={p.id}>
            <div className="provider-bar">
              <Mark id={p.preset} />
              <div className="grow">
                <b>{providerLabel(p.provider)}</b>
                <p className="muted">{p.baseUrl}</p>
              </div>
              <span className={p.available ? 'accent' : 'negative'}>
                {p.keyless
                  ? tr('models.key.keyless')
                  : p.available
                    ? tr('models.key.configured')
                    : tr('models.key.missing')}
              </span>
            </div>
            {visible
              .filter((c) => c.group === p.id)
              .map((m) => (
                <div className="connection-row" key={m.id}>
                  <div className="row wrap">
                    <strong>
                      {providerLabel(m.provider)} / {m.model}
                    </strong>
                    {m.id === space.model && (
                      <span className="chip accent">
                        <Check />
                        {space.source === 'project'
                          ? tr('models.list.defaultProject')
                          : space.explicitGlobal
                            ? tr('models.list.defaultGlobal')
                            : tr('models.list.defaultPlain')}
                      </span>
                    )}
                    {space.source === 'project' && m.id === space.globalModel && (
                      <span className="chip">{tr('models.list.defaultGlobal')}</span>
                    )}
                  </div>
                  <p className="muted">
                    {[
                      tr('models.list.window', {
                        window: m.contextWindow?.toLocaleString() ?? tr('common.unknown'),
                      }),
                      tr('models.list.reserve', { reserve: m.maxTokens.toLocaleString() }),
                      ...(m.maxBatchBytes ? [tr('models.list.batch', { bytes: m.maxBatchBytes })] : []),
                      tr('models.list.thinking', {
                        thinking:
                          m.preset || m.protocol
                            ? m.preset || m.reasoning
                              ? levelList(m.levels)
                              : tr('models.mode.auto', { mode: levelList(m.levels) })
                            : tr('models.mode.serviceDefault'),
                      }),
                    ].join(' · ')}
                  </p>
                  <div className="row wrap model-actions">
                    {m.editable && (
                      <button
                        type="button"
                        className="accent"
                        disabled={!online || busy}
                        onClick={() => open(<EditModel target={m} version={space.version} />)}
                      >
                        {tr('models.edit.title')}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!m.available || busy || !online}
                      onClick={() => open(<Probe target={m} />)}
                    >
                      {tr('models.list.test')}
                    </button>
                    {!m.preset && (
                      <button
                        type="button"
                        disabled={!online}
                        onClick={() => open(<CustomForm template={m} done={() => add(false)} />)}
                      >
                        {tr('models.list.addFrom')}
                      </button>
                    )}
                    {!m.preset && m.id !== m.model && <small className="muted">{m.id}</small>}
                    {m.temporary ? (
                      <small>{tr('models.list.temporary')}</small>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy || !online || !m.available}
                          onClick={() => choose(m.id, 'global')}
                        >
                          {tr('models.list.setGlobal')}
                        </button>
                        {project && (
                          <button
                            type="button"
                            disabled={busy || !online || !m.available || space.readOnly}
                            title={space.readOnly ? tr('models.project.writeForbidden') : undefined}
                            onClick={() => choose(m.id, 'project')}
                          >
                            {tr('models.list.setProject')}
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
                    ? tr('models.list.keyShared', { count: p.shared })
                    : p.temporary
                      ? tr('models.list.temporary')
                      : tr('models.list.keySession')}
                </small>
                <button
                  type="button"
                  disabled={!online}
                  onClick={() => open(<Credentials target={p} />)}
                >
                  <KeyRound />
                  {tr('models.credentials.updateTitle')}
                </button>
                {p.available && (
                  <button
                    type="button"
                    disabled={!online}
                    onClick={() => open(<Credentials target={p} forget />)}
                  >
                    {tr('models.credentials.clearButton')}
                  </button>
                )}
              </div>
            )}
          </section>
        ))}
    </>
  )
}
