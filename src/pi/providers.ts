import type { SimpleStreamOptions, ThinkingLevel, TranscriptContext } from '@earendil-works/pi-ai'
import { streamSimple as claude } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as gemini } from '@earendil-works/pi-ai/api/google-generative-ai'
import { stream as chat, streamSimple as simpleChat } from '@earendil-works/pi-ai/api/openai-completions'
import { streamSimple as responses } from '@earendil-works/pi-ai/api/openai-responses'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek'
import { googleProvider } from '@earendil-works/pi-ai/providers/google'
import { minimaxCnProvider } from '@earendil-works/pi-ai/providers/minimax-cn'
import { moonshotaiCnProvider } from '@earendil-works/pi-ai/providers/moonshotai-cn'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { openrouterProvider } from '@earendil-works/pi-ai/providers/openrouter'
import { qwenTokenPlanCnProvider } from '@earendil-works/pi-ai/providers/qwen-token-plan-cn'
import { xaiProvider } from '@earendil-works/pi-ai/providers/xai'
import { zaiCodingCnProvider } from '@earendil-works/pi-ai/providers/zai-coding-cn'
import type { Thinking } from '../core/index.ts'
import { requireThat } from '../core/ledger.ts'
import { type Connection, endpoint } from '../policy/connections.ts'
import type { ChatModel } from './transcript.ts'

// Static, offline allowlist. Do not resolve SDK credentials or refresh remote catalogs.
interface Preset {
  id: string
  name: string
  models: readonly ChatModel[]
}
const qwen = qwenTokenPlanCnProvider()
  .getModels()
  .filter((m) => /^qwen(?:3\.8|4)-/.test(m.id))
