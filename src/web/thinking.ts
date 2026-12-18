import type { Thinking } from '../core/index.ts'
export const levelText: Record<Thinking, string> = {
  off: '关闭',
  on: '开启',
  minimal: '极低',
  low: '轻度',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: 'Max',
}
export function levelList(levels: readonly Thinking[]) {
  return levels.length ? levels.map((x) => levelText[x]).join(' / ') : '不支持调节'
}
export const windowText = (n?: number) =>
  n
    ? n >= 1000000
      ? Math.round(n / 100000) / 10 + 'M'
      : n >= 1000
        ? Math.floor(n / 1000) + 'K'
        : String(n)
    : '未知'
