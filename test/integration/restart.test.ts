import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createTreesCore, type Turn } from '../../src/core/index.ts'
import { openSessionStore } from '../../src/sqlite/index.ts'

function checkNoJobInputs(entries: { table: string }[]) {
  assert.ok(entries.every((entry) => entry.table !== 'jobs'))
  assert.doesNotMatch(JSON.stringify(entries), /特定的摘要重点/)
}

for (const exit of ['取消', '中断']) {
  test(`发送摘要在生效前${exit}，存储只保留操作凭据，不保留选区、重点和收件人`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'trees-summary-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import {createTreesCore} from './src/core/index.ts'
      import {openSessionStore} from './src/sqlite/index.ts'
      const storage = openSessionStore(process.argv[1])
      const started = Promise.withResolvers()
      const tree = await createTreesCore({
        storage, model: 'demo', sessionId: 'p', initialState: null,
        async execute(io) { await io.respond('原回答') },
        async generate() { started.resolve(); return new Promise(() => {}) }
      })
      const branch = tree.initialBranchId
      await tree.send({to: branch, text: '原问题'})
      await tree.idle()
      const {branchId: to} = await tree.fork({from: {start: branch}})
      const [one] = await tree.history({current: branch})
      await tree.control({
        kind: 'sendSummary', operationId: 's', guard: await tree.guard(branch, 'sendSummary'),
        branch, to, focus: '特定的摘要重点',
        range: {view: one.source, firstSegment: one.segment, lastSegment: one.segment}
      })
      await started.promise
      if (process.argv[2] === '中断') process.exit(73)
      await tree.control({kind: 'cancelJob', branch, jobId: 's', guard: await tree.guard(branch, 'cancelJob', 's')})
      await tree.close()
      storage.close()
    `,
        dir,
        exit,
      ],
      { encoding: 'utf8', timeout: 5000 },
    )
    assert.equal(child.status, exit === '中断' ? 73 : 0, child.stderr)
    const storage = openSessionStore(dir)
    t.after(() => storage.close())
    const saved = storage.load('p')
    assert.ok(saved)
    checkNoJobInputs(saved.entries)
    let calls = 0
    const tree = await createTreesCore({
      storage,
      model: 'demo',
      sessionId: 'p',
      initialState: saved,
      async generate() {
        calls++
        return '不应生成'
      },
    })
    t.after(() => tree.close())
    await tree.idle()
    const op = await tree.operation('s')
    assert.equal(op?.phase, 'cancelled')
    assert.equal(op?.to, undefined)
    assert.equal(calls, 0)
    const [a, b] = (await tree.snapshot()).branches
    assert.deepEqual(
      (await tree.history({ current: a.id })).map((x) => x.text),
      ['原问题', '原回答'],
    )
    assert.deepEqual(await tree.history({ current: b.id }), [])
    const reopened = storage.load('p')
    assert.ok(reopened)
    checkNoJobInputs(reopened.entries)
  })
}

test('子进程写到半组工具后退出，重开不执行，能分别恢复两条分支', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-reopen-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
  import {createTreesCore} from './src/core/index.ts'
  import {openSessionStore} from './src/sqlite/index.ts'
  const storage=openSessionStore(process.argv[1])
  const tree=await createTreesCore({storage,model:'demo',sessionId:'p',initialState:null,async execute(io){
    const record=await io.respond('查到一部分',['a','b','c'].map(id=>({id,name:'write',args:{path:id}})))
    await tree.fork({from:{current:io.branch,record},task:'另一个任务'})
    await tree.send({to:io.branch,text:'排队'})
    await io.startCall('a')
    await io.startCall('b')
    await io.finishCall('b',{state:'done',text:'写入成功'})
    process.exit(73)
  }})
  await tree.send({to:tree.initialBranchId,text:'写三份',operationId:'starting'})
  await tree.idle()
 `,
      dir,
    ],
    { encoding: 'utf8', timeout: 5000 },
  )
  assert.equal(child.status, 73, child.stderr)
  const storage = openSessionStore(dir)
  const turns: Turn[] = []
  const tree = await createTreesCore({
    storage,
    model: 'demo',
    sessionId: 'p',
    initialState: storage.load('p'),
    async execute(io) {
      turns.push(io)
      await io.respond('仅检查')
    },
  })
  t.after(async () => {
    await tree.close()
    storage.close()
  })
  await tree.idle()
  assert.equal(turns.length, 0)
  const [a, b] = (await tree.snapshot()).branches
  assert.deepEqual([a.state, b.state, a.queue.length, b.queue.length], ['idle', 'idle', 1, 1])
  const response = (await tree.history({ current: b.id })).at(-1)
  assert.deepEqual(
    response?.calls?.map((x) => [x.state, x.text]),
    [
      ['unknown', undefined],
      ['done', '写入成功'],
      ['skipped', undefined],
    ],
  )
  assert.equal(response?.interrupted, true)
  await assert.rejects(tree.guard(b.id, 'continue'), /stale_action/)
  await tree.control({ branch: a.id, kind: 'drain', guard: await tree.guard(a.id, 'drain') })
  await tree.idle()
  assert.deepEqual(
    turns.map((io) => io.records.map((x) => x.text)),
    [['写三份', '查到一部分', '排队']],
  )
  await tree.send({ to: b.id, text: '补充' })
  await tree.idle()
  assert.deepEqual(
    turns[1].records.map((x) => x.text),
    ['写三份', '查到一部分', '另一个任务', '补充'],
  )
  assert.equal(turns.length, 2)
})
for (const mode of ['summary', 'omit']) {
  test('替换本次响应后、写回前退出仍能补齐原调用 · ' + mode, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'trees-replacement-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import {createTreesCore} from './src/core/index.ts'
    import {openSessionStore} from './src/sqlite/index.ts'
    const store=openSessionStore(process.argv[1])
    const mode=process.argv[2]
    let generations=0
    const storage={...store,async confirmChange(commit){
      const ack=await store.confirmChange(commit)
      if(commit.events.some(x=>x.table==='replacements')){
        const saved=store.load('p')
        const original=saved.entries.find(x=>x.table==='records'&&x.value.calls)?.value
        if(generations!==(mode==='omit'?0:1))process.exit(76)
        process.exit(original?.calls[0].state==='running'?74:75)
      }
      return ack
    }}
    const tree=await createTreesCore({storage,model:'demo',sessionId:'p',initialState:null,
      async generate(){generations++;return '已核对'},
      async execute(io){
        const record=await io.respond('检查完毕',[{name:'compress_context',id:'swap',args:{selection:{response:'this'},operation:{mode}}}])
        await tree.fork({from:{current:io.branch,record},task:'接手'})
        await io.startCall('swap')
        await io.invoke('swap')
      }
    })
    await tree.send({to:tree.initialBranchId,text:'整理本次答复'})
    await tree.idle()
   `,
        dir,
        mode,
      ],
      { encoding: 'utf8', timeout: 5000 },
    )
    assert.equal(child.status, 74, child.stderr || '未在替换已提交、原调用结果尚未写回时退出')
    const storage = openSessionStore(dir)
    const turns: Turn[] = []
    const tree = await createTreesCore({
      storage,
      model: 'demo',
      sessionId: 'p',
      initialState: storage.load('p'),
      async execute(io) {
        turns.push(io)
        await io.respond('不重复压缩')
      },
    })
    t.after(async () => {
      await tree.close()
      storage.close()
    })
    await tree.idle()
    assert.equal(turns.length, 0)
    const [a, b] = (await tree.snapshot()).branches
    const note = (await tree.history({ current: a.id })).at(-1)
    assert.equal(note?.kind, mode)
    assert.ok(note?.reference)
    const old = (await tree.history({ current: b.id })).at(-1)
    assert.ok(old?.interrupted)
    assert.equal(old.inProgress, undefined)
    assert.equal(old.calls?.length, 1)
    const call = old.calls[0]
    assert.equal(call.state, 'done')
    assert.deepEqual(JSON.parse(call.text ?? '{}'), {
      record: note.id,
      source: note.source,
      mode,
      original: note.reference.source,
    })
    const c = (
      await tree.fork({ from: { source: note.reference.source, record: old.id }, task: '后来复查' })
    ).branchId
    await tree.control({ branch: a.id, kind: 'continue', guard: await tree.guard(a.id, 'continue') })
    await tree.control({ branch: b.id, kind: 'drain', guard: await tree.guard(b.id, 'drain') })
    await tree.idle()
    assert.equal(turns.length, 3)
    assert.equal(turns.find((t) => t.branch === a.id)?.records.at(-1)?.id, note.id)
    for (const id of [b.id, c])
      assert.deepEqual(turns.find((t) => t.branch === id)?.records.find((r) => r.id === old.id)?.calls, [
        call,
      ])
    assert.equal((await tree.replacements(a.id)).length, 1)
  })
}
