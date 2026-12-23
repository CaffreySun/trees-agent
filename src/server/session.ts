import type { Change, Receipt } from '../core/index.ts'
import { fingerprint, requireThat } from '../core/ledger.ts'
import type { Locale } from '../i18n/types.ts'
import type { Accepted, Command, CommandBody, Frame } from '../protocol/index.ts'
import type { Session } from '../sdk/index.ts'
import { command as commandSchema, parse } from './validate.ts'

export function channel(session: Session, capacity = 256) {
  const route = { sessionId: session.id, epoch: session.epoch }
  const log: Change[] = []
  const subscribers = new Set<(change?: Change) => void>()
  const pending = new Map<string, { digest: string; task: Promise<Accepted> }>()
  const off = session.subscribe((change) => {
    log.push(change)
    while (log.length > capacity) log.shift()
    for (const send of subscribers) send(change)
  })
  async function subscribe(epoch: string, version: number, write: (frame: Frame) => void) {
    const snapshot = await session.snapshot()
    const current = Math.max(log.at(-1)?.version ?? 0, snapshot.version)
    const reset = (reason: 'epoch' | 'expired' | 'gap') => write({ ...route, type: 'reset', reason })
    if (epoch !== session.epoch) reset('epoch')
    else if (!Number.isSafeInteger(version) || version < 0 || version > current) reset('gap')
    else if (version < current && (log[0]?.version ?? Infinity) > version + 1) reset('expired')
    else {
      let seen = version
      const forward = (change?: Change) => {
        if (!change) return reset('epoch')
        if (change.version <= seen) return
        if (change.version !== seen + 1) {
          reset('gap')
          subscribers.delete(forward)
          return
        }
        seen = change.version
        write({ ...route, type: 'change', change })
      }
      for (const change of log) forward(change)
      if (seen !== current) reset('gap')
      else {
        subscribers.add(forward)
        write({ ...route, type: 'ready', version: seen })
        return () => {
          subscribers.delete(forward)
        }
      }
    }
    return () => {}
  }
  function run(
    body: CommandBody,
    operationId: string,
    modelGuard?: string,
    locale?: Locale,
  ): Promise<Receipt> {
    if (body.kind === 'send') {
      const { kind: _, ...msg } = body
      return session.send({ ...msg, operationId }, modelGuard)
    }
    if (body.kind === 'grant') return session.grant(body.guard, operationId)
    if (body.kind === 'pauseAll') return session.pauseAll(body.expected, operationId)
    return session.control({ ...body, operationId }, locale)
  }
  async function execute(
    { body, epoch, operationId, modelGuard }: Command,
    locale?: Locale,
  ): Promise<Accepted> {
    const digestBody = body.kind === 'pauseAll' ? { ...body, all: true } : body
    const previous = await session.replay(operationId, digestBody)
    requireThat(previous || epoch === session.epoch, 'stale_epoch')
    const accepted = previous ?? (await run(body, operationId, modelGuard, locale))
    return { ...route, ...accepted, current: await session.operation(operationId) }
  }
  async function command(value: unknown, locale?: Locale) {
    const request: Command = parse(commandSchema, value)
    requireThat(request.sessionId === session.id, 'wrong_session')
    const key = request.operationId,
      digest = fingerprint(request.body)
    const active = pending.get(key)
    if (active) {
      requireThat(active.digest === digest, 'id_conflict')
      return active.task
    }
    const task = execute(request, locale)
    pending.set(key, { digest, task })
    try {
      return await task
    } finally {
      pending.delete(key)
    }
  }
  return {
    command,
    subscribe,
    session,
    async close() {
      off()
      for (const send of subscribers) send()
      subscribers.clear()
      await session.release()
    },
  }
}
export type Channel = ReturnType<typeof channel>
