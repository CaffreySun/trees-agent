import { Brain, ChevronDown } from 'lucide-react'
import { useId } from 'react'
import type { Thinking } from '../core/index.ts'
import { levelText } from './thinking.ts'
import type { Connection } from './types.ts'

export function Effort({
  model,
  value,
  change,
  disabled,
  compact = false,
}: {
  model?: Connection
  value?: Thinking
  change: (value: Thinking) => void
  disabled?: boolean
  compact?: boolean
}) {
  const id = useId()
  const level = value ?? model?.recommended
  if (!model || !level || !model.levels.length) return null
  const current = levelText[level]
  const fixed = model.levels.length === 1
  const title =
    '思考等级 · ' + current + (fixed ? '（固定）' : '。更高等级可能耗时更长、消耗更多 token。')
  const picker = (
    <select
      id={id}
      aria-label="思考等级"
      title={title}
      disabled={disabled || fixed}
      value={level}
      onChange={(e) => change(e.target.value as Thinking)}
    >
      {model.levels.map((l) => (
        <option value={l} key={l}>
          {levelText[l]}
          {fixed ? ' · 固定' : l === model.recommended ? ' · 推荐' : ''}
        </option>
      ))}
    </select>
  )
  return compact ? (
    <div className="effort" title={title} data-fixed={fixed}>
      <Brain />
      <span className="effort-name">思考</span>
      {current}
      {!fixed && <ChevronDown />}
      {picker}
    </div>
  ) : (
    <label htmlFor={id} className="field grow">
      思考等级{picker}
    </label>
  )
}
