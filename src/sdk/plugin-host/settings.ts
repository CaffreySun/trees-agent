import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { fingerprint, id, requireThat, TreesError } from '../../core/ledger.ts'
import type {
  GlobalPluginChange,
  PluginLibrary,
  ProjectPluginChange,
} from '../../protocol/plugin-packages.ts'
import { checkDatabases, openDatabase } from '../../sqlite/index.ts'
import { discard, install, type Location, pluginDirectory } from './packages.ts'

const key = z.uuidv4()
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const source = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u)
const common = { revision: hash, confirmed: z.literal(true) }
function packageActions<T extends 'global' | 'project'>(scope: T) {
  const fields = { ...common, scope: z.literal(scope) }
  return [
    z.strictObject({ ...fields, kind: z.literal('import'), source, id: key.optional() }),
    z.strictObject({ ...fields, kind: z.literal('remove'), id: key, version: hash }),
  ] as const
}
const project = { ...common, scope: z.literal('project'), id: key }
const switches = { commands: z.boolean(), tools: z.boolean() }
const globalAction = z.union(packageActions('global'))
const projectAction = z.union([
  ...packageActions('project'),
  z.strictObject({ ...project, kind: z.literal('enable'), version: hash }),
  z.strictObject({ ...project, kind: z.enum(['disable', 'reload']) }),
  z.strictObject({ ...project, kind: z.literal('switches'), ...switches }),
])
export function globalChange(input: unknown): GlobalPluginChange {
  const action = globalAction.safeParse(input)
  requireThat(action.success, 'invalid_plugin_change')
  return action.data
}
export function projectChange(input: unknown): ProjectPluginChange {
  const action = projectAction.safeParse(input)
  requireThat(action.success, 'invalid_plugin_change')
  return action.data
}

// Only the host can create a binding. A project file, package name, workspace
// display name or a new directory at a previously approved path never grants it.
const version = z.strictObject({
  key,
  version: hash,
  name: source,
  source,
  base: z.string().regex(/^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+)?$/),
  entry: source,
  installedAt: z.int().nonnegative(),
})
const manifest = z.strictObject({
  packages: z.array(
    z.strictObject({
      id: key,
      owner: hash.optional(),
      versions: z.array(version).nonempty(),
    }),
  ),
  bindings: z.array(
    z.strictObject({
      id: key,
      owner: hash,
      version: hash,
      grant: key,
      enabled: z.boolean(),
      ...switches,
    }),
  ),
  warnings: z.array(z.strictObject({ owner: hash, text: z.string() })),
})
export type State = z.infer<typeof manifest>
export type Binding = State['bindings'][number]
const filename = 'plugins.db'
const empty = (): State => ({ packages: [], bindings: [], warnings: [] })

function parse(text: string): State {
  try {
    const state = manifest.parse(JSON.parse(text))
    const packages = new Map(state.packages.map((row) => [row.id, row]))
    const versions = state.packages.flatMap((row) => row.versions.map((v) => v.key))
    const bindings = state.bindings.map((row) => row.owner + row.id)
    requireThat(
      packages.size === state.packages.length &&
        new Set(versions).size === versions.length &&
        new Set(bindings).size === bindings.length,
      'invalid_plugin_settings',
    )
    for (const item of state.packages)
      requireThat(
        new Set(item.versions.map((v) => v.version)).size === item.versions.length,
        'invalid_plugin_settings',
      )
    for (const row of state.bindings) {
      const item = packages.get(row.id)
      requireThat(
        item &&
          (!item.owner || item.owner === row.owner) &&
          item.versions.some((v) => v.version === row.version),
        'invalid_plugin_settings',
      )
    }
    return state
  } catch {
    throw new TreesError('invalid_plugin_settings')
  }
}

function read(db: ReturnType<typeof openDatabase>) {
  const row = db.prepare('SELECT state FROM plugins WHERE id=1').get()
  return row ? parse(String(row.state)) : empty()
}

// Use a read connection only while there are plugin calls to authorize.
// SQLite's data_version changes on commits from other connections, including
// other SDK processes. A replaced database must invalidate the old reader.
export function activeSettings(location: Location) {
  location.checkData()
  checkDatabases(location.data, [filename])
  const path = join(location.data, filename)
  const original = lstatSync(path)
  const db = openDatabase(path)
  const stamp = db.prepare('PRAGMA data_version')
  let cached: State | undefined
  let revision: unknown
  return {
    read() {
      const file = lstatSync(path)
      requireThat(
        file.isFile() && file.nlink === 1 && file.dev === original.dev && file.ino === original.ino,
        'invalid_plugin_settings',
      )
      const version = stamp.get()?.data_version
      if (!cached || version !== revision) {
        cached = read(db)
        revision = version
      }
      return cached
    },
    close: () => db.close(),
  }
}

