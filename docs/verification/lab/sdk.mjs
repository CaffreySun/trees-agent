// In-process test of the SDK boundary. Only accepts the static fixtures in sdk-check.mjs.
import { createCodingTools } from '@earendil-works/pi-coding-agent';
import { existsSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { openStore } from './store.mjs';
import { TrialTree, path } from './tree.mjs';
import { turn, call } from './pi-turn.mjs';
import { selectModel } from './settings.mjs';

const read=p=>readFileSync(p,'utf8');
const bytes=p=>existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex') : null;
function environment(home,workspace) {
  const config=root=>JSON.parse(read(join(root,'.trees/settings.json')));
  const settings={model:selectModel({global:config(home),project:config(workspace)},['fixture-openai'])};
  const skills=[], instructions=[];
  for (const [source,root] of [['global',home],['project',workspace]]) {
    instructions.push(read(join(root,source==='global'?'.trees/AGENTS.md':'AGENTS.md')));
    const folder=join(root,'.agents/skills');
    for (const name of readdirSync(folder))
      skills.push({id:source+'/'+name,body:read(join(folder,name,'SKILL.md'))});
  }
  return {settings,skills,instructions};
}

// Serializes reads and writes of the one fixture file. An external command can still race them.
function bindTools(root) {
  const tools=createCodingTools(root), seen=new Map(), file=join(root,'report.txt');
  let tail=Promise.resolve();
  return branch=>tools.map(tool=>({...tool,async execute(id,args,...rest) {
    if (tool.name==='bash') {
      if (args.command!=='cat report.txt') throw Error('fixture_command');
      return tool.execute(id,args,...rest);
    }
    if (!['missing.txt','report.txt'].includes(args.path)) throw Error('fixture_path');
    const job=tail.then(async()=>{
      if (tool.name!=='read' && (args.path!=='report.txt' || bytes(file)!==(seen.get(branch)??null)))
        throw Error('file_changed');
      const result=await tool.execute(id,args,...rest);
      if (args.path==='report.txt') seen.set(branch,bytes(file));
      return result;
    });
    tail=job.catch(()=>{});
    return job;
  }}));
}

export async function openTrialApp({home,workspace,storage}) {
  const root=realpathSync(workspace);
  const {settings,skills,instructions}=environment(home,root);
  const tools=bindTools(root);
  const db=openStore(storage);
  try {
    const tree=new TrialTree(db);
    await tree.recover();
    return {
      settings,skills:skills.map(v=>v.id),
      initialBranchId:'A',
      send:({to,text})=>tree.send(to,text),
      fork:({from,to,task})=>tree.fork(from,to,task),
      delivery:id=>tree.snapshot().mail[id],
      snapshot:()=>tree.snapshot(),
      stop:to=>tree.stop(to),
      // Fixed model output used to step the fixture. Production scheduling is automatic.
      async step(branch,output,action='normal',skillId) {
        const skill=skillId ? skills.find(v=>v.id===skillId) : null;
        if (skillId && !skill) throw Error('skill_missing');
        const response=typeof output==='string' ? output : [call(randomUUID(),output.tool,output.args)];
        const t=await turn(tree,branch,response,tools(branch),action,[...instructions,skill?.body].join('\n'));
        if (!t) return false;
        const s=tree.snapshot(), r=s.records[s.executions[t.id].record];
        return {instructions:t.requestInstructions, input:t.input, result:r.calls[0]};
      },
      compressAll(branch,summary) {
        const s=tree.snapshot(), tip=s.branches[branch].tip;
        return tree.replace(branch,path(s,tip)[0],tip,'summary',undefined,summary);
      },
      search(phrase) {
        const s=tree.snapshot();
        return Object.entries(s.records).filter(([,v])=>(v.text??v.body??'').includes(phrase))
          .map(([id])=>({id,locations:Object.keys(s.nodes).filter(n=>s.nodes[n].record===id)}));
      },
      close:()=>db.close(),
    };
  } catch(err) {
    db.close();
    throw err;
  }
}
