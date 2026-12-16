// Browser and process verification for server.mjs, never a live project.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { openTrialApp } from './sdk.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const dir=mkdtempSync(join(tmpdir(),'trees-windows-')), key=randomUUID();
let browser,child,origin,epoch,port=0;
const pending=new Map(), errors=[];
function receive(id) {
  const {promise,resolve,reject}=Promise.withResolvers();
  const timer=setTimeout(()=>reject(Error('control timeout: '+id)),15000);
  pending.set(id,{resolve,reject});
  return promise.finally(()=>{clearTimeout(timer);pending.delete(id);});
}
function rpc(action,arg) {
  const id=action+'-'+randomUUID(), answer=receive(id);
  child.send({id,action,arg});
  return answer;
}
async function launch() {
  const ready=receive('ready');
  child=fork(new URL('./server.mjs',import.meta.url),[dir,String(port),key],{stdio:['ignore','inherit','inherit','ipc']});
  child.on('message',({id,result,error})=>{
    if (error) pending.get(id)?.reject(Error(error));
    else pending.get(id)?.resolve(result);
  });
  child.once('exit',code=>{
    for (const item of pending.values()) item.reject(Error('service exit: '+code));
  });
  ({epoch,origin}=await ready);
  port=new URL(origin).port;
}
async function shutdown() {
  if (child?.exitCode!==null || !child?.connected) return;
  const stopped=once(child,'exit');
  child.send({action:'exit'});
  assert.equal((await stopped)[0],0);
}
async function secondWriter(canOpen) {
  const workspace=join(dir,'project'),home=join(dir,'settings');
  for (const root of [workspace,home]) {
    mkdirSync(join(root,'.agents/skills'),{recursive:true});
    mkdirSync(join(root,'.trees'),{recursive:true});
    writeFileSync(join(root,'.trees/settings.json'),'{"model":"fixture-openai"}');
    writeFileSync(join(root,root===home?'.trees/AGENTS.md':'AGENTS.md'),'演示');
  }
  const next=openTrialApp({home,workspace,storage:dir});
  if (!canOpen) await assert.rejects(next,/busy/);
  else (await next).close();
}

async function page() {
  const p=await browser.newPage();
  p.setDefaultTimeout(6000);
  p.on('pageerror',e=>errors.push(e.message));
  await p.goto(origin);
  await p.evaluate(key=>{
    const headers={'x-fixture':key};
    const ui=window.ui={branch:'A',ready:false,resets:0,failures:[]};
    ui.off=()=>{ ui.controller?.abort(); ui.ready=false; };
    ui.connect=async()=>{
      ui.off();
      const {signal}=ui.controller=new AbortController();
      const after=ui.state?.version??0;
      const url='/events?epoch='+encodeURIComponent(ui.epoch??'')+'&after='+after;
      const response=await fetch(url,{signal,headers});
      let buf='';
      (async()=>{
        for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
          if (signal.aborted) break;
          buf+=chunk;
          while (buf.includes('\n\n')) {
            const index=buf.indexOf('\n\n');
            const frame=JSON.parse(buf.slice(6,index));
            buf=buf.slice(index+2);
            if (frame.type==='ready') {
              if (ui.state.version!==frame.version) throw Error('incomplete replay');
              ui.ready=true;
              continue;
            }
            if (frame.type==='reset') ui.resets++;
            else if (ui.epoch!==frame.epoch || ui.state.version+1!==frame.state.version)
              throw Error('event gap');
            ui.state=frame.state;
            ui.epoch=frame.epoch;
          }
        }
      })().catch(err=>{ if (!signal.aborted) ui.failures.push(err.message); });
    };
    ui.send=async (request,lose)=>{
      try {
        const response=await fetch('/command'+(lose?'?lose=1':''),{
          method:'POST',headers:{...headers,'Content-Type':'application/json'},
          body:JSON.stringify(request)
        });
        return response.json();
      } catch (err) { if (lose) return 'lost'; throw err; }
    };
  },key);
  await connect(p);
  return p;
}

