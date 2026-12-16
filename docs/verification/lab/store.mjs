// Per-session SQLite files for the tests. The lifetime lock uses its own database.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export function openStore(directory) {
  const lock = new DatabaseSync(join(directory,'owner.db'));
  try { lock.exec('BEGIN IMMEDIATE'); }
  catch (err) {
    lock.close();
    if (err.errcode === 5) throw Error('busy');
    throw err;
  }
  const db = new DatabaseSync(join(directory,'state.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY, version INTEGER, data TEXT);
    CREATE TABLE IF NOT EXISTS changes (id TEXT PRIMARY KEY, version INTEGER UNIQUE, hash TEXT);
  `);
  const check = db.prepare('SELECT * FROM changes WHERE id = ?');
  const read = db.prepare('SELECT * FROM snapshot WHERE id = 1');
  return {
    load() {
      const saved = read.get();
      return saved && JSON.parse(saved.data);
    },
    commit({id,base,state,kind}, fault) {
      const data = JSON.stringify(state);
      const hash = createHash('sha256').update(JSON.stringify([base,kind,data])).digest('hex');
      db.exec('BEGIN IMMEDIATE');
      try {
        const old = check.get(id);
        if (old) {
          db.exec('ROLLBACK');
          return old.hash === hash ? 'committed' : 'rejected';
        }
        if ((read.get()?.version ?? 0) !== base || state.version !== base+1) {
          db.exec('ROLLBACK');
          return 'rejected';
        }
        db.prepare('INSERT OR REPLACE INTO snapshot VALUES (1,?,?)').run(state.version,data);
        if (fault === 'crash-before') process.exit(71);
        if (fault === 'reject') {
          db.exec('ROLLBACK');
          return 'rejected';
        }
        db.prepare('INSERT INTO changes VALUES (?,?,?)').run(id,state.version,hash);
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* the transaction might already be closed */ }
        throw err;
      }
      if (fault === 'crash-after') process.exit(72);
      return fault === 'lose-ack' ? 'unknown' : 'committed';
    },
    // All writes are synchronous on this one connection. No earlier commit can still be pending.
    resolve(id) { return check.get(id) ? 'committed' : 'rejected'; },
    close() {
      db.close();
      lock.exec('ROLLBACK');
      lock.close();
    },
  };
}
