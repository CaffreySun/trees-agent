// Child process for windows.mjs. A single temporary session with synthetic data only.
// No project files, shell, real model, or administrative controls are exposed over HTTP.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { TrialTree, path } from './tree.mjs';
import { openStore } from './store.mjs';
import { runReady, result, call } from './pi-turn.mjs';

if (!process.send) throw Error('Start using windows.mjs');
const [directory,port,key]=process.argv.slice(2);
const store=openStore(directory), tree=new TrialTree(store);
await tree.recover();
const epoch=randomUUID();
const subscribers=new Set(), ring=[];
let commands=0, generations=0, nextHold=null, gate;
const runner=runReady(tree,branch=>{
  if (nextHold!==branch) return '已核实';
  nextHold=null;
  return [call(randomUUID(),'waitForFixture')];
},[{
  name:'waitForFixture',label:'等待',description:'Await fixture',parameters:{type:'object',properties:{}},
  async execute() {
    gate.entered.resolve();
    await gate.allowed.promise;
    return result('检索结果');
  }
}]);

const event=(type,state)=>'data: '+JSON.stringify({type,epoch,state})+'\n\n';
tree.changes.on('version',()=>{
  const s=tree.snapshot(), data=event('change',s);
  ring.push({version:s.version,data});
  if (ring.length>5) ring.shift();
  for (const socket of subscribers) socket.write(data);
});

async function command(c) {
  const {kind,id,to,text,selected}=c;
  if (!/^[a-z0-9-]{1,80}$/.test(id) || !['A','B'].includes(to)) throw Error('invalid');
  const s=tree.snapshot();
  const known=Object.hasOwn(s.ops,id);
  if (!known && c.epoch!==epoch) throw Error('stale_epoch');
  switch (kind) {
    case 'send': return tree.send(to,text,id);
    case 'fork': return tree.fork('A','B',text,id);
    case 'cancel': return tree.cancel(c.target,id);
    case 'cancelCompression': return tree.settle(c.target,'cancel',id);
    case 'compress':
    case 'summary': {
      const receipt=await tree.prepare(kind,'A',to,selected,id);
      if (!known && receipt.version>s.version && !counted.has(id)) {
        generations++;
        counted.add(id);
      }
      return receipt;
    }
    default: throw Error('invalid');
  }
}
const counted=new Set();
const server=createServer(async (req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  const finish=(code,value)=>{
    res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify(value));
  };
  if (req.headers.host!==new URL(origin).host) return finish(403,{});
  if (req.method==='GET' && url.pathname==='/') {
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    return res.end('<textarea></textarea><div style="overflow:auto;height:100px"><section style="height:1000px"></section></div>');
  }
  if (req.headers['x-fixture']!==key) return finish(403,{});
  if (req.method==='GET' && url.pathname==='/events') {
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
    const s=tree.snapshot(), after=Number(url.searchParams.get('after'));
    if (url.searchParams.get('epoch')!==epoch || after>s.version || after<s.version-ring.length)
      res.write(event('reset',s));
    else for (const row of ring) if (row.version>after) res.write(row.data);
    res.write('data: '+JSON.stringify({type:'ready',version:s.version})+'\n\n');
    subscribers.add(res);
    res.on('close',()=>subscribers.delete(res));
    return;
  }
  if (req.method!=='POST' || url.pathname!=='/command' || req.headers.origin!==origin)
    return finish(403,{});
  try {
    let data='';
    req.setEncoding('utf8');
    for await (const chunk of req) { data+=chunk; if (data.length>64000) throw Error('body'); }
    commands++;
    const request=JSON.parse(data);
    const receipt=await command(request);
    if (url.searchParams.has('lose')) return res.destroy();
    const {phase,messageId}=tree.snapshot().ops[request.id]??{};
    finish(200,{receipt,phase,messageId});
  } catch(err) { finish(409,{error:err.message}); }
});
await new Promise((resolve,reject)=>server.once('error',reject).listen(Number(port),'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;

// Process-local test controls deliberately unavailable to clients.
async function control(action,arg) {
  switch (action) {
    case 'hold':
      gate={entered:Promise.withResolvers(),allowed:Promise.withResolvers()};
      nextHold=arg; break;
    case 'started': await gate.entered.promise; break;
    case 'release': gate.allowed.resolve(); await runner.idle(); break;
    case 'idle': await runner.idle(); break;
    case 'stop': await tree.stop(arg); break;
    case 'move': {
      const s=tree.snapshot(), tip=s.branches.A.tip;
      await tree.replace('A',path(s,tip)[0],tip,'omit');
      break;
    }
    case 'generate': await tree.settle(arg,'send'); break;
    case 'fail': await tree.settle(arg,'fail'); break;
    case 'exit': process.exit(0);
    case 'status': break;
    default: throw Error('unexpected control');
  }
  return {commands,generations,state:tree.snapshot(),subscribers:subscribers.size};
}
process.on('message',async ({action,arg,id})=>{
  try { process.send({id,result:await control(action,arg)}); }
  catch (error) { process.send({id,error:error.message}); }
});
process.on('disconnect',()=>process.exit(0));
process.send({id:'ready',result:{origin,epoch}});
