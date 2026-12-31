import type { Capacity } from '../core/index.ts'
import { useLocale, useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { providerLabel } from './locale.ts'
import type { Connection } from './types.ts'
import { Menu, useSettingsLauncher, useTree } from './ui.tsx'

function percentage(ratio?: number) {
  if (ratio === undefined) return '—'
  if (ratio > 100) return '>100%'
  if (ratio > 0 && ratio < 0.1) return '<0.1%'
  if (ratio > 0 && ratio < 1) return ratio.toFixed(1) + '%'
  return Math.round(ratio) + '%'
}

export function ContextUsage({ model }: { model: Connection }) {
  const { branch, space, snapshot, read } = useTree()
  const { available, show } = useSettingsLauncher()
  const tr = useT()
  const locale = useLocale()
  const editable = available && model.editable
  // A response can grow in place. Read again when the execution finishes,
  // without rebuilding the entire model input for every streamed token.
  const { value, error } = useLoad<Capacity>(
    JSON.stringify([snapshot.epoch, branch.id, model.id, branch.thinking, space.version]),
    (signal) => read({ kind: 'contextUsage', branch: branch.id }, signal),
    branch.source + (branch.active ?? ''),
  )
  const input = !error ? value?.input : undefined
  // The configured connection keeps contextWindow empty when it borrows a
  // reference, so the source stays visible even after reports include a window.
  const reference = model.contextWindow === undefined ? model.windowReference : undefined
  const size = value?.window ?? reference?.window
  const ratio = size && input !== undefined ? (100 * input) / size : undefined
  const percent = percentage(ratio)
  const label =
    !error && !value
      ? tr('shell.usage.estimating')
      : ratio === undefined
        ? tr('shell.usage.unknown')
        : tr('shell.usage.used', { percent })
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
              <strong>{tr('shell.usage.approx', { value: input.toLocaleString(locale) })}</strong>
              {size ? ' / ' + size.toLocaleString(locale) : ''} {tr('shell.usage.unit')}
            </span>
            {(reference || !size || editable) && (
              <div className="row usage-meta">
                {reference ? (
                  <span>
                    {tr('shell.usage.reference', { provider: providerLabel(reference.provider) })}
                  </span>
                ) : (
                  !size && <span>{tr('shell.usage.noWindow')}</span>
                )}
                {editable && (
                  <button
                    type="button"
                    className="usage-edit"
                    aria-label={tr('shell.usage.setWindowLabel')}
                    onClick={() => show({ model: model.id, focusCapacity: true })}
                  >
                    {tr('shell.usage.setWindow')}
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <span>{error ? tr('shell.usage.error') : tr('shell.usage.loading')}</span>
        )}
      </Menu>
    </div>
  )
}