async function connect(p) {
  await p.evaluate(()=>window.ui.connect());
  await p.waitForFunction(()=>window.ui.ready);
}
const disconnect=p=>p.evaluate(()=>window.ui.off());
const send=(p,c,lose=false)=>p.evaluate(([request,lost])=>window.ui.send(request,lost),
  [{epoch,to:'B',...c},lose]);
const inspect=p=>p.evaluate(()=>window.ui.state);
async function sync(p,s) {
  await p.waitForFunction(v=>window.ui.state.version===v,s.version);
  assert.deepEqual(await inspect(p),s);
  assert.deepEqual(await p.evaluate(()=>window.ui.failures),[]);
}
function range(s) {
  const tip=s.branches.A.tip;
  let first=tip;
  while (s.nodes[first].prev) first=s.nodes[first].prev;
  return {first,last:tip,tip};
}
const count=s=>Object.keys(s.executions).length;
const view=p=>p.evaluate(()=>({
  branch:window.ui.branch, draft:document.querySelector('textarea').value,
  selection:document.querySelector('textarea').selectionStart, scroll:document.querySelector('div').scrollTop
}));

try {
  await launch();
  await secondWriter(false);
  browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true});
  const [a,b]=await Promise.all([page(),page()]);
  assert.equal(await a.evaluate(async()=>(await fetch('/events')).status),403);
  await a.evaluate(()=>{
    const t=document.querySelector('textarea');
    t.value='保留我的草稿'; t.setSelectionRange(2,5);
    document.querySelector('div').scrollTop=350;
  });
  const initial=await view(a);
  await rpc('hold','A');
  await send(a,{id:'first',kind:'send',to:'A',text:'查证'});
  await rpc('started');
  const forked=await send(b,{id:'branch',kind:'fork',text:'独立复核'});
  await b.evaluate(()=>{window.ui.branch='B';});
  let {state:s}=await rpc('status');
  assert(s.branches.A.active && s.branches.A.active===s.branches.B.active);
  assert.equal(s.mail[forked.receipt.messageId].state,'queued');
  assert.equal(count(s),1);
  await Promise.all([sync(a,s),sync(b,s)]);
  assert.deepEqual(await view(a),initial);
  assert.notEqual((await view(a)).branch,(await view(b)).branch);
  s=(await rpc('release')).state;
  assert.equal(count(s),3);
  assert.equal(s.mail[forked.receipt.messageId].state,'written');
  const duplicate={id:'once',kind:'send',text:'相同文字'};
  assert.equal(await send(a,duplicate,true),'lost');
  const prior=await send(b,duplicate);
  assert.equal(prior.receipt.version,s.version+1);
  assert.equal((await send(a,{...duplicate,text:'不同文字'})).error,'id_conflict');
  let done=await rpc('idle');
  assert.equal(count(done.state),count(s)+1);
  await send(b,{...duplicate,id:'twice'});
  s=(await rpc('idle')).state;
  assert.equal(Object.values(s.mail).filter(m=>m.text==='相同文字').length,2);
  await Promise.all([sync(a,s),sync(b,s)]);
  console.log('PASS cross-process exclusion, shared execution, independent views and lost receipt');

  const selected=range(s);
  const summary={id:'summary',kind:'summary',selected};
  const replay={...summary,selected:{tip:selected.tip,last:selected.last,first:selected.first}};
  await rpc('hold','B');
  await send(b,{kind:'send',id:'busy',text:'等待资料'});
  await rpc('started');
  const sentAt=(await rpc('move')).state.branches.A.tip;
  assert.notEqual(sentAt,selected.tip);
  assert.equal(await send(a,summary,true),'lost');
  await disconnect(a);
  assert.equal((await send(b,replay)).phase,'running');
  const sent=await rpc('generate',summary.id);
  assert.equal(sent.generations,1);
  const mid=sent.state.ops[summary.id].messageId;
  const message=sent.state.mail[mid];
  assert.deepEqual(message.selected,selected);
  assert.equal(message.sentAt,sentAt);
  assert.equal(message.receivedAt,undefined);
  assert.equal(message.state,'queued');
  await sync(b,sent.state);
  s=(await rpc('release')).state;
  assert(s.mail[mid].receivedAt);
  await connect(a);
  await sync(a,s);
  assert.deepEqual(await view(a),initial);
  assert((await a.evaluate(()=>window.ui.resets))>=2);
  assert.equal((await rpc('status')).commands,sent.commands);
  assert.equal((await send(a,replay)).messageId,mid);
  assert.equal((await rpc('status')).generations,1);
  console.log('PASS selection before rewrite, reordered replay, sending position, first receipt, snapshot fallback and no resend');

  await rpc('stop','B');
  const old={id:'old',kind:'send',text:'撤回的任务',epoch};
  assert.equal(await send(a,old,true),'lost');
  s=(await rpc('status')).state;
  await sync(a,s);
  const cancelled=s.ops.old.receipt.messageId;
  const resets=await a.evaluate(()=>window.ui.resets);
  await disconnect(a);
  await send(b,{kind:'cancel',id:'cancel',target:cancelled});
  done=await rpc('status');
  await connect(a);
  await sync(a,done.state);
  assert.equal(await a.evaluate(()=>window.ui.resets),resets);
  assert.equal((await rpc('status')).commands,done.commands);
  assert.equal((await send(a,old)).receipt.messageId,cancelled);
  assert.equal(done.state.mail[cancelled].state,'cancelled');
  assert.deepEqual(done.state.branches.B.queue,[]);
  await rpc('hold','A');
  await send(b,{id:'background',kind:'send',to:'A',text:'后台'});
  await rpc('started');
  await send(b,{kind:'send',id:'supplement',to:'A',text:'补充'});
  await Promise.all([a.close(),b.close()]);
  s=(await rpc('release')).state;
  assert.equal(s.mail[s.ops.supplement.receipt.messageId].state,'written');
  assert.equal(s.branches.A.active,null);
  const c=await page();
  await sync(c,s);
  console.log('PASS cancellation, delta replay and work with all windows closed');

  const compression={epoch,id:'comp',kind:'compress',to:'A',selected:range(s)};
  await send(c,compression);
  await rpc('fail',compression.id);
  await send(c,{kind:'cancelCompression',id:'drop',target:compression.id,to:'A'});
  assert.equal((await send(c,compression)).phase,'cancelled');
  const stopped={...compression,kind:'summary',id:'stopped',to:'B'};
  await send(c,stopped);
  await rpc('stop','A');
  assert.equal((await send(c,stopped)).phase,'cancelled');
  const beforeLate=(await rpc('status')).state;
  assert.deepEqual((await rpc('generate',stopped.id)).state,beforeLate);
  const pendingSummary={...stopped,id:'pending-summary'};
  const pendingCompression={...compression,id:'pending-compression'};
  for (const req of [pendingSummary,pendingCompression]) {
    assert.equal((await send(c,req)).phase,'running');
  }
  await disconnect(c);
  await shutdown();
  await launch();
  await connect(c);
  const check=await rpc('status');
  assert.equal(check.commands,0);
  assert.equal(check.state.branches.A.stopped,true);
  assert.equal(check.state.mail[cancelled].state,'cancelled');
  assert.equal(check.state.mail[cancelled].receivedAt,undefined);
  assert.deepEqual(check.state.branches.B.queue,[]);
  assert.equal(check.state.mail[mid].receivedAt,s.mail[mid].receivedAt);
  for (const req of [pendingSummary,pendingCompression,compression,stopped])
    assert.equal((await send(c,req)).phase,'cancelled');
  assert.equal((await send(c,old)).receipt.messageId,cancelled);
  assert.equal((await send(c,{...old,id:'never-arrived'})).error,'stale_epoch');
  const final=await rpc('status');
  assert.equal(final.generations,0);
  assert.deepEqual(final.state,check.state);
  await sync(c,check.state);
  assert.deepEqual(errors,[]);
  await c.close();
  await shutdown();
  await secondWriter(true);
  console.log('PASS real service restart, stale requests, interrupted summaries and explicit owner handoff');
} finally {
  await browser?.close();
  await shutdown();
  rmSync(dir,{recursive:true,force:true});
}
