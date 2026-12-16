import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { Commit, Decision, Entry, Saved, Storage } from '../core/index.ts'
import { fingerprint, requireThat, TreesError } from '../core/ledger.ts'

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
  const info = lstatSync(path)
  requireThat(info.isFile() && info.nlink === 1, 'unsafe_database_file')
}
export function openDatabase(path: string) {
  // CLI help and version checks do not need to load the experimental SQLite module.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  prepareDatabase(path)
  return new DatabaseSync(path)
}

// Keep the ownership transaction out of the database holding user data.
export function openSessionStore(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  requireThat(lstatSync(directory).isDirectory(), 'unsafe_session_directory')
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
    requireThat(layout === 0 || layout === 1, 'incompatible')
    let backup: string | undefined
    if (layout === 0 && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='meta'").get()) {
      const current = db.prepare('SELECT format FROM meta WHERE id=1').get()
      requireThat(!current || current.format === 1, 'incompatible')
      backup = join(directory, 'before-layout-1-' + crypto.randomUUID() + '.db')
      prepareDatabase(backup)
      db.prepare('VACUUM INTO ?').run(backup)
    }
    db.exec(`PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY CHECK (id=1),session TEXT NOT NULL, version INTEGER,format INTEGER);
 CREATE TABLE IF NOT EXISTS entries(kind TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,key));
 CREATE TABLE IF NOT EXISTS commits(id TEXT PRIMARY KEY,version INTEGER UNIQUE,digest TEXT NOT NULL);`)
    if (layout === 0) {
      db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE entries ADD COLUMN changed INTEGER NOT NULL DEFAULT 0;
      UPDATE entries SET changed=(SELECT version FROM meta WHERE id=1);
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
      backup,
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
      const info = lstatSync(join(directory, name + suffix), { throwIfNoEntry: false })
      requireThat(!info || (info.isFile() && info.nlink === 1), 'unsafe_database_file')
    }
}
