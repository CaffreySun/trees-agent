// Fixed-output research assistant. Run directly with Node 24 and matching Pi dependencies.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TrialTree, path } from './tree.mjs';
import { openStore } from './store.mjs';
import { turn, call, result, rejected, truncated, runReady } from './pi-turn.mjs';

const search = execute => ({
  name:'searchPapers', label:'查论文', description:'Search fixture papers',
  parameters:{type:'object',properties:{}}, execute,
});
const once = [call('p','searchPapers')];
const textOf = t => JSON.stringify(t.input);
const response = (s,id) => s.records[s.executions[id].record];
const here = fileURLToPath(import.meta.url);

async function share(tree, stopOwner) {
  const start = Promise.withResolvers(), allow = Promise.withResolvers();
  let count = 0;
  const slow = search(async (_cid,_args,signal)=>{
    count++;
    start.resolve(signal);
    await allow.promise; // The operation deliberately ignores abort.
    return result('paper 57');
  });
  await tree.send('A','找参考文献');
  const pending = turn(tree,'A',once,[slow]);
  const signal = await Promise.race([start.promise,pending.then(()=>{throw Error('tool skipped')})]);
  const {messageId} = await tree.fork('A','B','复核样本');
  await tree.fork('B','C');
  const extra = await tree.send('A','限制年份');
  const a = tree.snapshot().branches.A;
  for (const b of ['B','C']) {
    assert.equal(tree.snapshot().branches[b].active,a.active);
    assert.equal(tree.snapshot().branches[b].tip,a.tip);
    assert.equal(await tree.begin(b),false);
  }
  if (stopOwner) {
    await tree.stop('A');
    assert(signal.aborted);
    const stopped=await pending;
    assert.equal(stopped.applied,false);
    assert.ok(stopped.completion instanceof Promise);
    const r = response(tree.snapshot(),a.active);
    assert(r.interrupted);
    assert.equal(r.calls[0].status,'unknown');
    const b = await turn(tree,'B','缺少检索结果');
    assert.match(textOf(b),/unknown/);
    assert.doesNotMatch(textOf(b),/限制年份|paper 57/);
    const resumed = await turn(tree,'A','恢复研究',[],'continue');
    assert.doesNotMatch(textOf(resumed),/限制年份|复核样本/);
    assert.equal(tree.snapshot().mail[extra.messageId].state,'queued');
    assert.match(textOf(await turn(tree,'A','限定 2026')),/限制年份/);
    const after = tree.snapshot();
    allow.resolve();
    await stopped.completion; // Observe the late Pi callbacks before checking the snapshot.
    assert.deepEqual(tree.snapshot(),after);
  } else {
    await tree.stop('B');
    assert(!signal.aborted);
    await tree.drain('B');
    assert.equal(await tree.begin('B'),false);
    assert.equal(tree.snapshot().mail[messageId].state,'queued');
    allow.resolve();
    const completed = await pending;
    assert(completed.applied && completed.requests===1);
    assert.equal(completed.events.filter(x=>x==='tool_execution_end').length,1);
    const [a2,b] = await Promise.all([turn(tree,'A','整理'),turn(tree,'B','复核完毕')]);
    for (const t of [a2,b]) {
      assert.match(textOf(t),/paper 57/);
      assert.equal(t.input.filter(m=>m.role==='toolResult').length,1);
    }
    assert.doesNotMatch(textOf(a2),/复核样本/);
    assert.doesNotMatch(textOf(b),/限制年份/);
    assert.match(textOf(b),/复核样本/);
    assert.match(textOf(a2),/限制年份/);
  }
  assert.equal(count,1);
  assert.equal(await tree.begin('C'),false);
  assert.equal(tree.snapshot().mail[messageId].state,'written');
}

async function automated() {
  const tree = new TrialTree();
  const entered=Promise.withResolvers(), allow=Promise.withResolvers();
  let seen=0, count=0;
  const runner=runReady(tree,name=>name==='A' && !seen++ ? once : '完成',[
    search(async()=>{ count++; entered.resolve(); await allow.promise; return result('核对数据'); }),
  ]);
  await tree.send('A','检索');
  await entered.promise;
  await tree.fork('A','B','核对');
  await tree.fork('A','C');
  await tree.send('A','再查一年');
  allow.resolve();
  const done=await runner.idle();
  runner.close();
  assert.deepEqual(done.map(t=>t.branch).sort(),['A','A','B']);
  assert.equal(count,1);
  assert.match(textOf(done.find(t=>t.branch==='B')),/核对数据/);
}