// A single transaction covers the package and *all* affected project grants.
// In particular removal cannot leave an old grant pointing at a reinstall.
function access(location: Location, edit?: (state: State) => void) {
  location.checkData()
  checkDatabases(location.data, [filename])
  const path = join(location.data, filename)
  if (!edit && !existsSync(path)) return empty()
  const db = openDatabase(path)
  try {
    if (edit) {
      db.exec('CREATE TABLE IF NOT EXISTS plugins(id INTEGER PRIMARY KEY, state TEXT NOT NULL)')
      db.exec('BEGIN IMMEDIATE')
    }
    const state = read(db)
    if (edit) {
      edit(state)
      const content = JSON.stringify(state)
      requireThat(Buffer.byteLength(content) <= 8 * 1024 * 1024, 'storage_full')
      parse(content)
      db.prepare('INSERT OR REPLACE INTO plugins(id,state) VALUES(1,?)').run(content)
      location.checkData()
      db.exec('COMMIT')
    }
    return state
  } finally {
    db.close()
  }
}

export const readState = (location: Location) => access(location)
export function warning(location: Location, owner: string, text: string) {
  access(location, (state) => {
    const other = state.warnings.filter((row) => row.owner !== owner)
    const recent = state.warnings.filter((row) => row.owner === owner && row.text !== text)
    state.warnings = [...other, ...recent.slice(-31), { owner, text }]
  })
}

export function lockProject(location: Location, owner: string) {
  const dir = pluginDirectory(location)
  const file = 'owner-' + hash.parse(owner) + '.db'
  checkDatabases(dir, [file])
  const db = openDatabase(join(dir, file))
  try {
    db.exec('BEGIN IMMEDIATE')
    return () => db.close()
  } catch {
    db.close()
    throw new TreesError('plugin_busy')
  }
}

export function library(state: State, owner?: string): PluginLibrary {
  const rows = state.packages.filter((row) => !row.owner || row.owner === owner)
  const relevant = owner
    ? state.bindings.filter((row) => row.owner === owner)
    : state.bindings.filter((row) => row.enabled && rows.some((pkg) => pkg.id === row.id))
  return {
    revision: fingerprint([owner, rows, relevant]),
    packages: rows.map((row) => ({
      id: row.id,
      scope: row.owner ? 'project' : 'global',
      versions: row.versions.map(({ name, source, version, entry, installedAt }) => ({
        name,
        source,
        version,
        entry,
        installedAt,
        usedBy: state.bindings.filter(
          (item) => item.id === row.id && item.version === version && item.enabled,
        ).length,
      })),
    })),
  }
}

// Revoke live handles in all open projects synchronously before waiting for any
// cleanup. Observers of a different data directory never receive a notification.
type Listener = (state: State) => Promise<void>[]
const subscribers = new Map<string, Set<Listener>>()
export function subscribe(data: string, callback: Listener) {
  const listeners = subscribers.get(data) ?? new Set()
  subscribers.set(data, listeners)
  listeners.add(callback)
  return () => {
    listeners.delete(callback)
    if (!listeners.size) subscribers.delete(data)
  }
}

export async function commit(location: Location, edit: (state: State) => void) {
  const state = access(location, edit)
  const tasks = [...(subscribers.get(location.data) ?? [])].flatMap((notify) => notify(state))
  if (tasks.length) await Promise.allSettled(tasks)
}

type PackageChange = GlobalPluginChange | Extract<ProjectPluginChange, { kind: 'import' | 'remove' }>
export async function changePackage(
  location: Location,
  action: PackageChange,
  verify: (state: State) => void,
  signal: AbortSignal,
  context?: { owner: string; root: string },
) {
  const check = (state: State) => {
    verify(state)
    if (!action.id) return
    const item = state.packages.find((row) => row.id === action.id)
    requireThat(item && item.owner === context?.owner, 'stale_plugin')
    return item
  }
  if (action.kind === 'remove') {
    let removed: string | undefined
    await commit(location, (state) => {
      const row = check(state)
      const version = row?.versions.find((v) => v.version === action.version)
      requireThat(row && version, 'stale_plugin')
      removed = version.key
      row.versions = row.versions.filter((v) => v !== version)
      if (!row.versions.length) state.packages = state.packages.filter((pkg) => pkg !== row)
      state.bindings = state.bindings.filter((b) => b.id !== row.id || b.version !== action.version)
    })
    if (removed) discard(location, removed)
    return
  }

  check(readState(location))
  const version = await install(location, action.source, signal, context?.root)
  let previous: string | undefined
  try {
    await commit(location, (state) => {
      const row = check(state)
      if (!row) {
        state.packages.push({ owner: context?.owner, id: id(), versions: [version] })
        return
      }
      const existing = row.versions.find((v) => v.version === version.version)
      if (!existing) row.versions.unshift(version)
      else {
        // Re-importing the same bytes repairs a missing or damaged snapshot.
        // Keep the version, provenance, active instances and grants unchanged.
        previous = existing.key
        existing.key = version.key
      }
    })
  } catch (error) {
    discard(location, version.key)
    throw error
  }
  if (previous) discard(location, previous)
}
