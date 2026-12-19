import { describe } from '../client.ts'
import type { Compression, CompressionSpan } from './input.ts'

export type CompressionPhase = 'done' | 'running' | 'failed' | 'cancelled'

type PhaseView = {
  phase?: string
  error?: string
  current?: { phase?: string; error?: string }
}

export function receiptPhase(value: PhaseView | undefined): CompressionPhase | undefined {
  const phase = value?.current?.phase ?? value?.phase
  return phase === 'done' || phase === 'running' || phase === 'failed' || phase === 'cancelled'
    ? phase
    : undefined
}

export function compressionMode(entry: Pick<Compression, 'body' | 'span'>): 'summary' | 'omit' {
  if (entry.span) return entry.span.mode
  return entry.body?.kind === 'replace' && entry.body.mode === 'omit' ? 'omit' : 'summary'
}

export function modeLabel(mode: 'summary' | 'omit') {
  return mode === 'omit' ? '主动省略' : '摘要压缩'
}

export function rangeLabel(span: CompressionSpan | undefined) {
  if (!span) return ''
  const segments =
    span.first === span.last ? '第 ' + span.first + ' 段' : '第 ' + span.first + '–' + span.last + ' 段'
  return segments + ' · ' + span.records + ' 条'
}

export function spanLabel(span: CompressionSpan | undefined, mode?: 'summary' | 'omit') {
  const resolved = span?.mode ?? mode ?? 'summary'
  const range = rangeLabel(span)
  return modeLabel(resolved) + (range ? ' · ' + range : '')
}

export function phaseNotice(omit: boolean, phase: CompressionPhase | undefined, error?: string) {
  const what = omit ? '主动省略' : '摘要压缩'
  if (phase === 'done') return '已提交' + what + '，原文可从替换历史查看。'
  if (phase === 'failed') return '压缩失败，原对话未变。' + (error ? '（' + describe(error) + '）' : '')
  if (phase === 'cancelled') return '已取消压缩，原对话未变。'
  return '已提交' + what + (omit ? '，正在处理。' : '，正在生成摘要。')
}

export function compressionError(value: PhaseView | undefined) {
  return value?.current?.error ?? value?.error
}
