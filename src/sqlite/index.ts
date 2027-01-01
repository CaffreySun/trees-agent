import { closeSync, existsSync, lstatSync, mkdirSync, openSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { type BranchSummary, branchSummary } from '../core/branches.ts'
import type { Branch, Commit, Decision, Entry, Saved, Storage } from '../core/index.ts'
import { fingerprint, requireThat, TreesError } from '../core/ledger.ts'
import { type PluginReader, pluginState } from '../core/plugin-state.ts'

// SQLite otherwise creates files with process-wide defaults. Do not change the
// host's umask or the permissions of an existing user file.
function prepareDatabase(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    try {
      closeSync(openSync(path, 'wx', 0o600))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  const info = (() => {
    try {
      return statSync(path)
    } catch {
      throw new TreesError('unsafe_database_file')
    }
  })()
  requireThat(info.isFile(), 'unsafe_database_file')
}
export function openDatabase(path: string) {
  // CLI help and version checks do not need to load the experimental SQLite module.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  prepareDatabase(path)
  return new DatabaseSync(path)
}

// A directory read never acquires owner.db, creates a session, runs recovery,
// or holds a connection open. Reuse clean, unchanged files across list reads.
export function branchReader() {
  const cache = new Map<string, { stamp: string; branches: BranchSummary[] }>()
  function location(directory: string) {
    requireThat(statSync(directory).isDirectory(), 'unsafe_session_directory')
    const path = join(directory, 'state.db')
    const stat = statSync(path, { bigint: true })
    requireThat(stat.isFile(), 'unsafe_database_file')
    const wal = existsSync(path + '-wal')
    const stamp = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
    return { directory, path, wal, stamp }
  }
  function inspect<T>(
    { directory, path, wal }: ReturnType<typeof location>,
    session: string,
    query: (db: DatabaseSync) => T,
  ) {
    checkDatabases(directory, ['state.db'])
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const target = wal ? path : pathToFileURL(path).href + '?immutable=1'
    const db = new DatabaseSync(target, { readOnly: true })
    try {
      db.exec('BEGIN')
      requireThat(db.prepare('PRAGMA user_version').get()?.user_version === 1, 'incompatible')
      const meta = db.prepare('SELECT session,format FROM meta WHERE id=1').get()
      requireThat(meta?.session === session && meta.format === 1, 'incompatible')
      return query(db)
    } finally {
      db.close()
    }
  }
  function read(directory: string, session: string) {
    const file = location(directory)
    const previous = cache.get(session)
    if (!file.wal && previous?.stamp === file.stamp) return previous.branches
    cache.delete(session)
    return inspect(file, session, (db) => {
      const rows = db.prepare("SELECT key,data FROM entries WHERE kind='branches' ORDER BY rowid").all()
      const ref = db.prepare('SELECT json_extract(data,?) AS value FROM entries WHERE kind=? AND key=?')
      const branches = rows.flatMap((row) => {
        const b: Branch = JSON.parse(String(row.data))
        requireThat(b.id === row.key && typeof b.name === 'string', 'corrupt_branch')
        if (b.deleted) return []
        return [
          branchSummary(
            b,
            (key) => {
              const owner = ref.get('$.owner', 'executions', key)?.value
              requireThat(typeof owner === 'string', 'corrupt_execution')
              return owner
            },
            (key) => {
              const phase = ref.get('$.phase', 'operations', key)?.value
              requireThat(phase === 'running' || phase === 'failed', 'corrupt_job')
              return phase
            },
          ),
        ]
      })
      cache.set(session, { stamp: file.wal ? '' : file.stamp, branches })
      return branches
    })
  }
  return {
    read,
    pluginState(directory: string, session: string, branch: string, pluginId: string) {
      return inspect(location(directory), session, (db) => {
        const find = db.prepare(`SELECT CASE
          WHEN kind='records' THEN json_object('executionId',json_extract(data,'$.executionId'))
          WHEN kind='pluginVersions' AND json_extract(data,'$.pluginId') IS NOT ?
            THEN json_object('version',json_extract(data,'$.version'),'pluginId',json_extract(data,'$.pluginId'),'previous',json_extract(data,'$.previous'))
          ELSE data END AS data FROM entries WHERE kind=? AND key=?`)
        const reader: PluginReader = {
          get(table, key) {
            const row = find.get(pluginId, table, key)
            requireThat(row, 'missing_' + table, key)
            return JSON.parse(String(row.data))
          },
        }
        return pluginState(reader, branch, pluginId)
      })
    },
    forget(id: string) {
      const previous = cache.get(id)
      cache.delete(id)
      return previous?.branches
    },
  }
}

// Keep the ownership transaction out of the database holding user data.
export function openSessionStore(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  requireThat(statSync(directory).isDirectory(), 'unsafe_session_directory')
  checkDatabases(directory, ['state.db', 'owner.db'])
  const owner = openDatabase(join(directory, 'owner.db'))
  try {
    owner.exec('BEGIN IMMEDIATE')
  } catch (e) {
    owner.close()
    if ((e as { errcode?: number }).errcode === 5) throw new TreesError('session_busy')
    throw e
  }
  let state: DatabaseSync | undefined
  try {
    const db = openDatabase(join(directory, 'state.db'))
    state = db
    const layout = db.prepare('PRAGMA user_version').get()?.user_version
    const empty = layout === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()
    requireThat(empty || layout === 1, 'incompatible')
    db.exec('PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL;')
    if (empty) {
      db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE meta(id INTEGER PRIMARY KEY CHECK (id=1),session TEXT NOT NULL,version INTEGER,format INTEGER);
      CREATE TABLE entries(kind TEXT NOT NULL,key TEXT NOT NULL,data TEXT NOT NULL,changed INTEGER NOT NULL,PRIMARY KEY(kind,key));
      CREATE TABLE commits(id TEXT PRIMARY KEY,version INTEGER UNIQUE,digest TEXT NOT NULL);
      CREATE INDEX entries_revision ON entries(changed);
      PRAGMA user_version=1;
      COMMIT;`)
    }
    const meta = () => db.prepare('SELECT session,version,format FROM meta WHERE id=1').get()
    const known = (key: string) => db.prepare('SELECT version,digest FROM commits WHERE id=?').get(key)
    const load = (sessionId: string): Saved | null => {
      const row = meta()
      if (!row) {
        requireThat(
          !db.prepare('SELECT 1 FROM entries LIMIT 1').get() &&
            !db.prepare('SELECT 1 FROM commits LIMIT 1').get(),
          'corrupt_store',
        )
        return null
      }
      requireThat(row.session === sessionId && row.format === 1, 'incompatible')
      const entries = db
        .prepare('SELECT * FROM entries ORDER BY rowid')
        .all()
        .map(
          (r) =>
            ({ table: String(r.kind), key: String(r.key), value: JSON.parse(String(r.data)) }) as Entry,
        )
      return { sessionId, version: Number(row.version), format: 1, entries }
    }
    const storage: Storage = {
      async confirmChange(change: Commit): Promise<Decision> {
        const { sessionId, version, baseVersion, format, changeId } = change
        const digest = fingerprint(change)
        db.exec('BEGIN IMMEDIATE')
        try {
          const prior = known(changeId)
          if (prior) {
            db.exec('ROLLBACK')
            return prior.digest === digest
              ? { kind: 'committed', version, changeId }
              : { kind: 'rejected', reason: 'id_conflict' }
          }
          const row = meta()
          requireThat(
            (!row || (row.session === sessionId && row.format === format)) &&
              format === 1 &&
              Number.isSafeInteger(version) &&
              version === baseVersion + 1 &&
              (row?.version ?? 0) === baseVersion,
            'stale',
          )
          const touched = new Set<string>()
          const upsert = db.prepare(
            'INSERT INTO entries(kind,key,data,changed) VALUES(?,?,?,?) ON CONFLICT(kind,key) DO UPDATE SET data=excluded.data,changed=excluded.changed',
          )
          const del = db.prepare('DELETE FROM entries WHERE kind=? AND key=?')
          for (const entry of [...change.put, ...change.remove]) {
            const uid = JSON.stringify([entry.table, entry.key])
            requireThat(!touched.has(uid), 'duplicate_key')
            touched.add(uid)
            if ('value' in entry)
              upsert.run(entry.table, entry.key, JSON.stringify(entry.value), version)
            else del.run(entry.table, entry.key)
          }
          db.prepare('INSERT OR REPLACE INTO meta VALUES(1,?,?,?)').run(sessionId, version, format)
          db.prepare('INSERT INTO commits VALUES(?,?,?)').run(changeId, version, digest)
          db.exec('COMMIT')
          return { kind: 'committed', version, changeId }
        } catch (e) {
          if (!db.isTransaction) return { kind: 'unknown' }
          db.exec('ROLLBACK')
          return { kind: 'rejected', reason: e instanceof Error ? e.message : 'storage_error' }
        }
      },
      async resolveChange(sessionId, changeId) {
        if (db.isTransaction) return { kind: 'unknown' }
        const row = meta()
        if (row && row.session !== sessionId) return { kind: 'unknown' }
        const prior = known(changeId)
        return prior
          ? { kind: 'committed', version: Number(prior.version), changeId }
          : { kind: 'rejected', reason: 'not_committed' }
      },
    }
    return {
      ...storage,
      load,
      close() {
        try {
          if (db.isOpen) db.close()
        } finally {
          if (owner.isOpen) owner.close()
        }
      },
    }
  } catch (e) {
    state?.close()
    owner.close()
    throw e
  }
}
export type SessionStore = ReturnType<typeof openSessionStore>

export function checkDatabases(directory: string, names: readonly string[]) {
  for (const name of names)
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const path = join(directory, name + suffix)
      if (!lstatSync(path, { throwIfNoEntry: false })) continue
      const info = (() => {
        try {
          return statSync(path)
        } catch {
          throw new TreesError('unsafe_database_file')
        }
      })()
      requireThat(info.isFile(), 'unsafe_database_file')
    }
}
