import { translate } from '../i18n/index.ts'
import type { Locale } from '../i18n/types.ts'
import { allowance, exhausted, metered } from './allowance.ts'
import { branchSummary } from './branches.ts'
import { requestRecords, retained } from './capacity.ts'
import { applyControl, guard, present } from './control.ts'
import { watchEvents } from './events.ts'
import { enqueue, fork, history, messageSource } from './history.ts'
import { language } from './language.ts'
import { fingerprint, id, Ledger, receipt, requireThat } from './ledger.ts'
import { referenceProgress, savedResult } from './pages.ts'
import { impact, pause } from './pause.ts'
import {
  localVersion,
  pluginState,
  pluginVersions,
  savePluginState,
  validatePluginVersions,
} from './plugin-state.ts'
import { read, search } from './query.ts'
import { checkTarget, project } from './queue.ts'
import { recover, schedule } from './runner.ts'
import type {
  Control,
  Fork,
  Message,
  MessagePoint,
  Options,
  PluginFork,
  PluginWrite,
  ReadTarget,
  Search,
  Selection,
} from './types.ts'

export { TreesError } from './ledger.ts'
export { treeTools } from './schema.ts'
export type * from './types.ts'
export async function createTreesCore(options: Options) {
  requireThat(options.model, 'model_required')
  requireThat(
    options.storage
      ? options.initialState !== undefined && options.sessionId
      : options.initialState === undefined,
    'invalid_storage',
  )
  const sessionId = options.sessionId ?? id()
  const db = new Ledger(sessionId, options.storage)
  const rootBranchId = options.initialState ? db.restore(options.initialState) : id()
  const initial = () => db.state.get('session', 'main').initialBranchId
  if (options.initialState) validatePluginVersions(db.state)
  if (options.onEvent) watchEvents(db, options.onEvent)
  if (!options.initialState)
    await db.write((d) => {
      d.put('session', 'main', {
        initialBranchId: rootBranchId,
        allowance: allowance(options.maxCalls),
      })
      const source = id()
      d.put('sources', source, { tip: null, branch: rootBranchId, omitted: [] })
      d.put('branches', rootBranchId, {
        id: rootBranchId,
        name: translate(language(options), 'server.branch.initial'),
        model: options.model,
        modelTarget: options.modelTarget?.(options.model),
        thinking: options.thinking,
        tip: null,
        source,
        queue: [],
      })
    })
  else
    await db.write((d) => {
      recover(d, !!options.execute)
      if (options.maxCalls !== undefined && !d.get('session', 'main').allowance)
        d.edit('session', 'main').allowance = allowance(options.maxCalls)
    })
  const runner = schedule(db, metered(db, options))
  return {
    get initialBranchId() {
      return initial()
    },
    sessionId,
    subscribe: db.subscribe.bind(db),
    async pluginState(branch: string, pluginId: string) {
      return pluginState(db.state, branch, pluginId)
    },
    async pluginVersions(branch: string, pluginId: string) {
      return pluginVersions(db.state, branch, pluginId)
    },
    async savePluginState(write: PluginWrite, check?: () => void) {
      const request = structuredClone(write)
      return db.write((d) => savePluginState(d, request, check))
    },
    async forkPluginVersion(request: PluginFork, locale?: Locale, check?: () => void) {
      const { operationId, ...body } = structuredClone(request)
      return db.command(operationId, { kind: 'forkPluginVersion', ...body }, (d) => {
        check?.()
        const point = localVersion(d, body)
        const from = point.record
          ? { source: point.source, record: point.record }
          : { start: point.branch }
        return fork(d, { from, name: body.name }, options, undefined, locale, point)
      })
    },
    async messageSource(point: MessagePoint) {
      return messageSource(db.state, point)
    },
    branchSummaries() {
      const view = db.state
      return view.all('branches').map((b) =>
        branchSummary(
          b,
          (id) => view.get('executions', id).owner,
          (id) => view.get('operations', id).phase,
        ),
      )
    },
    async grant(guard: string, operationId?: string) {
      return db.command(operationId, { kind: 'grant', guard }, (d) => {
        const entry = d.edit('session', 'main')
        requireThat(exhausted(d) && entry.allowance && entry.allowance.guard === guard, 'stale_action')
        entry.allowance = allowance(entry.allowance.limit)
        return {}
      })
    },
    async impact() {
      return impact(db.state)
    },
    async contextUsage(branch: string) {
      const b = db.state.get('branches', branch)
      checkTarget(options, b)
      // Project only what is already on this path. Preparing a turn would also
      // consume the queue and could omit results or start automatic compression.
      const { input, window, reserve } = project(options, b, requestRecords(db.state, b.source))
      return { input, window, reserve }
    },
    async pauseAll(expected?: string, operationId?: string, all = true) {
      return db.command(operationId, { kind: 'pauseAll', expected, all }, (d) => pause(d, expected, all))
    },
    async replay(operationId: string, body: unknown) {
      const op = db.state.find('operations', operationId)
      if (!op) return
      requireThat(op.digest === fingerprint(body), 'id_conflict')
      return structuredClone(receipt(op))
    },
    async operation(operationId: string) {
      const op = db.state.find('operations', operationId)
      if (!op) return
      const { digest: _, ...result } = op
      return structuredClone(result)
    },
    async send(request: Message, modelGuard?: string) {
      const { operationId, ...body } = structuredClone(request)
      return db.command(operationId, { kind: 'send', ...body }, (d) => {
        if (modelGuard !== undefined)
          requireThat(guard(d, body.to, 'model', options) === modelGuard, 'model_changed')
        return enqueue(d, body, options)
      })
    },
    async snapshot() {
      const active = new Set(db.state.all('branches').map((b) => b.id))
      return structuredClone({
        sessionId,
        initialBranchId: initial(),
        version: db.state.version,
        storagePending: runner.saveProblem,
        allowance: db.state.get('session', 'main').allowance,
        relations: db.state.all('deliveries').flatMap((m) =>
          m.from && active.has(m.from) && active.has(m.to)
            ? [
                {
                  from: m.from,
                  to: m.to,
                  actor: m.actor,
                  messageId: m.messageId,
                  sentAt: m.sentAt,
                  receivedAt: m.receivedAt,
                  state: m.state,
                  receivedAs: m.receivedAs,
                  summary: !!m.reference,
                },
              ]
            : [],
        ),
        deletedBranches: db.state.deletedBranches().map((b) => ({ id: b.id, name: b.name })),
        branches: db.state.all('branches').map((b) => present(db.state, b, options)),
      })
    },
    async turn(record: string) {
      const key = db.state.get('records', record).executionId
      requireThat(key, 'not_a_response')
      const e = db.state.get('executions', key)
      // The inspector needs the same omission markers, without the skill files
      // added to the model request.
      return structuredClone({ ...e, lines: retained(history(db.state, { source: e.input })) })
    },
    async referenceProgress(messageId: string) {
      return referenceProgress(db.state, messageId)
    },
    async delivery(messageId: string) {
      const { skillBodies: _, ...delivery } = db.state.get('deliveries', messageId)
      return structuredClone(delivery)
    },
    async guard(branch: string, kind: Control['kind'], target?: string) {
      return guard(db.state, branch, kind, options, target)
    },
    async control(request: Control, locale?: Locale): Promise<import('./types.ts').Receipt> {
      const { operationId, ...body } = structuredClone(request)
      if (body.kind === 'deleteBranch') {
        const repeated = Boolean(operationId && db.state.find('operations', operationId))
        if (!repeated)
          requireThat(
            guard(db.state, body.branch, 'deleteBranch', options) === body.guard,
            'stale_action',
          )
        const receipt = await db.command(operationId, body, (d, op) =>
          applyControl(d, body, op, options, locale),
        )
        // Wait for the stop-and-delete commit before aborting external work so
        // a rejected save leaves the branch and its execution untouched.
        if (!repeated) runner.interrupt(body.branch)
        return receipt
      }
      const stopping =
        body.kind === 'stop' && (!operationId || !db.state.find('operations', operationId))
      if (stopping)
        requireThat(guard(db.state, body.branch, 'stop', options) === body.guard, 'stale_action')
      const receipt = db.command(operationId, body, (d, op) =>
        applyControl(d, body, op, options, locale),
      )
      if (stopping) runner.interrupt(body.branch)
      return receipt
    },
    async fork(request: Fork, locale?: Locale) {
      const { operationId, ...body } = structuredClone(request)
      return db.command(operationId, { kind: 'fork', ...body }, (d) =>
        fork(d, body, options, undefined, locale),
      )
    },
    async savedResult(record: string, result: string, offset = 0, length = 8192) {
      return savedResult(db.state, record, result, offset, length)
    },
    async search(request: Search, self = initial()) {
      return structuredClone(search(db.state, request, { self }))
    },
    async read(target: ReadTarget, self = initial()) {
      return structuredClone(read(db.state, target, { self }))
    },
    async replacements(branch: string) {
      db.state.get('branches', branch)
      return structuredClone(db.state.all('replacements').filter((x) => x.branch === branch))
    },
    async history(selection: Selection) {
      return structuredClone(history(db.state, selection))
    },
    reconcile: runner.reconcile,
    idle: runner.idle,
    busy: runner.busy,
    close: runner.close,
  }
}
export type Tree = Awaited<ReturnType<typeof createTreesCore>>
