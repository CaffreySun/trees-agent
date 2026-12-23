import type { Operation } from '../../core/index.ts'
import { t } from '../locale.ts'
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
  return t(mode === 'omit' ? 'composer.compression.omit' : 'composer.compression.summary')
}

// The trailing ` · <segments> · <records>` part attached to every note.
function rangeLabel(span: CompressionSpan | undefined) {
  if (!span) return ''
  const segments =
    span.first === span.last
      ? t('composer.compressionNote.segments.one', { first: span.first })
      : t('composer.compressionNote.segments.range', { first: span.first, last: span.last })
  return t('composer.compressionNote.scope', { segments, count: span.records })
}

export function compressionNote(entry: Compression, finding = entry.finding) {
  const mode = compressionMode(entry)
  const scope = rangeLabel(entry.span)
  const full = modeLabel(mode) + scope
  if (entry.problem) return t('composer.compressionNote.problem', { problem: entry.problem, full })
  switch (finding) {
    case 'running':
      return t(
        mode === 'omit'
          ? 'composer.compressionNote.runningOmit'
          : 'composer.compressionNote.runningSummary',
        { full },
      )
    case 'absent':
      return t(
        mode === 'omit'
          ? 'composer.compressionNote.absentOmit'
          : 'composer.compressionNote.absentSummary',
        { scope },
      )
    case 'foreign':
      return t('composer.compressionNote.foreign', { full })
    case 'stale':
      return t('composer.compressionNote.stale', { full })
    case 'rejected':
      return t('composer.compressionNote.rejected', { full })
    default:
      return t('composer.compressionNote.default', { mode: modeLabel(mode), scope })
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
  if (phase === 'done') return t('composer.compressionText.done', { what })
  if (phase === 'cancelled') return t('composer.compressionText.cancelled')
  const failure = (error?: string) =>
    error
      ? t('composer.compressionText.failedWith', { error: describe(error) })
      : t('composer.compressionText.failed')
  const job = branch.work?.find((j) => j.id === notice.operationId)
  if (job?.phase === 'failed' && job.attempt >= attempt) return failure(job.error)
  if (phase === 'failed') {
    if (job ? job.attempt > attempt : notice.version !== undefined && version >= notice.version)
      return ''
    return failure(notice.error)
  }
  // The queue owns live progress. A running receipt only proves acceptance.
  return t('composer.compressionText.submitted', { what })
}
