// The design lab's public operations. No provider, SQLite, browser or workspace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TrialTree } from './lab/tree.mjs';
import { turn, runReady } from './lab/turn.mjs';
import { selectModel } from './lab/settings.mjs';

test('项目未指定模型才继承用户设置，显式错误不回退，凭据不进入选择结果', () => {
  const global={model:'base',key:'demo-token'};
  const choose=project=>selectModel({global,project},['base','other']);
  assert.deepEqual(choose({}),{name:'base',source:'global'});
  assert.deepEqual(choose({model:'other'}),{name:'other',source:'project'});
  for (const model of [null,'','invalid']) assert.throws(()=>choose({model}),/model_not_approved/);
  assert.throws(()=>choose({model:'base',baseUrl:'https://invalid.example'}),/connection_not_approved/);
});

test('同一次摘要发送只重排选区字段，生成中和完成后都返回原凭据', async () => {
  const tree=new TrialTree();
  await tree.send('A','约定');
  const {executionId}=await tree.begin('A');
  const first=tree.snapshot().branches.A.tip;
  await tree.response(executionId,'核对结果',[]);
  await tree.end(executionId);
  const last=tree.snapshot().branches.A.tip, tip=last;
  await tree.fork('A','B');
  const submit=(selected,id='first')=>tree.prepare('summary','A','B',selected,id);
  const initial=await submit({tip,first,last});
  async function replay() {
    const before=tree.snapshot();
    for (const selected of [{tip,first,last},{tip,last,first},{first,tip,last},
      {first,last,tip},{last,tip,first},{last,first,tip}])
      assert.deepEqual(await submit(selected),initial);
    await assert.rejects(submit({tip,first:last,last}),/id_conflict/);
    assert.deepEqual(tree.snapshot(),before);
  }
  await replay();
  await tree.settle('first','send');
  await replay();
  assert.equal(tree.snapshot().branches.B.queue.length,1);
  await submit({tip,first,last},'another');
  await tree.settle('another','send');
  assert.equal(new Set(tree.snapshot().branches.B.queue).size,2);
});

test('共享检索只启动一次，停止等待分支不能取消检索，恢复后两边沿用同一份结果', async t => {
  const tree=new TrialTree();
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  const incoming=[];
  const runner=runReady(tree,async io=>{
    incoming.push([io.branch,io.records]);
    if (incoming.length===1) {
      await io.respond('检索',[{id:'q',name:'search',args:{}}]);
      await io.startCall('q');
      entered.resolve(io.signal);
      await release.promise;
      await io.finishCall('q',{text:'样本 57'});
    } else await io.respond('已处理');
  });
  t.after(()=>{release.resolve();runner.close();});
  await tree.send('A','查论文');
  const signal=await entered.promise;
  const task=await tree.fork('A','B','复核');
  await tree.fork('A','C');
  await tree.stop('B');
  await tree.drain('B');
  assert.equal(signal.aborted,false);
  assert.equal(tree.snapshot().mail[task.messageId].state,'queued');
  assert.equal(incoming.length,1);
  release.resolve();
  await runner.idle();
  assert.deepEqual(incoming.map(([branch])=>branch).sort(),['A','A','B']);
  const shared=incoming.slice(1).map(([,records])=>records.find(r=>r.kind==='response'));
  assert.equal(shared[0].id,shared[1].id);
  for (const record of shared) assert.equal(record.calls[0].result.text,'样本 57');
  assert.equal(tree.snapshot().mail[task.messageId].state,'written');
});

test('停止发起分支后能先恢复工作，无须等外部工具返回，迟到结果不能覆盖新工作', async t => {
  const tree=new TrialTree(), entered=Promise.withResolvers(), release=Promise.withResolvers();
  const late=Promise.withResolvers();
  const incoming=[];
  const runner=runReady(tree,async io=>{
    incoming.push(io.records);
    if (incoming.length===1) {
      await io.respond('开始',[{id:'write',name:'save',args:{}}]);
      await io.startCall('write');
      entered.resolve(io.signal);
      await release.promise;
      try { late.resolve(await io.finishCall('write',{text:'过时的结果'})); }
      catch (e) { late.reject(e); }
    } else await io.respond('已核实');
  });
  t.after(()=>{release.resolve();runner.close();});
  await tree.send('A','先保存');
  const signal=await entered.promise;
  const next=await tree.send('A','只核实，不重复保存');
  await tree.stop('A');
  assert.equal(signal.aborted,true);
  await tree.drain('A');
  await runner.idle();
  assert.equal(incoming.length,2);
  assert.equal(incoming[1].find(r=>r.kind==='response').calls[0].status,'unknown');
  assert.equal(incoming[1].at(-1).messageId,next.messageId);
  const completed=tree.snapshot();
  release.resolve();
  assert.equal(await late.promise,false);
  assert.deepEqual(tree.snapshot(),completed);
});

