import type { Locale } from '../i18n/types.ts'
import { branchBusy, branchState } from './branches.ts'
import { at, enqueue, fork, history } from './history.ts'
import { cancelJobs, cancelSendsTo, jobImpact, reviseJob, submitJob } from './jobs.ts'
import { type Draft, fingerprint, requireThat, TreesError, type View } from './ledger.ts'
import { overflow, resolveQueue } from './queue.ts'
import { finish } from './runner.ts'
import type { Action, Branch, Control, Options } from './types.ts'

function preview(s: View, b: Branch, options: Options) {
  try {
    return overflow(s, b, options)
  } catch {
    return undefined
  }
}
export function actions(s: View, b: Branch, options: Options): Action[] {
  const result: Action[] = []
  const offer = (kind: Action['kind'], basis: unknown, target?: string) => {
    result.push({
      kind,
      guard: fingerprint([b.id, kind, target ?? null, basis]),
      ...(target ? { target } : {}),
    })
  }
  const work = [b.active, b.interrupted, b.next, b.epoch, b.stopped]
  if (!b.stopped) offer('stop', [work, b.automatic, jobImpact(s, b)])
  if (b.stopped || b.paused) {
    if (b.interrupted || b.next) offer('continue', work)
    const limit = b.stopped && !b.active ? preview(s, b, options) : undefined
    if (limit?.prefix.length) offer('processPrefix', [work, limit])
    if (limit?.referenceId) offer('acceptReference', [work, limit], limit.referenceId)
    if (b.queue.length && !limit) offer('drain', [work, b.queue])
    else if (!b.queue.length && !b.interrupted && !b.next) offer('resume', work)
  }
  offer('rename', b.name)
  offer('model', [b.model, b.thinking, b.modelTarget, options.modelTarget?.(b.model)])
  offer('replace', b.id)
  offer('sendDirect', b.id)
  offer('sendSummary', b.id)
  for (const id of b.jobs ?? []) {
    const op = s.get('operations', id)
    offer('cancelJob', [op.attempt, op.phase], id)
    if (op.phase === 'failed') offer('retryJob', op.attempt, id)
  }
  offer('forkSegment', [b.id, b.model, b.thinking, b.modelTarget])
  offer('deleteBranch', [
    b.name,
    b.source,
    b.revision,
    b.epoch,
    b.stopped,
    b.paused,
    b.active,
    b.queue,
    b.automatic,
    b.next,
    b.interrupted,
    b.continuing,
    b.take,
    b.tip,
    branchBusy(b),
    jobImpact(s, b),
    s.get('session', 'main').initialBranchId,
    s.all('branches').map((x) => x.id),
  ])
  for (const key of b.queue)
    if (s.get('deliveries', key).actor === 'user') offer('cancelDelivery', key, key)
  return result
}
export function guard(
  s: View,
  branch: string,
  kind: Control['kind'],
  options: Options,
  target?: string,
) {
  const action = actions(s, s.get('branches', branch), options).find(
    (a) => a.kind === kind && a.target === target,
  )
  requireThat(action, 'stale_action')
  return action.guard
}
export function present(s: View, b: Branch, options: Options) {
  const initiator = b.active ? s.get('executions', b.active).owner : undefined
  const state = branchState(b, initiator)
  return {
    ...b,
    modelTarget: b.modelTarget,
    thinking: b.thinking,
    work: b.jobs?.map((id) => {
      const op = s.get('operations', id)
      return { ...s.get('jobs', id), phase: op.phase, attempt: op.attempt, error: op.error }
    }),
    tip: at(s, b),
    state,
    executionId: b.active,
    retry: b.active ? s.get('executions', b.active).retry : undefined,
    executionThinking: b.active ? s.get('executions', b.active).thinking : undefined,
    executionModel: b.active ? s.get('executions', b.active).model : undefined,
    initiator,
    busy: branchBusy(b),
    overflow: b.stopped ? preview(s, b, options) : undefined,
    actions: actions(s, b, options),
  }
}
function halt(d: Draft, b: Branch, branch: string) {
  const target = d.edit('branches', branch)
  if (b.active && d.get('executions', b.active).owner === branch) finish(d, b.active, 'user_stop')
  cancelJobs(d, target)
  target.stopped = 'user_stop'
  target.epoch = (b.epoch ?? 0) + 1
  delete target.automatic
  delete target.take
  delete target.continuing
}
export function applyControl(d: Draft, cmd: Control, op: string, options: Options, locale?: Locale) {
  const branch = cmd.branch,
    b = d.get('branches', branch)
  const target = 'messageId' in cmd ? cmd.messageId : 'jobId' in cmd ? cmd.jobId : undefined
  requireThat(guard(d, branch, cmd.kind, options, target) === cmd.guard, 'stale_action')
  switch (cmd.kind) {
    case 'processPrefix':
    case 'acceptReference':
      return resolveQueue(d, b, cmd, options)
    case 'stop': {
      halt(d, b, branch)
      return {}
    }
    case 'deleteBranch': {
      requireThat(cmd.confirmed === true, 'confirmation_required')
      const others = d.all('branches').filter((x) => x.id !== branch)
      requireThat(others.length > 0, 'last_branch')
      const wasBusy = branchBusy(b)
      requireThat(!wasBusy || cmd.stop === true, 'stop_required')
      if (wasBusy) halt(d, b, branch)
      cancelSendsTo(d, branch)
      for (const key of b.queue) {
        const m = d.edit('deliveries', key)
        requireThat(m.to === branch && m.state === 'queued', 'corrupt_queue')
        m.state = 'cancelled'
      }
      const target = d.edit('branches', branch)
      cancelJobs(d, target)
      delete target.active
      delete target.paused
      delete target.interrupted
      delete target.continuing
      delete target.next
      delete target.epoch
      delete target.jobs
      delete target.acknowledged
      delete target.automatic
      delete target.revision
      delete target.take
      delete target.stopped
      target.queue = []
      target.deleted = true
      if (d.get('session', 'main').initialBranchId === branch)
        d.edit('session', 'main').initialBranchId = others[0].id
      return {}
    }
    case 'resume':
    case 'continue':
    case 'drain': {
      const target = d.edit('branches', branch)
      delete target.paused
      delete target.stopped
      target.epoch = (b.epoch ?? 0) + 1
      if (cmd.kind === 'continue') target.continuing = true
      return {}
    }
    case 'replace':
    case 'sendSummary':
      return submitJob(d, cmd, op, options, locale)
    case 'retryJob':
    case 'cancelJob':
      reviseJob(d, cmd.jobId, cmd.kind === 'retryJob')
      return {}
    case 'rename':
      requireThat(cmd.name.trim(), 'empty_name')
      d.edit('branches', branch).name = cmd.name.trim()
      return {}
    case 'model':
      requireThat(cmd.model.trim(), 'model_required')
      delete d.edit('branches', branch).automatic
      d.edit('branches', branch).model = cmd.model
      d.edit('branches', branch).modelTarget = options.modelTarget?.(cmd.model)
      d.edit('branches', branch).thinking = cmd.thinking
      d.edit('branches', branch).revision = (b.revision ?? 0) + 1
      return {}
    case 'sendDirect':
      requireThat(cmd.to !== branch, 'same_branch')
      return enqueue(d, { to: cmd.to, text: cmd.text, attachments: cmd.attachments }, options, {
        actor: 'user',
        from: branch,
        sentAt: at(d, b),
      })
    case 'cancelDelivery': {
      const msg = d.edit('deliveries', cmd.messageId)
      requireThat(msg.actor === 'user' && msg.to === branch && msg.state === 'queued', 'stale_delivery')
      msg.state = 'cancelled'
      d.edit('branches', branch).revision = (b.revision ?? 0) + 1
      const branchState = d.edit('branches', branch)
      branchState.queue = b.queue.filter((k) => k !== cmd.messageId)
      if (!branchState.queue.length && !b.next && !b.continuing) delete branchState.automatic
      return {}
    }
    case 'forkSegment': {
      const input = { name: cmd.name, model: cmd.model, task: cmd.task }
      if (cmd.at === 'root')
        return fork(d, { ...input, from: { start: branch } }, options, undefined, locale)
      const { view, segment } = cmd.at
      const position = d.get('sources', view)
      requireThat(position.branch === branch && !position.bounds, 'invalid_source')
      const end = history(d, { source: view }).findLast((r) => r.segment === segment)
      requireThat(end, 'stale_segment')
      return fork(d, { ...input, from: { source: view, record: end.id } }, options, undefined, locale)
    }
    default:
      throw new TreesError('invalid_command')
  }
}
