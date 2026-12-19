import type { Operation } from '../../core/index.ts'
import type { Branch } from '../types.ts'
import type { Compression, CompressionSpan } from './input.ts'

type Status = Partial<Pick<Operation, 'phase' | 'error' | 'attempt' | 'version'>>
export type CompressionNotice = Pick<Compression, 'branch' | 'operationId'> &
  Status & {
    mode: CompressionSpan['mode']
  }

export function compressionNotice(
  entry: Pick<Compression, 'branch' | 'operationId' | 'span' | 'body'>,
  receipt: Status & { current?: Status },
): CompressionNotice {
  const { phase, error, attempt, version } = receipt.current ?? receipt
  return {
    branch: entry.branch,
    operationId: entry.operationId,
    mode: compressionMode(entry),
    phase,
    error,
    attempt,
    version,
  }
}

export function compressionMode(entry: Pick<Compression, 'body' | 'span'>): 'summary' | 'omit' {
  if (entry.span) return entry.span.mode
  return entry.body?.kind === 'replace' && entry.body.mode === 'omit' ? 'omit' : 'summary'
}

function modeLabel(mode: 'summary' | 'omit') {
  return mode === 'omit' ? '主动省略' : '摘要压缩'
}

function rangeLabel(span: CompressionSpan | undefined) {
  if (!span) return ''
  const segments =
    span.first === span.last ? '第 ' + span.first + ' 段' : '第 ' + span.first + '–' + span.last + ' 段'
  return segments + ' · ' + span.records + ' 条'
}

export function compressionNote(entry: Compression, finding = entry.finding) {
  const mode = compressionMode(entry)
  const range = rangeLabel(entry.span)
  const scope = range ? ' · ' + range : ''
  const full = modeLabel(mode) + scope
  if (entry.problem) return '暂时查不到压缩结果 · ' + entry.problem + ' · ' + full
  switch (finding) {
    case 'running':
      return full + (mode === 'omit' ? ' · 正在处理' : ' · 正在生成摘要')
    case 'absent':
      return '未查到这次' + (mode === 'omit' ? '主动省略' : '压缩') + '，原对话未变' + scope
    case 'foreign':
      return '服务已重启，这次压缩未受理，请重新确认 · ' + full
    case 'stale':
      return '原选区已被替换，请重新确认范围 · ' + full
    case 'rejected':
      return '原请求被拒绝，请重新确认范围 · ' + full
    default:
      return modeLabel(mode) + '待核对' + scope
  }
}

// While a notice is visible, a retry or cancellation in any window can
// supersede the receipt. A missing job alone doesn't prove success.
export function compressionText(
  notice: CompressionNotice,
  branch: Pick<Branch, 'id' | 'work'> | undefined,
  version: number,
  describe: (code: string) => string,
) {
  if (branch?.id !== notice.branch) return ''
  const { mode, phase, attempt = 1 } = notice
  const what = modeLabel(mode)
  // These outcomes are final even when the queue snapshot hasn't caught up.
  if (phase === 'done') return '已提交' + what + '，原文可从替换历史查看。'
  if (phase === 'cancelled') return '已取消压缩，原对话未变。'
  const failure = (error?: string) =>
    '压缩失败，原对话未变。' + (error ? '（' + describe(error) + '）' : '')
  const job = branch.work?.find((j) => j.id === notice.operationId)
  if (job?.phase === 'failed' && job.attempt >= attempt) return failure(job.error)
  if (phase === 'failed') {
    if (job ? job.attempt > attempt : notice.version !== undefined && version >= notice.version)
      return ''
    return failure(notice.error)
  }
  // The queue owns live progress. A running receipt only proves acceptance.
  return '已提交' + what + '。'
}
