import type { Thinking } from '../core/index.ts'
import type { MessageKey } from '../i18n/index.ts'
import { t } from './locale.ts'

const levelKeys: Record<Thinking, MessageKey> = {
  off: 'models.thinking.off',
  on: 'models.thinking.on',
  minimal: 'models.thinking.minimal',
  low: 'models.thinking.low',
  medium: 'models.thinking.medium',
  high: 'models.thinking.high',
  xhigh: 'models.thinking.xhigh',
  max: 'models.thinking.max',
}
// Read the active language on each access so callers keep indexing by level
// while the label follows the current locale.
export const levelText: Record<Thinking, string> = Object.defineProperties(
  {} as Record<Thinking, string>,
  Object.fromEntries(
    (Object.keys(levelKeys) as Thinking[]).map((level) => [
      level,
      { enumerable: true, get: () => t(levelKeys[level]) },
    ]),
  ),
)
export function levelList(levels: readonly Thinking[]) {
  return levels.length ? levels.map((x) => levelText[x]).join(' / ') : t('models.thinking.notAdjustable')
}
export const windowText = (n?: number) =>
  n
    ? n >= 1000000
      ? Math.round(n / 100000) / 10 + 'M'
      : n >= 1000
        ? Math.floor(n / 1000) + 'K'
        : String(n)
    : t('common.unknown')
