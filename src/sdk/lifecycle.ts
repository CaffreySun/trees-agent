import { existsSync, lstatSync, readdirSync, rmdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Tree } from '../core/index.ts'
import { fingerprint, requireThat } from '../core/ledger.ts'
import { type Checked, describe, type openCatalog } from './catalog.ts'

type Action = 'archive' | 'delete'
export interface Confirmed extends Checked {
  guard: string
}
interface Manager {
  catalog: ReturnType<typeof openCatalog>
  acquire: (id: string) => Promise<{ tree: Tree }>
  dispose: (id: string) => Promise<void>
  pathFor: (id: string) => string
  notify: () => void
}
function clear(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) return
  const names = readdirSync(path)
  for (const name of names) {
    requireThat(
      /^(?:owner|state)\.db(?:-wal|-shm|-journal)?$/.test(name) && statSync(join(path, name)).isFile(),
      'unexpected_session_file',
    )
  }
  for (const name of names) unlinkSync(join(path, name))
  if (entry.isSymbolicLink()) unlinkSync(path)
  else rmdirSync(path)
}
export function lifecycle({ catalog, acquire, dispose, pathFor, notify }: Manager) {
  async function preview(id: string, action: Action) {
    const { tree } = await acquire(id)
    const item = catalog.get(id)
    requireThat(item.phase === 'live' || (item.phase === 'archived' && action === 'delete'), 'not_ready')
    const { guard, ...work } = await tree.impact()
    return { ...describe(item), ...work, guard: fingerprint([id, item.revision, action, guard]) }
  }
  async function finish(id: string) {
    const item = catalog.get(id)
    if (item.phase !== 'deleting' && item.phase !== 'archiving') return
    const { tree } = await acquire(id)
    await tree.pauseAll(undefined, undefined, false)
    if (item.phase === 'deleting') {
      await dispose(id)
      clear(pathFor(id))
      catalog.transition(id, 'deleted')
    } else catalog.transition(id, 'archived')
    notify()
  }
  async function start(input: Confirmed, action: Action) {
    const { id, operationId, revision, guard } = input
    const args = [action, id, revision, guard]
    if (operationId && catalog.operation(operationId)) {
      const old = catalog.perform(operationId, args, () => catalog.get(id)).item
      if (old.phase === 'deleted') return old
      if (old.phase === 'deleting' || old.phase === 'archiving') await finish(id)
      return catalog.get(id, true)
    }
    const { tree } = await acquire(id)
    const impact = await tree.impact()
    requireThat(fingerprint([id, revision, action, impact.guard]) === guard, 'impact_changed')
    const prior = catalog.get(id).phase
    const { item, repeated } = catalog.perform(operationId, args, () => {
      const current = catalog.check(input)
      requireThat(
        current.phase === 'live' || (current.phase === 'archived' && action === 'delete'),
        'not_ready',
      )
      return catalog.transition(id, action === 'delete' ? 'deleting' : 'archiving')
    })
    if (repeated) return item
    try {
      await tree.pauseAll(impact.guard, undefined, false)
    } catch (error) {
      if (error instanceof Error && error.message === 'impact_changed') {
        catalog.atomic(() => {
          catalog.transition(id, prior)
          if (operationId)
            catalog.db
              .prepare('DELETE FROM actions WHERE session=? AND operation=?')
              .run(id, operationId)
        })
      }
      throw error
    }
    if (action === 'delete') {
      await dispose(id)
      clear(pathFor(id))
      catalog.transition(id, 'deleted')
    } else catalog.transition(id, 'archived')
    notify()
    return catalog.get(id, true)
  }
  return {
    async recover() {
      for (const item of catalog.incomplete()) {
        try {
          if (item.phase === 'creating') {
            await acquire(item.id)
          } else if (item.phase === 'deleting' && !existsSync(join(pathFor(item.id), 'state.db'))) {
            clear(pathFor(item.id))
            catalog.transition(item.id, 'deleted')
          } else await finish(item.id)
        } catch (e) {
          if (e instanceof Error && e.message === 'session_busy') continue
          if (item.phase === 'creating') catalog.failCreation(item.id, e)
        }
      }
    },
    methods: {
      preview,
      async archive(input: Confirmed) {
        return describe(await start(input, 'archive'))
      },
      async restore(input: Checked) {
        const { item } = catalog.perform(
          input.operationId,
          ['restore', input.id, input.revision],
          () => {
            const x = catalog.check(input)
            requireThat(x.phase === 'archived', 'not_archived')
            return catalog.transition(x.id, 'live')
          },
        )
        notify()
        requireThat(item.phase !== 'deleted', 'missing_session')
        return describe(item)
      },
      async delete(input: Confirmed & { confirmed: true }) {
        requireThat(input.confirmed === true, 'confirmation_required')
        const row = await start(input, 'delete')
        return { id: row.id, phase: row.phase }
      },
    },
  }
}
