// Run with Node.js. Each check loads the workbench model with an isolated session and clock.
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname, 'model.js'), 'utf8');
function simulation(scenario) {
  let now = 0;
  const timers = [];
  class Clock extends Date { static now() { return now; } }
  function advance() {
    timers.sort((a, b) => a.due - b.due);
    const next = timers.shift();
    now = next.due;
    next.fn();
  }
  const ctx = vm.createContext({
    Date: Clock, crypto, structuredClone, URLSearchParams, location: { search: '?example=' + scenario },
    window: { addEventListener() {} }, localStorage: { setItem() {}, getItem() {} },
    navigator: {}, setInterval() {}, clearTimeout() {}, refresh() {}, notify: console.log,
    setTimeout(fn, ms) { timers.push({ fn, due: now + ms }); return timers.length; },
    scenario, assert,
  });
  vm.runInContext(source, ctx);
  return { ctx, advance, timers, time: () => now };
}
for (const scenario of ['older', 'already-live', 'tail', 'send', 'late-compress', 'late-send']) {
  const {ctx, advance, timers, time} = simulation(scenario);
  vm.runInContext(`
    const s = makeSession('检查', db.workspaces[0].id);
    db.sessions.push(s);
    const b = makeBranch(s, '实验', 'm1'), target = makeBranch(s, '接收', 'm1');
    target.state = 'stop';
    const old = segment(s, '旧段', [record(s, 'user', '旧需求')]);
    const tail = segment(s, '新段', [record(s, 'user', '新需求')]);
    b.path = [old, tail];
    b.nextFault = scenario === 'already-live' ? 'tools' : 'before';
    startResponse(s, b, tail, '新答复');
    const chosen = scenario === 'older' ? old : tail;
    const selectedPath = b.path.slice();
    const selected = s.segments[chosen].records.length;
    const selectedTail = [...s.segments[tail].records];
    const selectedPoint = tailPoint(s, selectedPath);
    const sending = scenario.endsWith('send');
  `, ctx);
  if (scenario.startsWith('late-')) advance();
  vm.runInContext(`
    const count = s.segments[chosen].records.length;
    const job = { id: uid('j'), type: sending ? 'summary' : 'compress',
      ids: [chosen], target: target.id, point: tailPoint(s, b.path), path: selectedPath, delay: 6000 };
    runJob(s, b, job, selectedTail);
  `, ctx);
  while (timers.length) {
    advance();
    if (vm.runInContext('!b.pending.length', ctx)) break;
  }
  const result = vm.runInContext(`
    const item = sending ? target.queue[0]
      : s.records[s.segments[b.path[scenario === 'older' ? 0 : 1]].records[0]];
    const ids = item.refs.records || item.refs.ids.flatMap(id => s.segments[id].records);
    const source = item.refs.path.flatMap(id => s.segments[id].records);
    if (sending) {
      assert.deepEqual(s.segments[item.refs.path.at(-1)].records, selectedTail);
      assert.equal(tailPoint(s, item.refs.path), selectedPoint);
      assert.equal(item.sendPoint, job.point);
    }
    if (!sending) {
      const current = b.path.flatMap(id => s.segments[id].records);
      assert.deepEqual(current.filter(id => id !== item.id), source.filter(id => !ids.includes(id)));
      assert.equal(b.active, null);
    }
    ({ selected, confirmed: count, referenced: ids.length, live: ids.some(id => s.records[id].live),
       body: item.body, activeInPath: !!b.active && b.path.some(id=>s.segments[id].records.includes(b.active)) });
  `, ctx);
  assert.equal(scenario.endsWith('send') ? result.selected : result.confirmed, result.referenced);
  assert.equal(result.live, false);
  if (scenario.endsWith('send') || scenario === 'tail') assert.equal(result.body, '新需求。');
  if (scenario === 'older') assert.equal(time(), 13300);
  if (scenario === 'send') assert.equal(time(), 6000);
  if (scenario === 'send') assert.ok(result.activeInPath);
}
// A tool-only response may be the sole record selected for self-compression.
vm.runInContext(`
  const s = makeSession('自压缩', db.workspaces[0].id);
  const b = makeBranch(s, '复核', 'm1');
  const question = record(s, 'user', '选区外的要求');
  const call = record(s, 'agent', '', {tools:[compressionTool(false)], selfCompression:{replaced:false}});
  b.path = [segment(s, '选区外的段名', [question, call])];
  replaceResponse(s, b, s.records[call]);
  const summary = s.records[s.segments[b.path.at(-1)].records[0]];
  assert.deepEqual(summary.refs.records, [call]);
  assert.doesNotMatch(summary.body, /选区外/);
`, simulation('self').ctx);
console.log('selection: manual compression, self-compression and summary messages OK');

