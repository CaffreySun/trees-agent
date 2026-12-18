import { SlidersHorizontal } from 'lucide-react'
import { customLevels, matchReasoning, type Protocol } from '../policy/reasoning.ts'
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

const labels: Record<Protocol, string> = {
  effort: '三档',
  'effort-4': '四档',
  'effort-5': '五档',
  deepseek: 'DeepSeek Flash',
  'deepseek-pro': 'DeepSeek Pro',
  toggle: 'thinking.type 开关',
  qwen: 'enable_thinking 开关',
}

export function modeLabel(value: ModelDraft, presets?: Provider[]) {
  const mode = value.reasoning || matchReasoning(value.model, presets)
  return mode && Object.hasOwn(labels, mode)
    ? (value.reasoning ? '' : '自动 · ') + labels[mode as Protocol]
    : '服务默认'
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
  const { model, reasoning, id, tokens, context, bytes } = value
  const auto = matchReasoning(model, presets)
  return (
    <>
      <label className="field">
        此模型的思考方式
        <select
          disabled={!model.trim()}
          value={reasoning}
          onChange={(e) => set({ ...value, reasoning: e.target.value })}
        >
          <option value="">自动匹配 · {auto ? labels[auto] : '服务默认'}</option>
          <option value="default">服务默认 · 不发送思考参数</option>
          {(Object.keys(labels) as Protocol[]).map((mode) => (
            <option value={mode} key={mode}>
              {labels[mode]} · {levelList(customLevels[mode])}
            </option>
          ))}
        </select>
      </label>
      {!reasoning && model.trim() && (
        <small className="muted">
          {auto
            ? '已匹配 ' + levelList(customLevels[auto]) + '。网关不支持时可改为「服务默认」。'
            : '未匹配到已知模型。默认不发送思考参数，可手动选择。'}
        </small>
      )}
      {(reasoning === 'effort' || reasoning === 'effort-4' || reasoning === 'effort-5') && (
        <small className="muted">请确认网关支持所选档位的 reasoning_effort 参数。</small>
      )}
      {duplicate && (
        <p className="notice">连接名已使用。请在「连接名称和容量」中指定新名称。原连接和历史将保留。</p>
      )}
      <details className="advanced" open={focusCapacity}>
        <summary>
          <SlidersHorizontal />
          {editing ? '模型容量' : '连接名称和容量'}
        </summary>
        {!editing && (
          <label className="field">
            连接名称
            <input
              value={id}
              onChange={(e) => set({ ...value, id: e.target.value })}
              placeholder={model || '默认使用模型标识'}
            />
          </label>
        )}
        <div className="row field-row">
          <label className="field grow">
            上下文窗口
            <input
              type="number"
              data-focus={focusCapacity || undefined}
              min="1"
              value={context}
              placeholder="未知"
              onChange={(e) => set({ ...value, context: e.target.value })}
            />
          </label>
          <label className="field grow">
            输出预留
            <input
              type="number"
              min="1"
              value={tokens}
              placeholder={String(suggestedOutput(value, presets))}
              onChange={(e) => set({ ...value, tokens: e.target.value })}
            />
          </label>
        </div>
        <small className="muted">输出预留包含推理和回复，留空使用建议值。</small>
        <label className="field">
          单批消息正文上限（UTF-8 字节）
          <input
            type="number"
            min="1"
            value={bytes}
            placeholder="不另设限制"
            onChange={(e) => set({ ...value, bytes: e.target.value })}
          />
        </label>
      </details>
    </>
  )
}
