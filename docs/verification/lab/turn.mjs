// The same scheduler drives the in-memory checks and the Pi experiment.
import { path } from './tree.mjs';

export async function turn(tree, branch, execute, action='normal') {
  const begin = await tree.begin(branch,action);
  if (!begin) return false;
  const id = begin.executionId;
  const controller = new AbortController();
  tree.bind(id,controller);
  const saved = tree.snapshot();
  const records = path(saved,saved.executions[id].input).map(n=>{
    const key=saved.nodes[n].record;
    return {id:key,...saved.records[key]};
  });
  const io = {
    branch, executionId:id, records, signal:controller.signal,
    respond:(body,calls=[])=>tree.response(id,body,calls),
    async startCall(callId) {
      const started = await tree.call(id,callId,{started:true});
      if (!started || controller.signal.aborted) throw Error('cancelled');
    },
    finishCall:(callId,result,failed=false)=>tree.call(id,callId,{
      result:structuredClone(result), status:failed?'error':'ok',
    }),
  };
  // Stopping cuts off this execution even if the provider never honours its signal.
  const aborted=Promise.withResolvers();
  const release=()=>aborted.resolve();
  controller.signal.addEventListener('abort',release,{once:true});
  try {
    if (controller.signal.aborted) return {id,applied:false};
    const completion=Promise.resolve(execute(io));
    const {failure,report} = await Promise.race([aborted.promise,completion]) ?? {};
    // A harness can observe the late result without blocking later turns.
    if (controller.signal.aborted) return {id,applied:false,completion};
    if (failure && tree.snapshot().branches[branch].active===id)
      return {id,...report,failure,applied:await tree.stop(branch,failure)};
    return {id,...report,applied:await tree.end(id)};
  } catch (err) {
    if (tree.snapshot().branches[branch].active===id) await tree.stop(branch);
    throw err;
  } finally {
    controller.signal.removeEventListener('abort',release);
  }
}

// A separate harness drives eligible branches on commit. Tests can also step one turn at a time.
export function runReady(tree, execute) {
  const pending = new Map(), turns = [];
  let failure, closed = false;
  function tick() {
    if (failure || closed) return;
    const {branches} = tree.snapshot();
    for (const [name,b] of Object.entries(branches)) {
      if (pending.has(name) || b.active || b.stopped || b.paused || !(b.queue.length || b.next)) continue;
      const run = Promise.resolve().then(()=>turn(tree,name,execute)).then(t=>{
        if (t) turns.push({branch:name,...t});
      }).catch(err=>{failure=err;}).finally(()=>{
        pending.delete(name);
        tick();
      });
      pending.set(name,run);
    }
  }
  tree.changes.on('version',tick);
  tick();
  return {
    async idle() {
      while (pending.size) await Promise.all([...pending.values()]);
      if (failure) throw failure;
      return turns;
    },
    close() { closed=true; tree.changes.off('version',tick); },
  };
}