// The same planner used by the workbench, with independent net input budgets.
const {ctx, advance} = simulation('automatic');
ctx.advance = advance;
vm.runInContext(`
  const s = makeSession('容量', db.workspaces[0].id);
  db.sessions.push(s);
  const limits = {task:1000, summary:1000};
  demoLimits = () => limits;
  function item(n, role = 'agent', tools) {
    const size = n - demoUnits({body:'', tools});
    return record(s, role, '文'.repeat(size), {tools});
  }
  function branch(...records) {
    const b = makeBranch(s, '一次长排查', 'm1');
    b.path = [segment(s,'排查', records)];
    return b;
  }
  for (const task of [1000,2000]) for (const summary of [1000,2000]) {
    const threshold = Math.min(task,summary) * 0.9;
    for (const n of [threshold - 1, threshold, threshold + 1]) {
      const plan = autoPlan(s, branch(item(n)), {task,summary});
      assert.equal(Boolean(plan), n >= threshold);
      assert.ok(!plan?.error);
    }
  }
  assert.match(autoPlan(s,branch(item(1001)),{task:2000,summary:1000}).error,/摘要容量/);
  assert.equal(autoPlan(s,branch(item(1100)),{task:1000,summary:2000}).endCount,1);
  const projected = branch(item(400),item(420));
  projected.queue.push(newDraftMessage('新'.repeat(228)));
  // 820 can still be summarized. Waiting until the 240 units are written would be too late.
  assert.equal(autoPlan(s,projected,{task:2000,summary:1000}).endCount,2);
  assert.equal(autoPlan(s,projected,{task:null,summary:1000}).endCount,2);
  assert.equal(autoPlan(s,projected,{task:2000,summary:null}),undefined);
  assert.equal(autoPlan(s,projected,{task:null,summary:null}),undefined);
  assert.equal(autoPlan(s,branch(item(960,'summary'))),undefined);
  assert.equal(autoPlan(s,branch(item(950,'user'))),undefined);
  const only = branch(item(950,'branch'));
  only.queue.push(newDraftMessage('新'.repeat(60)));
  assert.match(autoPlan(s,only).error,/没有可压缩/);
  const tools = [{name:'读取',input:'a',result:'1'}, {name:'读取',input:'b',result:'2'}];
  const records = [item(45,'user'),item(240,'agent',tools),item(610,'agent',tools)];
  const b = branch(...records);
  // Only the earlier pair has been used by this branch. Even a much larger
  // queue must not force the most recent results into the summary.
  b.usedToolRecords = [records[1]];
  b.queue.push(newDraftMessage('新'.repeat(230)));
  assert.equal(autoPlan(s,b).endCount,2);
  b.queue.pop();
  enqueue(s,b,newDraftMessage('继续'));
  assert.equal(b.pending[0].endCount,2);
  advance();
  const first = s.records[s.segments[b.path[0]].records[0]];
  assert.deepEqual(first.refs.records,records.slice(0,2));
  assert.deepEqual(s.segments[b.path[1]].records,records.slice(2));
  assert.deepEqual(s.records[records[1]].tools,tools);
  assert.deepEqual(s.records[b.active].requestView.items.slice(0,2),[first.id,records[2]]);
  advance();
  assert.equal(b.state,'idle');

  // Only the initiator got a normal answer to a request containing the results.
  // A fork, and a request interrupted before the answer, do not count.
  const child = makeBranch(s, '复核', 'm1', {branch:b.id, path:[...b.path], point:tailPoint(s,b.path)});
  const before = [...child.path];
  child.queue.push(newDraftMessage('长'.repeat(390)));
  assert.match(autoPlan(s,child).error,/没有可压缩/);
  assert.ok(autoPlan(s,b,{task:710,summary:1000})?.ids.includes(b.path[1]));
  child.queue.pop();
  enqueue(s,child,newDraftMessage('试读'));
  stopBranch(s,child);
  advance();
  assert.deepEqual(child.path.slice(0,-1),before);
  assert.match(autoPlan(s,child,{task:610,summary:1000}).error,/没有可压缩/);
  continueBranch(s,child);
  advance();
  assert.ok(autoPlan(s,child,{task:610,summary:1000})?.ids.includes(before[1]));

  // Continue uses only interrupted work. Waiting input gets its own check later.
  const again = branch(item(710),item(200,'user'));
  again.state = 'stop';
  again.resume = true;
  again.queue.push(newDraftMessage('后'.repeat(1050)));
  continueBranch(s,again);
  advance();
  assert.equal(again.versions.length,1);
  assert.equal(again.queue.length,1);
  assert.equal(s.records[again.active].requestView.items.length,2);
  advance();
  assert.equal(again.state,'stop');
  assert.equal(again.queue.length,1);
  assert.match(again.fault,/排队消息本身/);

  for (const generate of [() => {throw Error('failed')}, () => ' ', () => '字'.repeat(950)]) {
    const changed = branch(item(900));
    const path = [...changed.path];
    summarize = generate;
    enqueue(s,changed,newDraftMessage('保留'));
    advance();
    assert.equal(changed.state,'stop');
    assert.deepEqual(changed.path,path);
    assert.equal(changed.versions.length,0);
    assert.equal(changed.pending.length,0);
    assert.equal(changed.queue.length,1);
    assert.equal(changed.active,null);
  }
`,ctx);
console.log('automatic: margins, asymmetric limits, full records, continue, failure and no savings OK');

