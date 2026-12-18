import type { Thinking } from '../core/types.ts'

// Each custom model chooses its own protocol, even on a shared credential.
export const customLevels = {
  effort: ['low', 'medium', 'high'],
  'effort-4': ['low', 'medium', 'high', 'xhigh'],
  'effort-5': ['low', 'medium', 'high', 'xhigh', 'max'],
  deepseek: ['off', 'low', 'high', 'max'],
  'deepseek-pro': ['off', 'high', 'max'],
  qwen: ['off', 'on'],
  toggle: ['off', 'on'],
} as const satisfies Record<string, readonly Thinking[]>

export type Protocol = keyof typeof customLevels
type Catalog = readonly {
  id: string
  models: readonly { model: string; levels: readonly Thinking[] }[]
}[]

// A routing prefix is not a provider. Match the complete leaf, preserving the
// original model ID on the wire. Never send vendor-specific flags for unknown IDs.
export function matchReasoning(model: string, catalog?: Catalog): Protocol | undefined {
  const id = model.trim().toLowerCase().split('/').at(-1)
  if (!id) return
  const family = /^deepseek-(?:v4(?:\.\d+)?-)?(flash|pro)$/.exec(id)?.[1]
  if (family) return family === 'flash' ? 'deepseek' : 'deepseek-pro'
  const levels = (provider: string) =>
    catalog?.find((p) => p.id === provider)?.models.find((m) => m.model.toLowerCase() === id)?.levels
  const gpt = levels('openai')
  if (gpt)
    return (['effort-5', 'effort-4', 'effort'] as const).find((mode) =>
      customLevels[mode].every((level) => gpt.includes(level)),
    )
  if (levels('moonshotai-cn')?.join() === 'off,on') return 'toggle'
  if (levels('dashscope')?.includes('off')) return 'qwen'
}