async function rewriteEarly(dir,mode) {
  let bad=true, before, first;
  await stored(dir,async tree=>{
    first=(await tree.send('A','早期假设')).messageId;
    await turn(tree,'A','早期答复');
    const start=tree.snapshot().mail[first].receivedAt, last=tree.snapshot().branches.A.tip;
    await tree.send('A','新要求');
    const {executionId:id}=await tree.begin('A');
    await tree.response(id,'',[{id:'r',name:'replace'}]);
    await tree.fork('A','B','复核');
    before=tree.snapshot();
    const change=()=>tree.replace('A',start,last,mode,{id,call:'r'});
    await assert.rejects(change(),/storage_rejected/);
    assert.deepEqual(tree.snapshot(),before);
    bad=false;
    const firstCommit=await change();
    const after=tree.snapshot();
    assert.deepEqual(await change(),firstCommit);
    await assert.rejects(tree.replace('A',start,last,mode==='summary'?'omit':'summary',{id,call:'r'}),/id_conflict/);
    assert.deepEqual(tree.snapshot(),after);
    await tree.end(id);
    const s=tree.snapshot();
    assert.notEqual(s.branches.A.tip,s.branches.B.tip);
    assert.equal(s.nodes[s.branches.A.tip].record,s.nodes[s.branches.B.tip].record);
    const a=await turn(tree,'A','完成'), b=await turn(tree,'B','已核对');
    assert.match(textOf(a),new RegExp(mode));
    assert.doesNotMatch(textOf(a),/早期假设|早期答复/);
    assert.match(textOf(b),/早期假设/);
    for (const t of [a,b]) assert.equal(t.input.filter(m=>m.role==='toolResult').length,1);
  },kind=>kind==='replace' && bad ? 'reject' : undefined);
  await stored(dir,async tree=>{
    const s=tree.snapshot(), h=s.branches.A.history;
    assert.equal(h.length,1);
    assert.equal(s.branches.B.history.length,0);
    assert.equal(s.mail[first].receivedAt,before.mail[first].receivedAt);
    assert.deepEqual(path(s,h[0].before),path(before,before.branches.A.tip));
  });
}

async function fixture(test) {
  const dir = mkdtempSync(join(tmpdir(),'trees-core-'));
  try { await test(dir); }
  finally { rmSync(dir,{force:true,recursive:true}); }
}
async function stored(dir,fn,fault=()=>{}) {
  const db=openStore(dir);
  try {
    const host = {...db,commit:async c=>db.commit(c,await fault(c.kind))};
    return await fn(new TrialTree(host),db);
  } finally { db.close(); }
}

async function failures(dir) {
  let bad='begin', mode='reject', calls=0;
  const tool=search(async()=>{ calls++; return result('one') });
  await stored(dir,async (tree,db)=>{
    const message = await tree.send('A','阅读','ask');
    await assert.rejects(turn(tree,'A',once,[tool]),/storage_rejected/);
    assert.deepEqual(tree.snapshot(),db.load());
    assert.equal(tree.snapshot().mail[message.messageId].state,'queued');
    assert.deepEqual(tree.snapshot().executions,{});
    bad='response';
    await assert.rejects(turn(tree,'A',once,[tool]),/storage_rejected/);
    assert.equal(calls,0);
    assert(tree.snapshot().branches.A.stopped);
    const first = tree.snapshot().mail[message.messageId].receivedAt;
    mode='lose-ack';
    await turn(tree,'A',once,[tool],'continue');
    assert.equal(calls,1);
    assert.deepEqual(db.load(),tree.snapshot());
    assert.deepEqual(await tree.send('A','阅读','ask'),message);
    assert.equal(tree.snapshot().mail[message.messageId].receivedAt,first);
  },kind=>kind===bad ? mode : undefined);
  await stored(dir,async tree=>{
    await tree.recover();
    assert.equal(await tree.begin('A'),false);
    assert.match(textOf(await turn(tree,'A','完成',[],'continue')),/one/);
    assert.equal(calls,1);
  });
}

