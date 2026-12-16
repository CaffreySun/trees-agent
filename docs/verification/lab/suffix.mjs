// Cost of inserting the replacement and its rebuilt suffix. No provider or summary generation.
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(),'trees-suffix-'));
const db = new DatabaseSync(join(dir,'test.db'));
try {
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE entries (kind TEXT, key TEXT, value TEXT, PRIMARY KEY(kind,key));
  `);
  const insert = db.prepare('INSERT INTO entries VALUES(?,?,?)');
  const read = db.prepare('SELECT value FROM entries WHERE kind=? AND key=?');
  const count = db.prepare("SELECT count(*) AS n FROM entries WHERE kind='node'");
  const put = (type,value) => {
    const id=randomUUID();
    insert.run(type,id,JSON.stringify(value));
    return id;
  };
  const add = (prev,record)=>put('node',{prev,record});
  function walk(tip) {
    const path=[];
    while (tip) {
      const row=JSON.parse(read.get('node',tip).value);
      path.push(row.record);
      tip=row.prev;
    }
    return path.reverse();
  }
  for (const n of [0,100,1000,10000]) {
    const original=Array.from({length:n+3},()=>randomUUID());
    db.exec('BEGIN');
    const prefix=add(null,original[0]), first=add(prefix,original[1]), last=add(first,original[2]);
    const rest=original.slice(3);
    const before=rest.reduce(add,last);
    db.exec('COMMIT');
    const timings=[];
    for (let i=0;i<7;i++) {
      const prior=count.get().n;
      const start=performance.now();
      db.exec('BEGIN IMMEDIATE');
      const record=put('record',{first,last,kind:'summary',text:'保留结论'});
      const after=rest.reduce(add,add(prefix,record));
      put('replacement',{before,after,first,last,record});
      put('branch',{tip:after});
      db.exec('COMMIT');
      timings.push(performance.now()-start);
      assert.equal(count.get().n-prior,n+1);
      assert.deepEqual(walk(after),[original[0],record,...rest]);
      assert.deepEqual(walk(before),original);
    }
    console.log({suffix:n, nodes:n+1, medianMs:+timings.sort((a,b)=>a-b)[3].toFixed(3)});
  }
} finally {
  db.close();
  rmSync(dir,{recursive:true,force:true});
}
