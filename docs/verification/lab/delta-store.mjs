// Single-owner experiment. The separate lifetime lock is exercised in windows.mjs.
import { DatabaseSync, backup } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { changes } from './deltas.ts';

const dir=mkdtempSync(join(tmpdir(),'trees-delta-'));
const file=join(dir,'state.db'), copy=join(dir,'before.db');
const open=new Set();
function connect(path,readOnly=false) {
  const db=new DatabaseSync(path,{readOnly});
  open.add(db);
  if (!readOnly) db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  return db;
}
function close(db) { db.close(); open.delete(db); }
const digest=change=>createHash('sha256').update(JSON.stringify(change,(_k,v)=>{
  if (v===undefined || (typeof v==='number' && !Number.isFinite(v))) throw Error('invalid_json');
  return v && typeof v==='object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)
    .sort(([a],[b])=>a<b?-1:a>b?1:0)) : v;
})).digest('hex');
const meta=db=>db.prepare('SELECT sessionId,format,version FROM meta WHERE id=1').get();
const find=(db,id)=>db.prepare('SELECT * FROM changes WHERE changeId=?').get(id);
function transaction(db,mode,action) {
  db.exec('BEGIN '+mode);
  try {
    const result=action();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}
function readEntries(db,sessionId,format) {
  const m=meta(db);
  if (!m || m.sessionId!==sessionId || m.format!==format) throw Error('incompatible');
  const entries=db.prepare('SELECT * FROM entries ORDER BY tableName,key').all()
    .map(e=>({table:e.tableName,key:e.key,value:JSON.parse(e.value)}));
  return {...m,entries};
}
function load(db,sessionId='study',format=1) {
  return transaction(db,'DEFERRED',()=>readEntries(db,sessionId,format));
}
// A lookup on another connection cannot prove rejection while a commit is pending.
function resolve(db,id,inFlight=false) {
  const row=find(db,id);
  if (!row) return {kind:inFlight?'unknown':'rejected'};
  return {kind:'committed',version:row.version,changeId:id};
}
function commit(db,c,{during,lose=false,format=1}={}) {
  const receipt=transaction(db,'IMMEDIATE',()=>{
    const prior=find(db,c.changeId), hash=digest(c), current=meta(db);
    if (prior) {
      if (prior.hash!==hash) throw Error('id_conflict');
      return resolve(db,c.changeId);
    }
    if (c.sessionId!=='study'||c.format!==format||current && (current.sessionId!==c.sessionId||current.format!==c.format))
      throw Error('incompatible');
    if (!Number.isSafeInteger(c.version) || (current?.version??0)!==c.baseVersion || c.version!==c.baseVersion+1)
      throw Error('stale');
    const touched=new Set();
    for (const {table,key} of [...c.put,...c.remove]) {
      const k=JSON.stringify([table,key]);
      if (touched.has(k)) throw Error('duplicate_key');
      touched.add(k);
    }
    const put=db.prepare('INSERT OR REPLACE INTO entries VALUES(?,?,?)');
    for (const {table,key,value} of c.put) put.run(table,key,JSON.stringify(value));
    const remove=db.prepare('DELETE FROM entries WHERE tableName=? AND key=?');
    for (const {table,key} of c.remove) remove.run(table,key);
    db.prepare('INSERT OR REPLACE INTO meta VALUES(1,?,?,?)').run(c.sessionId,c.format,c.version);
    db.prepare('INSERT INTO changes VALUES(?,?,?)').run(c.changeId,c.version,hash);
    during?.();
    return resolve(db,c.changeId);
  });
  return lose?{kind:'unknown'}:receipt;
}
function verifyHistory(saved) {
  const read=(table,key)=>saved.entries.find(e=>e.table===table && e.key===key)?.value;
  const path=tip=>{
    const seen=new Set(), records=[];
    while (tip) {
      assert.ok(!seen.has(tip),'cycle');
      seen.add(tip);
      const n=read('nodes',tip);
      assert.ok(n && read('records',n.record),'broken reference');
      records.push(n.record);
      tip=n.prev;
    }
    return records.reverse();
  };
  const end=source=>read('sources',source)[saved.format===1?'end':'tip'];
  const mail=read('deliveries','M1');
  assert.equal(mail.state,'written');
  assert.equal(read('operations','fork').message,'M1');
  assert.equal(read('views','transient'),undefined);
  assert.deepEqual(read('branches','B').queue,[]);
  assert.equal(read('branches','B').tip,end(mail.receivedAt.source));
  assert.equal(read('executions','E1').input,end(mail.receivedAt.source));
  assert.deepEqual(path(end('old')),['R1','R2']);
  assert.deepEqual(path(end('receipt')),['R1','R2','R3']);
  assert.deepEqual(path(read('branches','A').tip),['S1','R2']);
  assert.equal(read('sources','replaced').last,'N1');
  assert.equal(read('records','R1').text,'原日志 E104');
}
// Toy format upgrade. Pure encoding changes preserve the logical version and all old receipts.
function upgrade(db,fail=false) {
  transaction(db,'IMMEDIATE',()=>{
    if (meta(db).format!==1) throw Error('incompatible');
    const rows=db.prepare("SELECT key,value FROM entries WHERE tableName='sources'").all();
    for (const row of rows) {
      const {end,...rest}=JSON.parse(row.value);
      db.prepare("UPDATE entries SET value=? WHERE tableName='sources' AND key=?")
        .run(JSON.stringify({...rest,tip:end}),row.key);
      if (fail) throw Error('migration_fault');
    }
    db.exec('UPDATE meta SET format=2');
    verifyHistory(readEntries(db,'study',2));
  });
}
try {
  const db=connect(file);
  db.exec(`
    CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK(id=1),sessionId TEXT,format INTEGER,version INTEGER);
    CREATE TABLE entries (tableName TEXT,key TEXT,value TEXT,PRIMARY KEY(tableName,key));
    CREATE TABLE changes (changeId TEXT PRIMARY KEY,version INTEGER UNIQUE,hash TEXT);
  `);
  const reader=connect(file,true);
  const [init,seed,fork,write,replace]=changes;
  assert.throws(()=>load(reader),/incompatible/);
  assert.throws(()=>commit(db,init,{during:()=>{throw Error('creation_fault');}}),/creation_fault/);
  assert.throws(()=>load(reader),/incompatible/);
  assert.equal(resolve(reader,init.changeId).kind,'rejected');
  for (const c of [init,seed,fork]) assert.equal(commit(db,c).version,c.version);
  assert.throws(()=>load(reader,'another'),/incompatible/);
  const previous=load(reader);
  for (const [mutated,error] of [
    [{...write,baseVersion:2},/stale/],
    [{...write,version:5},/stale/],
    [{...write,format:2},/incompatible/],
    [{...write,sessionId:'another'},/incompatible/],
    [{...write,put:[{...write.put[0],value:undefined}]},/invalid_json/],
    [{...write,put:[{...write.put[0],value:Infinity}]},/invalid_json/],
    [{...write,remove:[write.put[0]]},/duplicate_key/],
    [{...write,put:[...write.put,write.put[0]]},/duplicate_key/],
    [{...fork,events:[]},/id_conflict/],
  ]) assert.throws(()=>commit(db,mutated),error);
  const inFlight=()=>{
    assert.deepEqual(load(reader),previous);
    assert.equal(resolve(reader,write.changeId,true).kind,'unknown');
  };
  assert.throws(()=>commit(db,write,{during:()=>{inFlight();throw Error('fault');}}),/fault/);
  assert.deepEqual(load(reader),previous);
  assert.equal(resolve(reader,write.changeId).kind,'rejected');
  assert.equal(commit(db,write,{during:inFlight,lose:true}).kind,'unknown');
  const confirmed=resolve(reader,write.changeId);
  assert.deepEqual(confirmed,{kind:'committed',changeId:'c4',version:4});
  commit(db,replace);
  const final=load(reader);
  assert.deepEqual(commit(db,write),confirmed);
  assert.deepEqual(commit(db,Object.fromEntries(Object.entries(write).reverse())),confirmed);
  assert.deepEqual(load(reader),final);
  verifyHistory(final);
  for (const [target,error] of [['N5',/cycle/],['missing',/broken reference/]]) {
    const bad=structuredClone(final);
    bad.entries.find(e=>e.table==='nodes' && e.key==='N5').value.prev=target;
    assert.throws(()=>verifyHistory(bad),error);
  }
  close(reader);
  await backup(db,copy);
  assert.throws(()=>upgrade(db,true),/migration_fault/);
  assert.deepEqual(load(db),final);
  upgrade(db);
  close(db);
  const reopened=connect(file), original=connect(copy,true);
  assert.throws(()=>load(reopened),/incompatible/);
  const current=load(reopened,'study',2);
  assert.equal(current.version,final.version);
  verifyHistory(current);
  assert.deepEqual(resolve(reopened,'c4'),confirmed);
  assert.deepEqual(load(original),final);
  const afterUpgrade={sessionId:'study',format:1,changeId:'c6',baseVersion:5,version:6,events:[],
    put:[{table:'operations',key:'review',value:{status:'done'}}],remove:[]};
  assert.throws(()=>commit(reopened,afterUpgrade),/incompatible/);
  assert.equal(commit(reopened,{...afterUpgrade,format:2},{format:2}).version,6);
  verifyHistory(load(reopened,'study',2));
  assert.deepEqual(load(original),final);
  console.log('PASS delta commits, invalid updates, in-flight visibility, rollback, lost receipt, replay, paths, backup, migration and next write.');
} finally {
  for (const db of open) close(db);
  rmSync(dir,{force:true,recursive:true});
}
