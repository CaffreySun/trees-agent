import { useCallback, useEffect } from 'react'
import type { Operation } from '../core/index.ts'
import type { CommandBody } from '../protocol/index.ts'
import { describe, expired, Fault, request, uncertain } from './client.ts'
import { compressionMode, compressionNote, compressionNotice } from './state/compression.ts'
import type { Compression } from './state/input.ts'
import { useSite, useTree } from './ui.tsx'

type Submission = Pick<Compression, 'branch' | 'operationId' | 'epoch' | 'span'> & { body: CommandBody }

// The composer, range dialog and explicit resubmission share the same receipt
// handling. Retrying a missing request must retain its ID, body and epoch.
export function useSubmitCompression() {
  const { command } = useTree()
  const { dispatch, notify } = useSite()
  return async function submit(entry: Submission, source: 'command' | 'dialog' | 'resubmit') {
    const { branch, operationId, epoch, body, span } = entry
    const target = { branch, operationId }
    if (source === 'resubmit') dispatch({ type: 'compressResend', ...target })
    else dispatch({ type: 'compressSubmit', ...target, body, span })
    try {
      const receipt = await command(body, operationId, epoch)
      if (receipt?.operationId !== operationId) throw new Fault('incomplete_reply')
      dispatch({ type: 'compressAck', ...target })
      notify(compressionNotice(entry, receipt))
    } catch (e) {
      if (uncertain(e)) dispatch({ type: 'compressCheck', ...target })
      else if (source === 'dialog') dispatch({ type: 'compressFail', ...target })
      else {
        const finding =
          e instanceof Fault && e.message === 'stale_range'
            ? 'stale'
            : e instanceof Fault && e.message === 'stale_epoch'
              ? 'foreign'
              : 'rejected'
        dispatch({ type: 'compressFinding', ...target, finding })
      }
      // The dialog stays open and displays its own error next to the selection.
      if (source === 'dialog') throw e
      notify(expired(e) ? '原请求的登录凭据已失效，请重新确认压缩范围。' : describe(e))
    }
  }
}

function useQueryCompression() {
  const {
    snapshot: { epoch, version },
    space,
    base,
    writable,
  } = useTree()
  const { dispatch, notify } = useSite()
  return useCallback(
    async (entry: Compression, automatic = false) => {
      if (!writable || entry.querying || entry.state !== 'unknown') return
      const { branch, operationId } = entry
      const target = { branch, operationId }
      const omit = compressionMode(entry) === 'omit'
      dispatch({ type: 'compressQueryStart', ...target })
      try {
        const found = await request<Omit<Operation, 'digest'>>(
          space.id,
          base + '/operations/' + operationId,
        )
        const phase = found?.phase
        if (
          found?.operationId !== operationId ||
          !['running', 'done', 'failed', 'cancelled'].includes(phase)
        )
          throw new Fault('incomplete_reply')
        if (phase !== 'running') {
          dispatch({ type: 'compressAck', ...target })
          notify(compressionNotice(entry, found))
          return
        }
        // The receipt version marks when the job first appeared. If that snapshot
        // has already passed, reconcile now. Don't poll the same snapshot in a loop.
        const checkAt = Math.max(found.version ?? version + 1, automatic ? version + 1 : 0)
        dispatch({ type: 'compressFinding', ...target, finding: 'running', checkAt })
        if (!automatic) notify(compressionNotice(entry, found))
      } catch (e) {
        if (e instanceof Fault && e.message === 'not_found') {
          const same = entry.epoch === epoch
          dispatch({ type: 'compressFinding', ...target, finding: same ? 'absent' : 'foreign' })
          notify(
            same
              ? '未查到这次' + (omit ? '主动省略' : '压缩') + '，原对话未变。'
              : '服务已重启，这次压缩未受理，请重新确认。',
          )
        } else {
          dispatch({ type: 'compressProblem', ...target, problem: describe(e) })
          notify(describe(e))
        }
      }
    },
    [base, space.id, epoch, version, writable, dispatch, notify],
  )
}

export function CompressionSync() {
  const { branch, snapshot, writable } = useTree()
  const { local, dispatch, notify } = useSite()
  const query = useQueryCompression()
  useEffect(() => {
    if (!writable) return
    for (const entry of Object.values(local.compressions)) {
      if (entry.branch !== branch.id || entry.finding !== 'running' || entry.querying) continue
      const job = branch.work?.find((j) => j.id === entry.operationId)
      if (job?.phase === 'failed') {
        dispatch({ type: 'compressAck', branch: branch.id, operationId: entry.operationId })
        notify(compressionNotice(entry, { ...job, version: snapshot.version }))
      } else if (!job && entry.checkAt !== undefined && snapshot.version >= entry.checkAt) {
        // Both completion and cancellation remove a job. Only the original
        // operation tells us which happened, including after a reconnection.
        void query(entry, true)
      }
    }
  }, [branch, snapshot.version, writable, local.compressions, query, dispatch, notify])
  return null
}

export function PendingCompression({ operationId }: { operationId: string }) {
  const { snapshot: s, writable, edit } = useTree()
  const { local, dispatch } = useSite()
  const query = useQueryCompression()
  const submit = useSubmitCompression()
  const entry = local.compressions[operationId]
  if (!entry) return null
  const finding =
    (entry.finding === 'absent' || entry.finding === 'rejected') && entry.epoch !== s.epoch
      ? 'foreign'
      : entry.finding
  const querying = !!entry.querying
  const drop = () => dispatch({ type: 'compressDrop', branch: entry.branch, operationId })
  function resubmit() {
    if (!writable || querying || finding !== 'absent' || !entry.body || entry.epoch !== s.epoch) return
    void submit({ ...entry, body: entry.body }, 'resubmit')
  }
  function reconfirm() {
    drop()
    edit('replace')
  }
  const busy = querying || !writable
  const showQuery = !finding || finding === 'running'
  const queryLabel = querying ? '正在查询' : finding || entry.problem ? '重新查询' : '查询压缩结果'
  const choose = !showQuery
  return (
    <div className={'queue-row compress-row' + (choose ? ' has-choices' : '')}>
      <span className="compress-note">{compressionNote(entry, finding)}</span>
      {showQuery && (
        <button type="button" disabled={busy} onClick={() => void query(entry)}>
          {queryLabel}
        </button>
      )}
      {choose && finding === 'absent' && (
        <button type="button" className="compress-choice" disabled={busy} onClick={resubmit}>
          按原范围重新提交
        </button>
      )}
      {choose && finding !== 'absent' && (
        <button type="button" className="compress-choice" disabled={busy} onClick={reconfirm}>
          重新确认
        </button>
      )}
      {choose && (
        <button type="button" className="compress-choice" onClick={drop}>
          暂不提交
        </button>
      )}
    </div>
  )
}
