import { requireThat, TreesError } from './ledger.ts'
import { modelItem } from './plugin-state.ts'
import { measure, tooLarge } from './queue.ts'
import type { Interval, Line, Material, Options } from './types.ts'
export function selected(lines: Line[], range: Interval) {
  const i = lines.findIndex((r) => r.node === range.first),
    j = lines.findIndex((r) => r.node === range.last)
  requireThat(i !== -1 && j >= i, 'stale_range')
  return lines.slice(i, j + 1)
}
export async function generate(options: Options, material: Material, signal: AbortSignal) {
  signal.throwIfAborted()
  material = { ...material, records: material.records.map(modelItem) }
  const estimate = measure(options, material)
  if (tooLarge(estimate)) {
    const { selection, purpose } = material
    const detail =
      purpose === 'question'
        ? JSON.stringify({
            first: selection[0],
            last: selection.at(-1),
            count: selection.length,
            input: estimate.input,
            limit: estimate.limit,
          })
        : undefined
    throw new TreesError('material_too_large', detail)
  }
  requireThat(options.generate, 'generator_unavailable')
  const value = await options.generate(structuredClone(material), signal)
  signal.throwIfAborted()
  requireThat(typeof value === 'string' && value.trim(), 'empty_summary')
  return value
}