async function modelErrors() {
  const tree = new TrialTree();
  let ran = 0;
  const tool = search(async()=>{ ran++; return result('must not run'); });
  await tree.send('A','查原始论文');
  const reject=await turn(tree,'A',rejected('context_length_exceeded'),[tool]);
  const s=tree.snapshot();
  assert.equal(s.executions[reject.id].failure.description,'context_length_exceeded');
  assert.equal(s.executions[reject.id].record,undefined);
  assert(s.branches.A.stopped);
  assert.equal(await tree.begin('A'),false);
  const cut=await turn(tree,'A',truncated([{type:'text',text:'已查到一半'},...once]),[tool],'continue');
  assert.equal(ran,0);
  assert(cut.events.includes('tool_execution_start'));
  assert.equal(cut.failure.reason,'length');
  assert.equal(response(tree.snapshot(),cut.id).calls[0].status,'not-run');
  const next = await turn(tree,'A','请补充',[],'continue');
  assert.match(textOf(next),/查原始论文/);
  assert.match(textOf(next),/已查到一半/);
  assert.equal(ran,0);
  await tree.send('A','两项编号重复');
  const bad=[{type:'text',text:'调用前的部分答复'},...once,...once];
  await assert.rejects(turn(tree,'A',bad,[tool]),/invalid_call_ids/);
  assert.equal(ran,0);
  const saved=tree.snapshot();
  const raw=saved.records[saved.nodes[saved.branches.A.tip].record];
  assert(raw.interrupted && raw.invalidCalls);
  assert.deepEqual(raw.calls.map(c=>c.status),['not-run','not-run']);
  const resumed=await turn(tree,'A','请核对',[],'continue');
  assert.match(textOf(resumed),/调用前的部分答复/);
  assert.ok(!resumed.input.some(m=>m.role==='toolResult'));
}

async function replayEffects(tree) {
  const seen=[];
  tree.changes.once('version',()=>{throw Error('observer');});
  tree.changes.once('version',async()=>{throw Error('async observer');});
  tree.changes.on('version',v=>seen.push(v));
  await tree.fork('A','B');
  await tree.send('A','转交');
  for (let round=1;round<=2;round++) {
    const {executionId:id}=await tree.begin('A');
    await tree.response(id,'',[{id:'m',name:'send'}]);
    const version=tree.snapshot().version;
    const send=text=>tree.deliver(id,'m','B',text);
    const [first,again]=await Promise.all([send('核对'),send('核对')]);
    assert.deepEqual(first,again);
    assert.equal(first.version,version+1);
    await assert.rejects(send('另一项'),/id_conflict/);
    const s=tree.snapshot();
    assert.equal(s.version,first.version);
    assert.equal(s.branches.B.queue.length,round);
    assert.equal(s.branches.B.queue.at(-1),first.messageId);
    await tree.end(id);
    assert.equal(await send('核对'),false);
  }
  assert.deepEqual(seen,Array.from({length:tree.snapshot().version},(_,i)=>i+1));
  assert.deepEqual(tree.observerErrors.map(e=>e.message).sort(),['async observer','observer']);
}

async function deliveryRace(dir, outcome) {
  const entered = Promise.withResolvers(), allow = Promise.withResolvers();
  await stored(dir,async tree=>{
    await tree.fork('A','B');
    await tree.send('A','转交');
    const {executionId:id} = await tree.begin('A');
    await tree.response(id,'',[{id:'m',name:'send'}]);
    const sending = tree.deliver(id,'m','B','复核');
    await entered.promise;
    const stopping = tree.stop('A');
    assert.equal(tree.snapshot().branches.B.queue.length,0);
    allow.resolve();
    if (outcome==='reject') await assert.rejects(sending,/storage_rejected/);
    else await sending;
    await stopping;
    const s = tree.snapshot(), c = response(s,id).calls[0];
    assert.equal(s.branches.B.queue.length,outcome==='reject' ? 0 : 1);
    if (outcome==='reject') assert.equal(c.result,undefined);
    else {
      assert.equal(c.result.data.messageId,s.branches.B.queue[0]);
      const b = await turn(tree,'B','收到');
      assert.equal(JSON.parse(b.input[0].content).sender,'A');
    }
    assert.equal(await tree.deliver(id,'m','B','复核'),false);
  },async kind=>{
    if (kind==='deliver') { entered.resolve(); await allow.promise; return outcome; }
  });
}

