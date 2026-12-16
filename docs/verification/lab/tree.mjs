// Small executable model for design checks. Keys are fixture IDs, not wire formats.
// It saves whole snapshots to keep the persistence and ordering tests inspectable.
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

function branch(tip = null) {
  return {tip, active:null, stopped:false, paused:false, resume:false, next:false, queue:[], history:[]};
}
function fresh() {
  return {version:0, branches:{A:branch()}, nodes:{}, records:{}, executions:{}, mail:{}, ops:{}};
}
// A retransmitted JSON object can have a different key order. Preserve array order and text.
const hash = request => createHash('sha256').update(JSON.stringify(request, (_key, value) =>
  value && typeof value==='object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]))
    : value)).digest('hex');
const replay = Symbol('known effect');
// A provider's call ID is meaningful only inside the originating execution.
function applyOnce(s, r, callId, request, apply) {
  const call = r.calls.find(c=>c.id===callId);
  if (!call) throw Error('unknown_call');
  const fingerprint = hash(request);
  if (call.effect) {
    if (call.fingerprint!==fingerprint) throw Error('id_conflict');
    return {[replay]:{version:call.committedAt,...call.effect}};
  }
  const effect = apply();
  Object.assign(call,{effect,fingerprint,committedAt:s.version+1});
  return effect;
}
const put = (map, value) => {
  const key = randomUUID();
  map[key] = value;
  return key;
};
function append(s, b, value) {
  const record = put(s.records, value);
  b.tip = put(s.nodes, {prev:b.tip, record});
  return record;
}
export function path(s, tip) {
  const nodes = [];
  for (let p = tip; p; p = s.nodes[p].prev) nodes.push(p);
  return nodes.reverse();
}
function enqueue(s, to, text, sender) {
  const id = put(s.mail, {to, text, sender, state:'queued'});
  s.branches[to].queue.push(id);
  s.branches[to].paused = false;
  return {messageId:id};
}
function finish(s, e, interrupted) {
  e.finished = true;
  const owner = s.branches[e.owner];
  owner.resume = interrupted;
  owner.next = false;
  if (e.record) {
    const r = s.records[e.record];
    r.interrupted = interrupted;
    for (const c of r.calls) {
      if (c.effect && !c.result) {
        c.result = {text:JSON.stringify(c.effect),data:c.effect};
        c.status = 'ok';
      }
      if (!c.result) c.status = c.started ? 'unknown' : 'not-run';
    }
    owner.next = !interrupted && r.calls.length > 0;
  }
  for (const b of Object.values(s.branches)) if (b.active === e.id) b.active = null;
}