const presets: Preset[] = [
  { id: 'deepseek', name: 'DeepSeek', models: deepseekProvider().getModels() },
  {
    id: 'openai',
    name: 'OpenAI',
    models: openaiProvider()
      .getModels()
      .filter((m) => /^gpt-[456]/.test(m.id) && !/(cyber|healthcare|-20\d{2}-)/.test(m.id)),
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    models: anthropicProvider()
      .getModels()
      .filter((m) => m.id.startsWith('claude-') && !/-20\d{6}$/.test(m.id)),
  },
  {
    id: 'google',
    name: 'Google Gemini',
    models: googleProvider()
      .getModels()
      .filter((m) => /^gemini-3[.-]/.test(m.id) && !m.id.endsWith('customtools')),
  },
  {
    id: 'dashscope',
    name: '通义千问 · 百炼',
    models: qwen.map((m) => ({
      ...m,
      provider: 'dashscope',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    })),
  },
  { id: 'moonshotai-cn', name: 'Kimi · 月之暗面', models: moonshotaiCnProvider().getModels() },
  {
    id: 'minimax-cn',
    name: 'MiniMax 国内',
    models: minimaxCnProvider()
      .getModels()
      .filter((m) => m.id === 'MiniMax-M4'),
  },
  { id: 'zai-coding-cn', name: '智谱 GLM Coding Plan', models: zaiCodingCnProvider().getModels() },
  { id: 'qwen-token-plan-cn', name: '千问 Token Plan', models: qwen },
  { id: 'xai', name: 'xAI', models: xaiProvider().getModels() },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    models: openrouterProvider()
      .getModels()
      .filter(
        (m) =>
          m.api === 'openai-completions' &&
          m.baseUrl === 'https://openrouter.ai/api/v1' &&
          m.thinkingLevelMap &&
          /^(?:deepseek\/deepseek-v4|openai\/gpt-[56]|google\/gemini-3|moonshotai\/kimi-k3)/.test(
            m.id,
          ) &&
          !/(cyber|healthcare|:|vision|image|customtools|-[0-9]{4})/.test(m.id),
      ) as ChatModel[],
  },
]
export function providerCatalog() {
  return presets.map(({ id, name, models }) => ({
    id,
    name,
    baseUrl: models[0].baseUrl,
    models: models.map((m) => {
      const maxTokens = Math.min(m.maxTokens, m.reasoning ? 16384 : 4096)
      const { levels, recommended } = resolveModel({
        preset: id,
        provider: name,
        model: m.id,
        baseUrl: m.baseUrl,
        maxTokens,
      })
      return {
        model: m.id,
        name: m.name,
        contextWindow: m.contextWindow,
        maxTokens,
        levels,
        recommended,
      }
    }),
  }))
}
export function requestURL(model: ChatModel) {
  switch (model.api) {
    case 'openai-completions':
      return model.baseUrl + '/chat/completions'
    case 'openai-responses':
      return model.baseUrl + '/responses'
    case 'anthropic-messages':
      return model.baseUrl + '/v1/messages?beta=true'
    case 'google-generative-ai':
      return model.baseUrl + '/models/' + encodeURIComponent(model.id) + ':streamGenerateContent?alt=sse'
  }
}
export function resolveModel(c: Omit<Connection, 'apiKey'>, level?: Thinking) {
  const baseUrl = endpoint(c.baseUrl)
  let model: ChatModel
  if (c.preset !== undefined) {
    const known = presets.find((p) => p.id === c.preset)?.models.find((m) => m.id === c.model)
    requireThat(known && baseUrl === known.baseUrl, 'invalid_preset')
    requireThat(
      c.maxTokens <= known.maxTokens && (c.contextWindow ?? 0) <= known.contextWindow,
      'invalid_limit',
    )
    model = { ...known, maxTokens: c.maxTokens, contextWindow: c.contextWindow ?? known.contextWindow }
    // Trees fixes the effort independently for each request. Do not synthesize mid-turn configuration messages.
    if (model.api === 'anthropic-messages')
      model.compat = { ...model.compat, supportsMidConvoEffort: false }
    if (model.api === 'openai-responses')
      model.compat = { ...model.compat, supportsMidConvoEffort: false }
  } else {
    model = {
      provider: 'trees-custom',
      id: c.model,
      name: c.model,
      baseUrl,
      api: 'openai-completions',
      input: ['text'],
      reasoning: !!c.reasoning,
      thinkingLevelMap: c.reasoning?.startsWith('deepseek') ? { max: 'max' } : undefined,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: c.contextWindow ?? 0,
      maxTokens: c.maxTokens,
      compat: {
        supportsReasoningEffort:
          c.reasoning === 'effort' || c.reasoning?.startsWith('deepseek') === true,
        thinkingFormat:
          c.reasoning === 'qwen'
            ? 'qwen'
            : c.reasoning === 'toggle' || c.reasoning?.startsWith('deepseek')
              ? 'deepseek'
              : 'openai',
        requiresReasoningContentOnAssistantMessages:
          c.reasoning?.startsWith('deepseek') || c.reasoning === 'toggle',
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsStrictMode: false,
        maxTokensField: 'max_tokens',
      },
    }
  }
  let levels: Thinking[] = model.reasoning ? getSupportedThinkingLevels(model) : []
  if (model.api === 'anthropic-messages' && model.compat?.forceAdaptiveThinking)
    levels = levels.filter((x) => x !== 'minimal')
  if (
    model.api === 'openai-completions' &&
    model.reasoning &&
    model.provider === 'moonshotai-cn' &&
    model.id.startsWith('kimi-k2.')
  )
    levels = ['off', 'on']
  if (c.reasoning) {
    requireThat(!c.preset, 'invalid_preset')
    switch (c.reasoning) {
      case 'toggle':
      case 'qwen':
        levels = ['off', 'on']
        break
      case 'effort':
        levels = ['low', 'medium', 'high']
        break
      case 'deepseek':
        levels = ['off', 'low', 'high', 'max']
        break
      case 'deepseek-pro':
        levels = ['off', 'high', 'max']
        break
      default:
        requireThat(false, 'invalid_connection')
    }
  }
  const recommended = levels.includes('medium')
    ? 'medium'
    : levels.includes('high')
      ? 'high'
      : levels.includes('on')
        ? 'on'
        : levels[0]
  const selected = level ?? recommended
  requireThat(selected === undefined || levels.includes(selected), 'unsupported_thinking')
  const reasoning: ThinkingLevel | undefined =
    selected === 'off' ? undefined : selected === 'on' ? 'high' : selected
  return { model, levels, recommended, reasoning }
}
export function stream(model: ChatModel, context: TranscriptContext, options: SimpleStreamOptions) {
  switch (model.api) {
    case 'openai-responses':
      return responses(model, context, options)
    case 'anthropic-messages':
      return claude(model, context, options)
    case 'google-generative-ai':
      return gemini(model, context, options)
    case 'openai-completions':
      return model.reasoning ? simpleChat(model, context, options) : chat(model, context, options)
  }
}