async function selfReplace(dir,mode,stop) {
  let before, id, record;
  await stored(dir,async tree=>{
    await tree.send('A','整理');
    id = (await tree.begin('A')).executionId;
    await tree.response(id,'进行中',[{id:'c',name:'replace'}]);
    before = tree.snapshot().branches.A.tip;
    await tree.fork('A','B','复核');
    ({record}=await tree.replace('A',before,before,mode,{id,call:'c'}));
    await tree.fork('A','D');
    assert.equal(tree.snapshot().branches.D.active,null);
    assert.equal(tree.snapshot().branches.B.active,id);
    if (stop) await tree.stop('A');
  });
  await stored(dir,async tree=>{
    await tree.recover();
    const s = tree.snapshot(), r=response(s,id);
    assert(r.interrupted);
    assert.deepEqual(r.calls.map(c=>c.result.data),[{mode,record}]);
    assert.equal(s.branches.B.tip,before);
    assert.equal(s.branches.B.active,null);
    assert.equal(s.branches.A.history.length,1);
    assert.equal(s.branches.A.history.filter(v=>v.mode==='summary').length,Number(mode==='summary'));
    assert.equal(s.nodes[s.branches.A.tip].record,record);
    assert.equal(s.records[record].first,before);
    assert.equal(await tree.recover(),false);
    assert.equal(await tree.begin('B'),false);
    assert.match(textOf(await turn(tree,'B','完成',[],'drain')),new RegExp(record));
  });
}

async function crash(dir,phase) {
  await stored(dir,async tree=>{
    const {messageId} = await tree.send('A','读论文','single');
    assert(messageId);
  });
  const code = spawnSync(process.execPath,[here,'child',dir,phase],{timeout:15000});
  const committed = phase==='crash-after';
  assert.equal(code.status,committed?72:71,code.stderr?.toString());
  await stored(dir,async tree=>{
    const message=await tree.send('A','读论文','single');
    const first=tree.snapshot().mail[message.messageId].receivedAt;
    assert.equal(Boolean(first),committed);
    await tree.recover();
    assert.equal(await tree.begin('A'),false);
    assert.equal(Object.keys(tree.snapshot().executions).length,Number(committed));
    const run = await turn(tree,'A','回答',[],committed?'continue':'drain');
    assert.equal(run.input.length,1);
    const s=tree.snapshot();
    assert.equal(path(s,s.branches.A.tip).length,2);
    assert.equal(Object.keys(s.mail).length,1);
    if (committed) assert.equal(s.mail[message.messageId].receivedAt,first);
    assert.equal(s.branches.A.queue.length,0);
  });
}

if (process.argv[2]==='child') {
  await stored(process.argv[3],tree=>tree.begin('A'),()=>process.argv[4]);
  throw Error('fault was not injected');
} else {
  await automated();
  for (const mode of ['summary','omit']) await fixture(dir=>rewriteEarly(dir,mode));
  await modelErrors();
  for (const stop of [false,true]) {
    await share(new TrialTree(),stop);
    await fixture(dir=>stored(dir,tree=>share(tree,stop)));
    for (const mode of ['summary','omit']) await fixture(dir=>selfReplace(dir,mode,stop));
  }
  await fixture(failures);
  await replayEffects(new TrialTree());
  await fixture(dir=>stored(dir,replayEffects,kind=>kind==='deliver'?'lose-ack':undefined));
  for (const outcome of ['reject','lose-ack']) await fixture(dir=>deliveryRace(dir,outcome));
  for (const phase of ['crash-before','crash-after']) await fixture(dir=>crash(dir,phase));
  console.log('Research checks passed: scheduler, replacement replay, malformed calls, observer failures, delivery replay, 2 model errors, 4 shared runs, 4 self replacements, persistence failures, 2 stop races, 2 process exits.');
}