// A saved page, the material available for continuation, and a branch's next input are independent.
const logs = simulation('tool-results');
logs.ctx.advance = logs.advance;
vm.runInContext(`
  const s = db.sessions[0], [a,b] = s.branches;
  const r = s.records[s.segments[a.path[0]].records[1]], key = resultKey(r,0);
  const raw = JSON.stringify(r.tools);
  const limits = {task:7360,summary:7360};
  demoLimits = () => limits;
  b.nextFault = '连接失败';
  enqueue(s,b,newDraftMessage('首次使用'));
  assert.equal(b.state,'stop');
  omitUsedResults(s,b);
  assert.equal(b.omitted.length,0);
  continueBranch(s,b);
  while (b.pending.length) advance();
  assert.equal(s.records[b.active].requestView.omitted.length,0);
  advance();
  omitUsedResults(s,b);
  assert.deepEqual(b.omitted,[key]);
  assert.equal(a.omitted.length,0);

  // The original page would exceed the summary budget. The hint fits, but
  // counting the removed raw bytes would wrongly stop the range at the log.
  const longTask = makeBranch(s,'继续排查','m1',{branch:a.id,path:[...a.path]});
  longTask.usedToolRecords = [r.id];
  const analysis = segment(s,'后续',[record(s,'agent','诊断'.repeat(3230))]);
  longTask.path.push(analysis);
  enqueue(s,longTask,newDraftMessage('继续'));
  assert.deepEqual(longTask.omitted,[key]);
  assert.equal(longTask.pending[0].ids.at(-1),analysis);
  advance();
  const summary = s.records[s.segments[longTask.path[0]].records[0]];
  assert.ok(summary.automatic);
  assert.deepEqual(summary.refs.omitted,[key]);
  assert.equal(longTask.omitted.length,0);
  advance();

  const other = makeBranch(s,'边界','m1');
  const tool = result => ({name:'读取文件',input:'配置',result,status:'已完成'});
  const data = '长'.repeat(2800);
  const id = record(s,'agent','记录正文',{tools:[
    tool(data),tool('3'),{...tool(data),status:'失败'}, {...tool(data),name:'发送分支消息'},
    {...tool(data),status:'结果未知'},
  ]});
  other.path = [segment(s,'多项结果',[id])];
  other.usedToolRecords = [id];
  omitUsedResults(s,other);
  assert.deepEqual(other.omitted,[resultKey(s.records[id],0)]);

  function read(branch,rid,line) {
    enqueue(s,branch,newDraftMessage('请续读记录 ' + rid + ' 的结果 1，第 ' + line + ' 行起。'));
    const response = s.records[branch.active];
    advance();
    return response;
  }
  omitUsedResults(s,a);
  limits.task = limits.summary = 1400;
  const next = read(a,r.id,101);
  const partial = next.tools[0];
  assert.equal(partial.page.start,101);
  assert.ok(partial.page.end > 101 && partial.page.end < 160);
  assert.ok(a.path.flatMap(id => s.segments[id].records).reduce((n,id) =>
    n + demoUnits(s.records[id],a.omitted),0) <= limits.task);
  limits.task = limits.summary = 7360;
  const rest = read(a,next.id,partial.page.end+1).tools[0];
  assert.equal(rest.page.end,160);
  assert.equal(partial.result + '\\n' + rest.result,s.remaining[key].lines.join('\\n'));
  const more = '请续读记录 ' + r.id + ' 的结果 1，第 101 行起。';
  const line = '请回查记录 ' + r.id + ' 的结果 1，第 30 行。';
  // The interruption itself pushes this unprocessed batch past the 90% threshold.
  const paused = makeBranch(s,'中断后继续','m1');
  paused.queue = [line,'背景'.repeat(3275)].map(text => newDraftMessage(text));
  processQueue(s,paused);
  stopBranch(s,paused);
  continueBranch(s,paused);
  while (paused.pending.length || paused.active) advance();
  const resumed = s.records[s.segments[paused.path.at(-1)].records.at(-1)];
  assert.match(resumed.tools?.[0].result || '',/030 .*E104/);

  function batch(size,...requests) {
    limits.task = limits.summary = size;
    const br = makeBranch(s,'同批读取','m1');
    br.queue = requests.map(text => newDraftMessage(text));
    processQueue(s,br);
    const response = s.records[br.active];
    advance();
    assert.ok(br.path.flatMap(k => s.segments[k].records)
      .reduce((n,id) => n + demoUnits(s.records[id],br.omitted),0) <= size);
    return response;
  }
  for (const pair of [[more,line],[line,more]]) {
    const response = batch(1000,...pair);
    assert.match(response.tools[pair.indexOf(line)].result,/030 .*E104/);
    const page = response.tools[pair.indexOf(more)].page;
    assert.ok(page.start === 101 && page.end < 160);
  }
  const twice = batch(530,more,more);
  assert.deepEqual(twice.tools.map(t=>t.status),['已完成','未返回']);
  assert.match(twice.body,/^已续读[^\\n]+\\n空间不足/);
  for (const size of [260,150]) {
    limits.task = limits.summary = size;
    const narrow = makeBranch(s,'读不下','m1');
    const empty = read(narrow,r.id,101).tools[0];
    assert.equal(empty.status,'未返回');
    assert.match(empty.result,/空间不足.*第 101 行续读/);
    assert.equal(empty.page,undefined);
    assert.equal(narrow.state,size === 260 ? 'idle' : 'stop');
    if (narrow.state === 'stop') assert.match(narrow.fault,/第 101 行/);
  }
  assert.match(readSavedLines(s,{rid:r.id,index:0,more:true,line:101}).result,/^101 /);
  delete s.remaining;
  const ask = {rid:r.id,index:0,more:true,line:101};
  assert.match(readSavedLines(s,ask).result,/续读材料已不可用/);
  assert.match(readSavedLines(s,{...ask,more:false,line:30}).result,/E104/);
  assert.equal(JSON.stringify(r.tools),raw);
`,logs.ctx);
console.log('tool results: use before omission, per-result scope, bounded continuation and retained originals OK');

// Repeated compression must leave room for more than just one tiny message.
const long = simulation('repeated');
const branch = vm.runInContext(`
  const s = db.sessions[0], b = s.branches.find(x => x.name === '前端实现');
  demoLimits = () => ({ task:640, summary:640 });
  b;
`, long.ctx);
for (let i = 1; i <= 60; i++) {
  const previous = branch.versions.length;
  long.ctx.message = '请继续复核 ' + i;
  vm.runInContext('enqueue(s,b,newDraftMessage(message))', long.ctx);
  for (let j = 0; j < 2 && long.timers.length; j++) long.advance();
  assert.equal(long.timers.length,0);
  assert.equal(branch.state,'idle');
  assert.equal(branch.queue.length,0);
  assert.ok(branch.versions.length - previous <= 1);
  vm.runInContext(`
    assert.equal(s.records[s.segments[b.path.at(-1)].records[0]].body,message);
  `, long.ctx);
}
assert.ok(branch.versions.length > 1 && branch.versions.length < 30);
console.log('60 requests, automatic summaries:',branch.versions.length);
