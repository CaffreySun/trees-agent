import type { Capacity } from '../core/index.ts'
import { useLoad } from './live.ts'
import { EditModel } from './Models.tsx'
import type { Connection } from './types.ts'
import { Menu, useDialogs, useTree } from './ui.tsx'

function percentage(ratio?: number) {
  if (ratio === undefined) return '—'
  if (ratio > 100) return '>100%'
  if (ratio > 0 && ratio < 0.1) return '<0.1%'
  if (ratio > 0 && ratio < 1) return ratio.toFixed(1) + '%'
  return Math.round(ratio) + '%'
}

export function ContextUsage({ model }: { model: Connection }) {
  const { branch, space, snapshot, read } = useTree()
  const { open } = useDialogs()
  // A response can grow in place. Read again when the execution finishes,
  // without rebuilding the entire model input for every streamed token.
  const { value, error } = useLoad<Capacity>(
    JSON.stringify([snapshot.epoch, branch.id, model.id, branch.thinking, space.version]),
    (signal) => read({ kind: 'contextUsage', branch: branch.id }, signal),
    branch.source + (branch.active ?? ''),
  )
  const input = !error ? value?.input : undefined
  const reference = !value?.window ? model.windowReference : undefined
  const size = value?.window ?? reference?.window
  const ratio = size && input !== undefined ? (100 * input) / size : undefined
  const percent = percentage(ratio)
  const label =
    !error && !value
      ? '正在估算上下文'
      : ratio === undefined
        ? '上下文用量未知'
        : '上下文已用约 ' + percent
  return (
    <div className="context-usage">
      <Menu
        label={label}
        hint={<span role="tooltip">{label}</span>}
        icon={
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="none">
            <circle
              cx="10"
              cy="10"
              r="8"
              stroke="var(--line-strong)"
              strokeDasharray={ratio === undefined ? '3 2' : undefined}
            />
            <circle
              cx="10"
              cy="10"
              r="8"
              stroke="var(--accent)"
              pathLength="100"
              strokeDasharray={Math.min(100, ratio ?? 0) + ' 100'}
              transform="rotate(-90 10 10)"
            />
          </svg>
        }
      >
        {input !== undefined ? (
          <>
            <span className="usage-count">
              <strong>约 {input.toLocaleString('zh-CN')}</strong>
              {size ? ' / ' + size.toLocaleString('zh-CN') : ''} tokens
            </span>
            {(reference || !size || model.editable) && (
              <div className="row usage-meta">
                {reference ? <span>参考 {reference.provider}</span> : !size && <span>窗口大小未知</span>}
                {model.editable && (
                  <button
                    type="button"
                    className="usage-edit"
                    aria-label="设置上下文窗口"
                    onClick={() =>
                      open(<EditModel target={model} version={space.version} focusCapacity />)
                    }
                  >
                    设置窗口
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <span>{error ? '暂时无法估算' : '正在估算…'}</span>
        )}
      </Menu>
    </div>
  )
}
