// Executable design for the approved over-capacity exception. Synthetic input units.
// Run: node docs/verification/queue.mjs [path/to/prototype/model.js]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function preview({queue, capacity, revision}) {
  if (!Number.isFinite(capacity)) return {kind: 'unknown'};
  const ids = [];
  let remaining = capacity;
  for (const m of queue) {
    if (m.units > remaining) break;
    ids.push(m.id);
    remaining -= m.units;
  }
  if (ids.length === queue.length) return {kind: 'all', ids, revision};
  if (ids.length) return {kind: 'prefix', ids, revision};
  return {kind: queue[0].actor === 'Agent' ? 'reference' : 'cancel', ids: [queue[0].id], revision};
}

// Confirmation of a preview never authorizes an arbitrary list of IDs.
// historyFits represents the separate check after ordinary context management.
function commit(s, choice, historyFits) {
  if (choice.kind === 'unknown' || !s.queue.length) return 'blocked';
  if (choice.revision !== s.revision) return 'stale';
  assert.deepEqual(choice, preview(s));
  const write = ['all', 'prefix', 'reference'].includes(choice.kind);
  if (write && !historyFits) return 'blocked';
  for (const id of choice.ids) {
    assert.equal(s.queue.shift().id, id);
    assert.ok(!s.receipts[id]);
    s.receipts[id] = write ? {kind: 'written', reference: choice.kind === 'reference', position: s.path.push(id)} : {kind: choice.kind};
  }
  s.revision++;
  return write ? 'written' : 'paused';
}

function check(queue, capacity) {
  const s = {queue: [...queue], capacity, revision: 1, path: [], receipts: {}};
  let confirmations = 0;
  while (s.queue.length) {
    const choice = preview(s);
    const before = structuredClone(s);
    const first = s.queue[0];
    const sum = s.queue.reduce((n, m) => n + m.units, 0);
    if (sum <= capacity) assert.equal(choice.kind, 'all');
    else if (first.units > capacity) assert.equal(choice.kind, first.actor === 'Agent' ? 'reference' : 'cancel');
    else assert.equal(choice.kind, 'prefix');
    if (choice.kind !== 'cancel') {
      assert.equal(commit(s, choice, false), 'blocked');
      assert.deepEqual(s, before);
    }
    assert.equal(commit({...s, revision: s.revision + 1}, choice, true), 'stale');
    commit(s, choice, true);
    const saved = structuredClone(s);
    assert.ok(['stale', 'blocked'].includes(commit(s, choice, true)));
    assert.deepEqual(s, saved);
    assert.ok(++confirmations <= queue.length);
  }
  assert.deepEqual(s.path, queue.filter(m => m.units <= capacity || m.actor === 'Agent').map(m => m.id));
  assert.equal(Object.keys(s.receipts).length, queue.length);
  for (const m of queue) {
    const r = s.receipts[m.id];
    if (m.units > capacity && m.actor === 'user') assert.ok(!('position' in r));
    else {
      assert.equal(s.path[r.position - 1], m.id);
      assert.equal(r.reference, m.units > capacity);
    }
  }
}

let cases = 0;
function enumerate(queue) {
  if (queue.length) {
    for (const capacity of [1, 2, 3, 4]) {
      check(queue, capacity);
      cases++;
    }
  }
  if (queue.length < 4) {
    for (const actor of ['Agent', 'user']) for (const units of [1, 2, 3, 5])
      enumerate([...queue, {actor, units, id: 'm' + queue.length}]);
  }
}
enumerate([]);
assert.equal(preview({queue: [], capacity: null}).kind, 'unknown');
console.log('PASS v0.35 rules:', cases, 'queues with explicit confirmations and sufficient history space');

// Optional control on an unmodified prototype. This is the v0.34 dead end, not the proposed behavior.
if (process.argv[2]) {
  const context = vm.createContext({
    crypto, structuredClone, URLSearchParams, location: {search: '?example=auto-compress'},
    window: {addEventListener() {}}, navigator: {}, localStorage: {getItem() {}, setItem() {}},
    setTimeout() {}, clearTimeout() {}, setInterval() {}, refresh() {}, notify() {},
  });
  vm.runInContext(readFileSync(process.argv[2], 'utf8'), context);
  const result = vm.runInContext(`
    const s = makeSession('queue', db.workspaces[0].id);
    db.sessions.push(s);
    const b = makeBranch(s, 'B', 'm1');
    stopBranch(s, b);
    for (const name of ['A', 'C', 'D']) {
      const a = makeBranch(s, name, 'm1');
      const action = {type:'send', target:b.id, body:'字'.repeat(440)};
      completeExampleActions(s, {example:{source:a.id, point:tailPoint(s,a.path), actions:[action]}});
    }
    ['m1', 'm2'].map(model => {
      b.model = model;
      b.state = 'idle';
      b.queuePaused = b.resume = false;
      processQueue(s, b);
      return [demoLimits(b).task, b.queue.reduce((n,q)=>n+demoUnits(q),0), b.state,
        b.queue.length, b.queue.filter(q=>q.actor==='用户').length, b.path.length];
    })
  `, context);
  assert.deepEqual(structuredClone(result), [[640,1356,'stop',3,0,0],[1280,1356,'stop',3,0,0]]);
  console.log('REPRODUCED v0.34 prototype:', result);
}