export class TrialTree {
  #state;
  #store;
  #tail = Promise.resolve();
  #blocked = false;
  #running = new Map();
  #cancelled = new Set();
  #drafts = new Map();
  changes = new EventEmitter();
  observerErrors = [];
  constructor(store) {
    this.#store = store;
    this.#state = store?.load() ?? fresh();
  }
  snapshot() { return structuredClone(this.#state); }

  // Do not hold this chain while running a model, a tool or another branch.
  #change(kind, apply, op) {
    const pending = this.#tail.then(async () => {
      if (this.#blocked) throw Error('storage_unknown');
      const s = this.snapshot();
      if (op && Object.hasOwn(s.ops, op.id)) {
        const old = s.ops[op.id];
        if (old.hash !== hash(op.request)) throw Error('id_conflict');
        return structuredClone(old.receipt);
      }
      const result = apply(s);
      if (result === false) return false;
      if (result?.[replay]) return structuredClone(result[replay]);
      const receipt = {version:++s.version, ...result};
      if (op) Object.defineProperty(s.ops, op.id, {
        value:{hash:hash(op.request),receipt,...op.progress}, enumerable:true,
      });
      if (this.#store) {
        const id = randomUUID();
        let decision;
        try { decision = await this.#store.commit({id, kind, base:s.version-1, state:s}); }
        catch { decision = 'unknown'; }
        if (decision !== 'committed' && decision !== 'rejected') {
          this.#blocked = true;
          try { decision = await this.#store.resolve(id); }
          catch (cause) { throw Error('storage_unknown',{cause}); }
          this.#blocked = decision !== 'committed' && decision !== 'rejected';
          if (this.#blocked) throw Error('storage_unknown');
        }
        if (decision !== 'committed') throw Error('storage_' + decision);
      }
      this.#state = s;
      for (const key of this.#drafts.keys())
        if (s.ops[key]?.phase==='cancelled') this.#drafts.delete(key);
      // One subscriber's exception cannot reject a committed write or skip a peer.
      for (const listen of this.changes.rawListeners('version')) {
        Promise.resolve().then(()=>listen.call(this.changes,s.version))
          .catch(error=>this.observerErrors.push(error));
      }
      return structuredClone(receipt);
    });
    this.#tail = pending.catch(()=>{});
    return pending;
  }
  send(to, text, id = randomUUID()) {
    return this.#change('send', s=>enqueue(s,to,text,'user'), {id,request:['send',to,text]});
  }
  cancel(messageId, id = randomUUID()) {
    return this.#change('cancel', s=>{
      const m = s.mail[messageId];
      if (!m || m.sender !== 'user' || m.state !== 'queued') throw Error('stale');
      const b = s.branches[m.to];
      b.queue = b.queue.filter(item=>item !== messageId);
      m.state = 'cancelled';
    }, {id,request:['cancel',messageId]});
  }
  fork(from, to, task, id = randomUUID()) {
    return this.#change('fork', s=>{
      if (Object.hasOwn(s.branches,to)) throw Error('duplicate');
      const parent = s.branches[from];
      const b = s.branches[to] = branch(parent.tip);
      b.origin = {from, tip:parent.tip};
      if (parent.active && s.nodes[parent.tip]?.record === s.executions[parent.active].record && parent.tip)
        b.active = parent.active;
      return {branchId:to, ...(task ? enqueue(s,to,task,'user') : {})};
    }, {id,request:['fork',from,to,task]});
  }
  drain(name) {
    return this.#change('drain',s=>{
      const b = s.branches[name];
      if (!b.queue.length || (!b.stopped && !b.paused)) return false;
      b.stopped = b.paused = false;
    });
  }
  // Exercise the boundary between durable operation status and volatile material.
  async prepare(kind, owner, to, selected, id) {
    let draft;
    const receipt=await this.#change(kind,s=>{
      const b=s.branches[owner], nodes=path(s,selected.tip);
      const first=nodes.indexOf(selected.first), last=nodes.indexOf(selected.last);
      if (first<0 || last<first || (selected.tip!==b.tip &&
        (kind==='compress' || !b.history.some(h=>h.before===selected.tip)))) throw Error('stale');
      draft={selected:structuredClone(selected),sentAt:b.tip,to};
    },{id,request:[kind,owner,to,selected],progress:{phase:'running',owner,kind}});
    if (draft) this.#drafts.set(id,draft);
    return receipt;
  }
  async settle(id,action,opId) {
    const reply=await this.#change('settle',s=>{
      const op=s.ops[id], draft=this.#drafts.get(id);
      if (!op || !draft || (op.phase!=='running' &&
          !(op.phase==='failed' && action==='cancel'))) return false;
      if (action==='send' && op.kind==='summary') {
        const {messageId}=enqueue(s,draft.to,'核对结论',op.owner);
        Object.assign(s.mail[messageId],{selected:draft.selected,sentAt:draft.sentAt});
        Object.assign(op,{phase:'done',messageId});
      } else if (action==='fail') op.phase='failed';
      else if (action==='cancel') op.phase='cancelled';
      else throw Error('stale');
    },opId ? {id:opId,request:['settle',id,action]} : undefined);
    if (reply && action!=='fail') this.#drafts.delete(id);
    return reply;
  }
  begin(name, action = 'normal') {
    return this.#change('begin', s=>{
      const b = s.branches[name];
      if (b.active || ((b.stopped || b.paused) && action === 'normal')) return false;
      const continuing = action === 'continue';
      if (continuing ? !b.resume : action === 'drain' ? !b.queue.length : !(b.queue.length || b.next))
        return false;
      const batch = continuing ? [] : b.queue.splice(0);
      for (const id of batch) {
        const m = s.mail[id];
        append(s,b,{kind:'message', text:m.text, sender:m.sender, messageId:id});
        m.state = 'written';
        m.receivedAt = b.tip;
      }
      b.resume = b.stopped = b.paused = b.next = false;
      b.active = randomUUID();
      s.executions[b.active] = {id:b.active, owner:name, input:b.tip, batch};
      return {executionId:b.active};
    });
  }
  bind(id, controller) {
    if (this.#cancelled.has(id) || this.#state.executions[id]?.finished) controller.abort();
    else this.#running.set(id,controller);
  }
  #during(id, kind, apply) {
    return this.#change(kind, s=>{
      const e = s.executions[id];
      if (!e || e.finished || this.#cancelled.has(id)) return false;
      return apply(s,e,s.records[e.record]);
    });
  }
  async response(id, body, calls) {
    const invalidCalls=calls.some(c=>!c.id) || new Set(calls.map(c=>c.id)).size!==calls.length;
    const saved=await this.#during(id,'response',(s,e,r)=>{
      if (r) throw Error('duplicate response');
      e.record = append(s,s.branches[e.owner],{kind:'response',body,calls:structuredClone(calls),invalidCalls});
      return {record:e.record};
    });
    if (saved && invalidCalls) throw Error('invalid_call_ids');
    return saved;
  }
  call(id, call, data) {
    return this.#during(id,'call',(_s,_e,r)=>{
      Object.assign(r.calls.find(c=>c.id === call),data);
    });
  }
  deliver(id, call, to, body) {
    return this.#during(id,'deliver',(s,e,r)=>applyOnce(s,r,call,['deliver',to,body],()=>{
      const result = enqueue(s,to,body,e.owner);
      s.mail[result.messageId].sentAt = s.branches[e.owner].tip;
      return result;
    }));
  }
  replace(name, first, last, mode, self, summary) {
    return this.#change('replace',s=>{
      const b = s.branches[name];
      const e = s.executions[b.active];
      if (e && (!self || self.id !== e.id || e.owner !== name || this.#cancelled.has(e.id)))
        throw Error('busy');
      if (self && !e) throw Error('stale');
      const apply=()=>{
        const nodes = path(s,b.tip), start = nodes.indexOf(first), end = nodes.indexOf(last);
        if (start < 0 || end < start) throw Error('stale');
        const before = b.tip;
        b.tip = s.nodes[first].prev;
        const record = append(s,b,{kind:mode, first,last,...(summary ? {text:summary} : {})});
        for (const old of nodes.slice(end+1)) b.tip = put(s.nodes,{prev:b.tip,record:s.nodes[old].record});
        b.history.push({before, after:b.tip, record, mode});
        return {record,mode};
      };
      return self ? applyOnce(s,s.records[e.record],self.call,
        ['replace',name,first,last,mode,summary],apply) : apply();
    });
  }
  async end(id) {
    const outcome = await this.#during(id,'end',(s,e,r)=>{
      // A committed in-tree effect can be recovered even without its callback.
      if (r?.calls.some(c=>!c.result && !c.effect)) throw Error('incomplete_calls');
      finish(s,e,false);
    });
    this.#running.delete(id);
    return outcome;
  }
  stop(name, failure) {
    const id = this.#state.branches[name].active;
    if (id && this.#state.executions[id].owner === name) {
      this.#cancelled.add(id);
      this.#running.get(id)?.abort();
    }
    return this.#change('stop',s=>{
      const b = s.branches[name];
      if (b.active !== id) throw Error('stale');
      b.stopped = true;
      for (const op of Object.values(s.ops))
        if (op.owner===name && ['running','failed'].includes(op.phase)) op.phase='cancelled';
      const e = s.executions[id];
      if (e?.owner === name) {
        if (failure) e.failure = failure;
        finish(s,e,true);
      }
    }).then(outcome=>{
      if (id && this.#state.executions[id]?.finished) {
        this.#running.delete(id);
        this.#cancelled.delete(id);
      }
      return outcome;
    });
  }
  recover() {
    return this.#change('recover',s=>{
      const pending = Object.values(s.executions).filter(e=>!e.finished);
      const paused = Object.values(s.branches).filter(b=>!b.paused && (b.queue.length || b.next));
      const unfinished = Object.values(s.ops).filter(op=>['running','failed'].includes(op.phase));
      if (!pending.length && !paused.length && !unfinished.length) return false;
      for (const op of unfinished) op.phase='cancelled';
      for (const b of paused) {
        b.paused = true;
        if (b.next) b.resume = true;
        b.next = false;
      }
      for (const e of pending) finish(s,e,true);
    });
  }
}
