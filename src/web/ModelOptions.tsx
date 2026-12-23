import { SlidersHorizontal } from 'lucide-react'
import type { MessageKey } from '../i18n/index.ts'
import { customLevels, matchReasoning, type Protocol } from '../policy/reasoning.ts'
import { useT } from './i18n.tsx'
import { t } from './locale.ts'
import { levelList } from './thinking.ts'
import type { Connection, Provider } from './types.ts'

export function draftModel(model: string, template?: Connection) {
  return {
    model,
    id: '',
    reasoning: String(template?.reasoning ?? ''),
    tokens: String(template?.maxTokens ?? ''),
    context: String(template?.contextWindow ?? ''),
    bytes: String(template?.maxBatchBytes ?? ''),
  }
}
export type ModelDraft = ReturnType<typeof draftModel>

function suggestedOutput(value: ModelDraft, presets?: Provider[]) {
  const mode = value.reasoning || matchReasoning(value.model, presets)
  const window = Number(value.context)
  return mode && mode !== 'default' && (!window || window >= 32000) ? 16384 : 4096
}

export function profile(value: ModelDraft, presets?: Provider[]) {
  const { id, model, reasoning, tokens, context, bytes } = value
  return {
    id: id.trim() || model.trim(),
    model: model.trim(),
    reasoning: reasoning || undefined,
    maxTokens: tokens ? Number(tokens) : suggestedOutput(value, presets),
    contextWindow: context ? Number(context) : undefined,
    maxBatchBytes: bytes ? Number(bytes) : undefined,
  }
}

const modeKeys: Record<Protocol, MessageKey> = {
  effort: 'models.mode.effort',
  'effort-4': 'models.mode.effort4',
  'effort-5': 'models.mode.effort5',
  deepseek: 'models.mode.deepseek',
  'deepseek-pro': 'models.mode.deepseekPro',
  toggle: 'models.mode.toggle',
  qwen: 'models.mode.qwen',
}

export function modeLabel(value: ModelDraft, presets?: Provider[]) {
  const mode = value.reasoning || matchReasoning(value.model, presets)
  if (!(mode && Object.hasOwn(modeKeys, mode))) return t('models.mode.serviceDefault')
  const label = t(modeKeys[mode as Protocol])
  return value.reasoning ? label : t('models.mode.auto', { mode: label })
}

export function ModelOptions({
  value,
  set,
  presets,
  duplicate,
  editing,
  focusCapacity,
}: {
  value: ModelDraft
  set: (next: ModelDraft) => void
  presets?: Provider[]
  duplicate: boolean
  editing?: boolean
  focusCapacity?: boolean
}) {
  const tr = useT()
  const { model, reasoning, id, tokens, context, bytes } = value
  const auto = matchReasoning(model, presets)
  return (
    <>
      <label className="field">
        {tr('models.options.reasoningLabel')}
        <select
          disabled={!model.trim()}
          value={reasoning}
          onChange={(e) => set({ ...value, reasoning: e.target.value })}
        >
          <option value="">
            {tr('models.options.autoMatch', {
              mode: auto ? tr(modeKeys[auto]) : tr('models.mode.serviceDefault'),
            })}
          </option>
          <option value="default">{tr('models.options.defaultOption')}</option>
          {(Object.keys(modeKeys) as Protocol[]).map((mode) => (
            <option value={mode} key={mode}>
              {tr(modeKeys[mode])} · {levelList(customLevels[mode])}
            </option>
          ))}
        </select>
      </label>
      {!reasoning && model.trim() && (
        <small className="muted">
          {auto
            ? tr('models.options.matched', { levels: levelList(customLevels[auto]) })
            : tr('models.options.unmatched')}
        </small>
      )}
      {(reasoning === 'effort' || reasoning === 'effort-4' || reasoning === 'effort-5') && (
        <small className="muted">{tr('models.options.effortHint')}</small>
      )}
      {duplicate && <p className="notice">{tr('models.options.duplicateName')}</p>}
      <details className="advanced" open={focusCapacity}>
        <summary>
          <SlidersHorizontal />
          {editing ? tr('models.options.capacity') : tr('models.options.connectionAndCapacity')}
        </summary>
        {!editing && (
          <label className="field">
            {tr('models.options.connectionName')}
            <input
              value={id}
              onChange={(e) => set({ ...value, id: e.target.value })}
              placeholder={model || tr('models.options.connectionNamePlaceholder')}
            />
          </label>
        )}
        <div className="row field-row">
          <label className="field grow">
            {tr('models.options.contextWindow')}
            <input
              type="number"
              data-focus={focusCapacity || undefined}
              min="1"
              value={context}
              placeholder={tr('common.unknown')}
              onChange={(e) => set({ ...value, context: e.target.value })}
            />
          </label>
          <label className="field grow">
            {tr('models.options.outputReserve')}
            <input
              type="number"
              min="1"
              value={tokens}
              placeholder={String(suggestedOutput(value, presets))}
              onChange={(e) => set({ ...value, tokens: e.target.value })}
            />
          </label>
        </div>
        <small className="muted">{tr('models.options.reserveHint')}</small>
        <label className="field">
          {tr('models.options.batchLimit')}
          <input
            type="number"
            min="1"
            value={bytes}
            placeholder={tr('models.options.batchPlaceholder')}
            onChange={(e) => set({ ...value, bytes: e.target.value })}
          />
        </label>
      </details>
    </>
  )
}
