import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { BranchSummary } from '../core/branches.ts'
import { fingerprint, id, requireThat, TreesError } from '../core/ledger.ts'
import { sidebarBranchLimit } from '../policy/sidebar.ts'
import { checkDatabases, openDatabase } from '../sqlite/index.ts'
export type Phase = 'creating' | 'live' | 'archiving' | 'archived' | 'deleting' | 'failed' | 'deleted'
export interface Entry {
  id: string
  name: string
  revision: number
  phase: Phase
  error?: string
  updated: number
}
export interface SessionInfo {
  id: string
  name: string
  revision: number
  archived: boolean
  updated: number
  /** Included in directory listings only, in creation order (oldest first). */
  branches?: BranchSummary[]
  /** Sidebar preferences are returned by list, not part of a tree snapshot. */
  pinned?: boolean
  pinnedBranches?: string[]
}
export interface PinChange extends Checked {
  branch?: string
  pinned: boolean
}
export interface Checked {
  id: string
  revision: number
  operationId?: string
}
export interface Listing {
  term?: string
  archived?: boolean
  cursor?: string
  limit?: number
}
export function describe(x: Entry): SessionInfo {
  return {
    id: x.id,
    name: x.name,
    revision: x.revision,
    archived: x.phase === 'archived',
    updated: x.updated,
  }
}
export function openCatalogDatabase(data: string) {
  checkDatabases(data, ['catalog.db'])
  const path = join(data, 'catalog.db')
  const created = !existsSync(path)
  const db = openDatabase(path)
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, workspace TEXT NOT NULL,name TEXT NOT NULL,phase TEXT NOT NULL,revision INTEGER NOT NULL,updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS sidebar_pins(session TEXT NOT NULL,branch TEXT NOT NULL,PRIMARY KEY(session,branch)) WITHOUT ROWID;
 CREATE TRIGGER IF NOT EXISTS clear_sidebar_pins AFTER UPDATE OF phase ON sessions WHEN NEW.phase='deleted'
 BEGIN DELETE FROM sidebar_pins WHERE session=NEW.id; END;
 CREATE TABLE IF NOT EXISTS creation_failures(session TEXT PRIMARY KEY,code TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS actions(workspace TEXT NOT NULL,operation TEXT NOT NULL,digest TEXT NOT NULL,session TEXT NOT NULL,PRIMARY KEY(workspace,operation));
 CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,revision INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS by_workspace ON sessions(workspace,phase,updated);`)
  function atomic<T>(work: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  return { db, atomic, created, close: () => db.close() }
}
export function openCatalog(data: string, workspace: string) {
  const database = openCatalogDatabase(data)
  const { db, atomic } = database
  function get(key: string, includeDeleted = false) {
    const row = db
      .prepare('SELECT id,name,phase,revision,updated FROM sessions WHERE workspace=? AND id=?')
      .get(workspace, key) as unknown as Entry | undefined
    requireThat(row && (includeDeleted || row.phase !== 'deleted'), 'missing_session')
    return row
  }
  function failCreation(key: string, cause: unknown) {
    const code = cause instanceof TreesError ? cause.code : 'initialization_failed'
    // Another owner may still be confirming the first commit.
    if (code === 'session_busy') return
    atomic(() => {
      if (get(key, true).phase !== 'creating') return
      db.prepare('INSERT INTO creation_failures VALUES(?,?)').run(key, code)
      transition(key, 'failed')
    })
  }
  function failure(key: string) {
    const row = db.prepare('SELECT code FROM creation_failures WHERE session=?').get(key)
    return { error: String(row?.code ?? 'initialization_failed') }
  }
  function perform(operation: string | undefined, body: unknown, work: () => Entry) {
    requireThat(!operation || (typeof operation === 'string' && operation.length <= 256), 'invalid_id')
    const digest = fingerprint(body)
    return atomic(() => {
      if (operation) {
        const past = db
          .prepare('SELECT digest,session FROM actions WHERE workspace=? AND operation=?')
          .get(workspace, operation)
        if (past) {
          requireThat(past.digest === digest, 'id_conflict')
          return { item: get(String(past.session), true), repeated: true }
        }
      }
      const item = work()
      if (operation)
        db.prepare('INSERT INTO actions VALUES(?,?,?,?)').run(workspace, operation, digest, item.id)
      return { item, repeated: false }
    })
  }
  // Two session changes can share a millisecond. Their order must not depend
  // on random session IDs, including after the workbench is reopened.
  function nextUpdate() {
    const previous = db
      .prepare('SELECT max(updated) AS stamp FROM sessions WHERE workspace=?')
      .get(workspace)
    return Math.max(Date.now(), Number(previous?.stamp ?? 0) + 1)
  }
  // Session order follows user-initiated actions only. Agent writes, state changes
  // and automatic work never move a session, so callers mark explicit user
  // operations here. Returns whether this session left its previous position.
  function touch(key: string) {
    return atomic(() => {
      const latest = db
        .prepare(
          "SELECT id FROM sessions WHERE workspace=? AND phase='live' ORDER BY updated DESC,id ASC LIMIT 1",
        )
        .get(workspace)
      if (!latest) return false
      const row = db
        .prepare('SELECT phase FROM sessions WHERE workspace=? AND id=?')
        .get(workspace, key) as { phase: Phase } | undefined
      if (row?.phase !== 'live') return false
      const moved = latest.id !== key
      db.prepare("UPDATE sessions SET updated=? WHERE workspace=? AND id=? AND phase='live'").run(
        nextUpdate(),
        workspace,
        key,
      )
      return moved
    })
  }
  function transition(key: string, phase: Phase) {
    db.prepare(
      "UPDATE sessions SET phase=?,revision=revision+1,updated=?,name=CASE WHEN ?='deleted' THEN '' ELSE name END WHERE id=? AND workspace=?",
    ).run(phase, nextUpdate(), phase, key, workspace)
    return get(key, true)
  }
  function check(input: Checked) {
    const row = get(input.id)
    requireThat(row.revision === input.revision, 'revision_conflict')
    return row
  }
  function pin(input: PinChange) {
    const { id, branch, pinned, operationId, revision } = input
    requireThat(typeof pinned === 'boolean', 'invalid_arguments')
    // An empty key represents the session itself. Branch IDs are never empty.
    requireThat(branch === undefined || (typeof branch === 'string' && branch.trim()), 'invalid_id')
    const key = branch ?? ''
    let changed = false
    const { item } = perform(operationId, ['pin', id, revision, key, pinned], () => {
      const current = check(input)
      requireThat(current.phase === 'live' || current.phase === 'archived', 'not_ready')
      if (pinned && branch) {
        const others = db
          .prepare("SELECT count(*) AS n FROM sidebar_pins WHERE session=? AND branch<>'' AND branch<>?")
          .get(id, branch)
        requireThat(Number(others?.n) < sidebarBranchLimit, 'branch_pin_limit')
      }
      const result = db
        .prepare(
          pinned
            ? 'INSERT OR IGNORE INTO sidebar_pins(session,branch) VALUES(?,?)'
            : 'DELETE FROM sidebar_pins WHERE session=? AND branch=?',
        )
        .run(id, key)
      changed = result.changes !== 0
      return current
    })
    requireThat(item.phase !== 'deleted', 'missing_session')
    return changed
  }
  function list({ term = '', archived = false, cursor, limit = 100 }: Listing = {}) {
    requireThat(Number.isInteger(limit) && limit > 0 && limit <= 500, 'invalid_limit')
    const rows = db
      .prepare(
        `SELECT id,name,phase,revision,updated FROM sessions WHERE workspace=? AND phase=? AND instr(lower(name),lower(?))>0 ORDER BY updated DESC,id ASC`,
      )
      .all(workspace, archived ? 'archived' : 'live', term.trim()) as unknown as Entry[]
    const offset = cursor ? rows.findIndex((x) => x.id === cursor) + 1 : 0
    requireThat(!cursor || offset > 0, 'invalid_cursor')
    // Preserve activity order for project opening and recovery. The sidebar
    // groups pins only after all pages have been read.
    const items = rows.slice(offset, offset + limit).map(describe)
    const page = new Map(items.map((item) => [item.id, item]))
    const pins = db
      .prepare(
        'SELECT session,branch FROM sidebar_pins WHERE session IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify([...page.keys()]))
    for (const { session, branch } of pins) {
      const info = page.get(String(session))
      if (!info) continue
      if (branch === '') info.pinned = true
      else {
        info.pinnedBranches ??= []
        info.pinnedBranches.push(String(branch))
      }
    }
    return { items, cursor: offset + limit < rows.length ? items.at(-1)?.id : undefined }
  }
  function create(name: string, operation?: string, choice?: { model: string; thinking?: string }) {
    requireThat(name.trim() && name.length <= 200, 'invalid_name')
    return perform(operation, choice ? ['create', name, choice] : ['create', name], () => {
      const key = id()
      db.prepare("INSERT INTO sessions VALUES(?,?,?,'creating',1,?)").run(
        key,
        workspace,
        name.trim(),
        nextUpdate(),
      )
      return get(key)
    })
  }
  function rename(input: Checked & { name: string }) {
    const name = input.name.trim()
    requireThat(name && name.length <= 200, 'invalid_name')
    const result = perform(input.operationId, ['rename', input.id, input.revision, name], () => {
      const x = check(input)
      requireThat(x.phase === 'live' || x.phase === 'archived', 'not_ready')
      db.prepare('UPDATE sessions SET name=?,updated=?,revision=revision+1 WHERE id=?').run(
        name,
        nextUpdate(),
        x.id,
      )
      return get(x.id)
    })
    requireThat(result.item.phase !== 'deleted', 'missing_session')
    return describe(result.item)
  }
  function incomplete() {
    const rows = db
      .prepare(
        "SELECT id,name,phase,revision,updated FROM sessions WHERE workspace=? AND phase IN ('creating','archiving','deleting','failed')",
      )
      .all(workspace) as unknown as Entry[]
    return rows.map((row) => (row.phase === 'failed' ? { ...row, ...failure(row.id) } : row))
  }
  function operation(key: string) {
    const row = db
      .prepare('SELECT session FROM actions WHERE workspace=? AND operation=?')
      .get(workspace, key)
    if (row) {
      const item = get(String(row.session), true)
      return { id: item.id, phase: item.phase, ...(item.phase === 'failed' ? failure(item.id) : {}) }
    }
  }
  return {
    get,
    create,
    list,
    pin,
    rename,
    touch,
    check,
    transition,
    perform,
    incomplete,
    failCreation,
    operation,
    ...database,
  }
}
