import type { Thinking } from '../core/index.ts'
export const levelText: Record<Thinking, string> = {
  off: '关闭',
  on: '开启',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高',
}
export function levelList(levels: Thinking[]) {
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