test('登记执行的回执缺失时不发布、不调用，按原变更核实后只处理一次', async () => {
  const checking=Promise.withResolvers(), confirm=Promise.withResolvers();
  let saved, changeId;
  const store={
    load:()=>structuredClone(saved),
    commit(change) {
      saved=structuredClone(change.state);
      if (change.kind!=='begin') return 'committed';
      changeId=change.id;
      // The host saved the registration but supplied no usable acknowledgement.
      return undefined;
    },
    async resolve(id) {
      checking.resolve(id);
      return confirm.promise;
    },
  };
  const tree=new TrialTree(store);
  const message=await tree.send('A','查明原委','same');
  const queued=tree.snapshot(), inputs=[], versions=[];
  tree.changes.on('version',v=>versions.push(v));
  const pending=turn(tree,'A',async io=>{
    inputs.push(io.records.map(r=>r.text));
    await io.respond('查明');
  });
  const id=await Promise.race([checking.promise,pending.then(()=>assert.fail('提前启动'))]);
  assert.ok(id && id===changeId);
  assert.deepEqual(tree.snapshot(),queued);
  assert.deepEqual(versions,[]);
  assert.deepEqual(inputs,[]);
  confirm.resolve('committed');
  await pending;
  assert.deepEqual(inputs,[['查明原委']]);
  assert.equal(versions[0],queued.version+1);
  const received=tree.snapshot().mail[message.messageId].receivedAt;
  const reopened=new TrialTree(store);
  await reopened.recover();
  assert.deepEqual(await reopened.send('A','查明原委','same'),message);
  assert.ok(received && reopened.snapshot().mail[message.messageId].receivedAt===received);
  assert.equal(await reopened.begin('A'),false);
});

test('宿主核对仍不可用时保留上次确认版本，拒绝后续写入', async () => {
  const tree=new TrialTree({
    load:()=>undefined,
    commit:({kind})=>kind==='fork'?'unknown':'committed',
    resolve:async()=>{throw Error('offline');},
  });
  await tree.send('A','检查后再交代任务');
  const before=tree.snapshot();
  await assert.rejects(tree.fork('A','B','复核'),/storage_unknown/);
  await assert.rejects(tree.send('A','不能抢先写入'),/storage_unknown/);
  assert.deepEqual(tree.snapshot(),before);
});

test('执行器提前结束时区分已知、未知和未启动的工具，不能自动进入下一轮', async () => {
  const tree=new TrialTree();
  await tree.send('A','读取、写入并通知');
  await assert.rejects(turn(tree,'A',async io=>{
    await io.respond('', ['read','write','notify'].map(id=>({id,name:id,args:{}})));
    await io.startCall('read');
    await io.finishCall('read',{text:'初稿'});
    await io.startCall('write');
    // The adapter exits with one tool still outstanding and another not yet started.
  }),/incomplete_calls/);
  const s=tree.snapshot();
  assert.equal(s.branches.A.stopped,true);
  assert.equal(await tree.begin('A'),false);
  const continued=await turn(tree,'A',async io=>{
    const last=io.records.at(-1);
    assert.equal(last.interrupted,true);
    assert.deepEqual(last.calls.map(c=>c.status),['ok','unknown','not-run']);
    assert.equal(last.calls[0].result.text,'初稿');
    await io.respond('先核实写入情况');
  },'continue');
  assert.ok(continued.applied);
});

test('三段历史的每个连续选区都只改变 A，后缀保留记录，B 和首次接收位置不变', async () => {
  for (const mode of ['summary','omit']) {
    for (let start=0;start<3;start++) for (let end=start;end<3;end++) {
      const tree=new TrialTree(), pairs=[], original=[];
      for (let i=0;i<3;i++) {
        const {messageId}=await tree.send('A','问题 '+i);
        await turn(tree,'A',async io=>{await io.respond('回答 '+i);});
        const s=tree.snapshot(), first=s.mail[messageId].receivedAt, last=s.branches.A.tip;
        pairs.push({first,last});
        original.push(s.nodes[first].record,s.nodes[last].record);
      }
      await tree.fork('A','B');
      const before=tree.snapshot();
      const first=pairs[start].first, last=pairs[end].last;
      const {record}=await tree.replace('A',first,last,mode,undefined,mode==='summary'?'摘要':undefined);
      const after=tree.snapshot(), replacement=after.records[record];
      assert.deepEqual([replacement.kind,replacement.first,replacement.last],[mode,first,last]);
      assert.deepEqual(after.branches.B,before.branches.B);
      assert.deepEqual(after.mail,before.mail);
      assert.equal(after.branches.A.history[0].before,before.branches.A.tip);
      // Derive the expected sequence by editing a flat list, independently of predecessor traversal.
      const expected=original.slice();
      expected.splice(start*2,(end-start+1)*2,record);
      for (const [branch,ids] of [['A',expected],['B',original]]) {
        await tree.send(branch,'复查');
        const checked=await turn(tree,branch,async io=>{
          assert.deepEqual(io.records.slice(0,-1).map(r=>r.id),ids,mode+' '+start+'..'+end+' '+branch);
          await io.respond('已复查');
        });
        assert.ok(checked.applied);
      }
    }
  }
});
