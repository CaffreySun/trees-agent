import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createTreesCore, type Rows, type Turn } from '../../src/core/index.ts'
import { createPi } from '../../src/pi/index.ts'
import { openSessionStore } from '../../src/sqlite/index.ts'
import { capture, fixture, frames } from '../support/completions.ts'

test('会话只用发送时的技能正文重开，缺失、错配或多余的正文均拒绝恢复', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-skill-snapshot-'))
  const storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const options = { storage, model: 'demo', sessionId: 'skills' }
  const selected = { review: '核对金额' }
  const first = await createTreesCore({ ...options, initialState: null, selectSkills: () => selected })
  const to = first.initialBranchId
  const sent = await first.send({ to, text: '复核', skills: ['review'] })
  selected.review = '核对日期'
  await first.close()
  const initialState = storage.load(options.sessionId)
  assert.ok(initialState)
  const saved = initialState.entries.find((row) => row.table === 'deliveries')
  assert.ok(saved && 'skillBodies' in saved.value)
  assert.deepEqual(saved.value.skillBodies, { review: '核对金额' })
  const reopened = await createTreesCore({ ...options, initialState })
  assert.deepEqual((await reopened.delivery(sent.messageId)).skills, ['review'])
  await reopened.close()
  const invalid: Array<Record<string, string> | undefined> = [
    undefined,
    {},
    { other: '内容' },
    { review: '内容', extra: '多余' },
  ]
  for (const bodies of invalid) {
    saved.value.skillBodies = bodies
    await assert.rejects(createTreesCore({ ...options, initialState }), { code: 'corrupt_skill' })
  }
})

test('重开会话后按原工具名和参数接续，不重做分叉或投递', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-calls-'))
  const storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const options = { storage, model: 'test', sessionId: 'tools' }
  const calls = [
    { id: 'list', name: 'list_trees_branches', args: {} },
    { id: 'fork', name: 'fork_trees_branch', args: { from: { response: 'this' } } },
    { id: 'send', name: 'send_to_trees_branch', args: { to: 'other', message: { text: '请核对' } } },
  ]
  const old = await createTreesCore({
    ...options,
    initialState: null,
    async execute(io) {
      if (io.records.length > 1) return void (await io.respond('已处理'))
      await io.respond('', calls)
      for (const { id } of calls) {
        await io.startCall(id)
        await io.finishCall(id, { state: 'done', text: '旧回执 ' + id })
      }
    },
  })
  const to = old.initialBranchId
  await old.send({ to, text: '分叉后发送' })
  await old.idle()
  const before = await old.history({ current: to })
  await old.close()
  const f = capture(() => frames('接着讨论'))
  const tree = await createTreesCore({
    ...options,
    initialState: storage.load(options.sessionId),
    ...createPi({ connection: () => fixture, fetch: f.fetch }),
  })
  t.after(() => tree.close())
  await tree.send({ to, text: '继续' })
  await tree.idle()
  assert.equal(f.packets.length, 1)
  const wire = f.packets[0].messages.find((m) => m.tool_calls)?.tool_calls
  assert.deepEqual(
    wire?.map((c) => ({ name: c.function.name, args: JSON.parse(c.function.arguments) })),
    calls.map(({ name, args }) => ({ name, args })),
  )
  assert.deepEqual(
    f.packets[0].messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id),
    calls.map((c) => c.id),
  )
  assert.deepEqual(await tree.history({ source: before[0].source }), before)
  const { branches, relations } = await tree.snapshot()
  assert.equal(branches.length, 1)
  assert.equal(relations.length, 0)
})

test('额度用尽后重开保留停止原因、队列和续做位置，补充额度不自动执行', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-paused-budget-'))
  const storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const sessionId = 'paused'
  let runs = 0
  const options = {
    model: 'test',
    sessionId,
    storage,
    async execute(io: Turn) {
      if (runs++ > 0) return void (await io.respond('已恢复'))
      await io.respond('', [{ id: 'out', name: 'read', args: {} }])
      await io.startCall('out')
      await io.finishCall('out', { state: 'done', text: '已读' })
    },
  }
  const old = await createTreesCore({ ...options, initialState: null, maxCalls: 1 })
  const to = old.initialBranchId
  await old.send({ to, text: '旧工作' })
  await old.idle()
  const queued = await old.send({ to, text: '新要求' })
  const {
    branches: [first],
    allowance,
  } = await old.snapshot()
  assert.ok(allowance)
  assert.equal(allowance.used, 1)
  assert.equal(first.stopped, 'call_limit')
  assert.ok(first.next)
  await old.close()
  const initialState = storage.load(sessionId)
  assert.ok(initialState)
  const broken = structuredClone(initialState)
  const owner = broken.entries.find((row) => row.table === 'branches' && row.key === to)
    ?.value as Rows['branches']
  owner.next = 'missing'
  await assert.rejects(createTreesCore({ ...options, initialState: broken }), {
    code: 'corrupt_execution',
  })
  assert.deepEqual(storage.load(sessionId), initialState)
  const tree = await createTreesCore({ ...options, initialState })
  await tree.idle()
  const s = await tree.snapshot()
  assert.deepEqual(s.allowance, allowance)
  assert.equal(s.branches[0].stopped, 'call_limit')
  assert.equal(s.branches[0].next, first.next)
  assert.equal(s.branches[0].paused, true)
  assert.equal(runs, 1)
  await tree.grant(allowance.guard)
  await assert.rejects(tree.grant(allowance.guard), /stale_action/)
  await tree.idle()
  assert.equal(runs, 1)
  assert.equal((await tree.delivery(queued.messageId)).state, 'queued')
  await tree.control({ branch: to, kind: 'drain', guard: await tree.guard(to, 'drain') })
  await tree.idle()
  assert.equal(runs, 2)
  assert.equal((await tree.delivery(queued.messageId)).state, 'written')
  await tree.close()
  const reopened = await createTreesCore({ ...options, initialState: storage.load(sessionId) })
  assert.equal((await reopened.snapshot()).allowance?.used, 1)
  await reopened.close()
})

test('未设额度的会话可在重开时设置上限，随后按已保存的上限和用量执行', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-opt-in-'))
  const storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const options = { sessionId: 'budget', model: 'test', storage }
  const first = await createTreesCore({ ...options, initialState: null })
  assert.equal((await first.snapshot()).allowance, undefined)
  await first.close()
  const limited = await createTreesCore({
    ...options,
    initialState: storage.load('budget'),
    maxCalls: 64,
    async execute(io) {
      await io.respond('完成')
    },
  })
  await limited.send({ to: limited.initialBranchId, text: '一次调用' })
  await limited.idle()
  const quota = (await limited.snapshot()).allowance
  assert.ok(quota)
  assert.deepEqual(quota, { limit: 64, used: 1, guard: quota.guard })
  await limited.close()
  const next = await createTreesCore({ ...options, initialState: storage.load('budget'), maxCalls: 2 })
  assert.deepEqual((await next.snapshot()).allowance, quota)
  await next.close()
})

test('SQLite 独占写入，重开后队列、原操作和版本保持一致', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-store-'))
  let storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.throws(() => openSessionStore(dir), /session_busy/)
  const sessionId = 'research'
  const open = () =>
    createTreesCore({ sessionId, initialState: storage.load(sessionId), storage, model: 'demo' })
  const a = await open()
  const msg = { to: a.initialBranchId, text: '保存后再查', operationId: 'once' }
  const sent = await a.send(msg)
  const state = await a.snapshot()
  await a.close()
  storage.close()
  storage = openSessionStore(dir)
  const b = await open()
  assert.deepEqual(await b.snapshot(), state)
  assert.deepEqual(await b.send(msg), sent)
  assert.equal((await b.snapshot()).version, state.version)
  assert.throws(() => storage.load('unknown-session'), /incompatible/)
  await assert.rejects(createTreesCore({ storage, model: 'demo', sessionId }), /invalid_storage/)
  await b.close()
})

test('省略早期段后两份前文可分别分叉，重开仍可按旧出处复查，投递首次位置固定', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-history-'))
  let storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { force: true, recursive: true })
  })
  const open = () =>
    createTreesCore({
      storage,
      model: 'test',
      sessionId: 'case',
      initialState: storage.load('case'),
      async execute(io) {
        await io.respond('回应')
      },
    })
  const a = await open(),
    branch = a.initialBranchId
  await a.send({ to: branch, text: '旧假设' })
  await a.idle()
  const next = await a.send({ to: branch, text: '保留结论' })
  await a.idle()
  const before = await a.history({ current: branch }),
    received = await a.delivery(next.messageId)
  const range = {
    view: before[0].source,
    firstSegment: before[0].segment,
    lastSegment: before[0].segment,
  }
  const cmd = {
    kind: 'replace',
    branch,
    mode: 'omit',
    range,
    operationId: 'omit',
    guard: await a.guard(branch, 'replace'),
  } as const
  const receipt = await a.control(cmd)
  await a.idle()
  const current = await a.history({ current: branch })
  assert.deepEqual(
    current.map((r) => r.kind),
    ['omit', 'message', 'response'],
  )
  assert.equal(current[1].id, before[2].id)
  assert.notEqual(current[1].node, before[2].node)
  await a.close()
  storage.close()
  storage = openSessionStore(dir)
  const b = await open()
  assert.deepEqual(await b.control(cmd), receipt)
  assert.deepEqual(await b.delivery(next.messageId), received)
  assert.deepEqual(await b.history({ source: range.view }), before)
  const scoped = current[0].reference?.source
  assert.ok(scoped)
  assert.equal((await b.read({ path: { source: scoped } })).lines?.length, 2)
  assert.equal((await b.read({ path: { contextOf: scoped } })).lines?.length, 4)
  await assert.rejects(b.fork({ from: { source: scoped, record: before[2].id } }), /stale_point/)
  const old = await b.fork({ from: { source: range.view, record: before[2].id } })
  assert.deepEqual(
    (await b.history({ current: old.branchId })).map((r) => r.text),
    ['旧假设', '回应', '保留结论'],
  )
  await assert.rejects(b.control({ ...cmd, operationId: 'stale' }), /stale/)
  await b.close()
})

for (const [scenario, table, code] of [
  ['答复', 'executions', 'corrupt_response'],
  ['消息', 'deliveries', 'corrupt_delivery'],
  ['答复前中断的分支', 'executions', 'corrupt_execution'],
  ['已取消消息的回执', 'deliveries', 'corrupt_delivery'],
  ['已取消摘要的回执', 'deliveries', 'corrupt_delivery'],
] as const) {
  test(`${scenario}引用的 ${table} 缺失时拒绝打开，不能写入会话`, async (t) => {
    const { DatabaseSync } = await import('node:sqlite')
    const dir = mkdtempSync(join(tmpdir(), 'trees-missing-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const storage = openSessionStore(dir)
    const options = { model: 'm', sessionId: 'test' }
    const tree = await createTreesCore({
      ...options,
      storage,
      initialState: null,
      async execute(io) {
        if (scenario === '答复前中断的分支') throw Error('没有响应')
        await io.respond('答复')
      },
      async generate() {
        return '已完成的摘要'
      },
    })
    const branch = tree.initialBranchId
    if (scenario === '已取消消息的回执')
      await tree.control({ branch, kind: 'stop', guard: await tree.guard(branch, 'stop') })
    const sent = await tree.send({ to: branch, text: '待查询' })
    await tree.idle()
    const [first, response] = await tree.history({ current: branch })
    let key: string | undefined
    if (scenario === '答复前中断的分支') key = (await tree.snapshot()).branches[0].interrupted
    else if (scenario === '答复') key = response.executionId
    else key = sent.messageId
    let target = branch
    if (scenario === '已取消摘要的回执') {
      target = (await tree.fork({ from: { start: branch } })).branchId
      await tree.control({ branch: target, kind: 'stop', guard: await tree.guard(target, 'stop') })
      const op = await tree.control({
        branch,
        kind: 'sendSummary',
        to: target,
        guard: await tree.guard(branch, 'sendSummary'),
        range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
      })
      await tree.idle()
      key = (await tree.operation(op.operationId))?.result?.messageId
    }
    assert.ok(key)
    if (scenario === '已取消消息的回执' || scenario === '已取消摘要的回执') {
      await tree.control({
        branch: target,
        kind: 'cancelDelivery',
        messageId: key,
        guard: await tree.guard(target, 'cancelDelivery', key),
      })
      assert.equal((await tree.delivery(key)).state, 'cancelled')
    }
    await tree.close()
    const version = storage.load('test')?.version
    storage.close()
    const db = new DatabaseSync(join(dir, 'state.db'))
    try {
      assert.equal(db.prepare('DELETE FROM entries WHERE kind=? AND key=?').run(table, key).changes, 1)
    } finally {
      db.close()
    }
    const reopened = openSessionStore(dir)
    t.after(() => reopened.close())
    const initialState = reopened.load('test')
    assert.ok(initialState)
    assert.equal(initialState.version, version)
    await assert.rejects(createTreesCore({ ...options, storage: reopened, initialState }), { code })
    assert.deepEqual(reopened.load('test'), initialState)
  })
}

test('加载断开的节点引用要失败，不能覆盖持久化会话', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-invalid-'))
  const storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { force: true, recursive: true })
  })
  const options = { storage, model: 'm', sessionId: 'x' }
  const tree = await createTreesCore({ ...options, initialState: null })
  await tree.close()
  const saved = storage.load('x')
  assert.ok(saved)
  const initialState = structuredClone(saved)
  initialState.entries.push({
    table: 'nodes',
    key: 'orphan',
    value: { id: 'orphan', record: 'missing', prev: null },
  })
  await assert.rejects(createTreesCore({ ...options, initialState }), /corrupt/)
  const invalid = structuredClone(saved)
  invalid.entries.push({
    table: 'sources',
    key: 'bad-range',
    value: {
      branch: tree.initialBranchId,
      omitted: [],
      tip: null,
      bounds: { first: 'gone', context: 'gone' },
    },
  })
  await assert.rejects(createTreesCore({ ...options, initialState: invalid }), /corrupt/)
  assert.deepEqual(storage.load('x'), saved)
})

test('会话库混入仅供运行中使用的摘要任务时，拒绝恢复且不改写记录', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = mkdtempSync(join(tmpdir(), 'trees-job-inputs-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const initial = openSessionStore(dir)
  const options = { sessionId: 'sample', model: 'demo' }
  const tree = await createTreesCore({ ...options, storage: initial, initialState: null })
  await tree.close()
  initial.close()
  const db = new DatabaseSync(join(dir, 'state.db'))
  db.prepare("INSERT INTO entries(kind,key,data,changed) VALUES('jobs','task',?,1)").run(
    JSON.stringify({ id: 'task', branch: tree.initialBranchId, focus: '临时重点' }),
  )
  db.close()
  const storage = openSessionStore(dir)
  t.after(() => storage.close())
  const initialState = storage.load(options.sessionId)
  assert.ok(initialState)
  await assert.rejects(createTreesCore({ ...options, storage, initialState }), { code: 'corrupt_store' })
  assert.deepEqual(storage.load(options.sessionId), initialState)
})

for (const layout of [0, 999]) {
  test(`已有数据的未支持布局 ${layout} 拒绝打开，保留原库且不生成副本`, async (t) => {
    const { DatabaseSync } = await import('node:sqlite')
    const dir = mkdtempSync(join(tmpdir(), 'trees-layout-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    const path = join(dir, 'state.db')
    const db = new DatabaseSync(path)
    db.exec(`CREATE TABLE meta(id INTEGER PRIMARY KEY, session TEXT, version INTEGER, format INTEGER);
      INSERT INTO meta VALUES(1, 'sample', 1, 1);
      PRAGMA user_version=${layout};`)
    db.close()
    const before = readFileSync(path)
    assert.throws(() => openSessionStore(dir).close(), { code: 'incompatible' })
    assert.deepEqual(readFileSync(path), before)
    assert.deepEqual(readdirSync(dir).sort(), ['owner.db', 'state.db'])
  })
}

test('Agent 消息按原文引用写入后重开，原投递凭据可核对写入方式', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-receive-'))
  let storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { force: true, recursive: true })
  })
  let target = '',
    id = '',
    status = ''
  const open = () =>
    createTreesCore({
      storage,
      sessionId: 'receive',
      initialState: storage.load('receive'),
      model: 'm',
      maxBatchBytes: () => 16,
      async execute(io) {
        const task = io.records.at(-1)?.text
        if (task === '投递' || task === '查询') {
          const sending = task === '投递'
          const args = sending ? { to: target, message: { text: '大'.repeat(10) } } : { messageId: id }
          await io.respond('', [
            { name: sending ? 'send_to_trees_branch' : 'check_delivery', args, id: 'c' },
          ])
          await io.startCall('c')
          const result = JSON.parse((await io.invoke('c')).text)
          if (sending) id = result.messageId
          else status = result.state + '/' + result.receivedAs
        } else await io.respond('完成')
      },
    })
  const first = await open(),
    a = first.initialBranchId
  target = (await first.fork({ from: { start: a } })).branchId
  await first.send({ to: a, text: '投递' })
  await first.idle()
  assert.equal((await first.snapshot()).branches[1].stopped, 'queue_overflow')
  const cmd = {
    branch: target,
    kind: 'acceptReference',
    messageId: id,
    confirmed: true,
    guard: await first.guard(target, 'acceptReference', id),
    operationId: 'received',
  } as const
  const receipt = await first.control(cmd)
  await first.idle()
  await first.close()
  storage.close()
  storage = openSessionStore(dir)
  const next = await open()
  assert.deepEqual(await next.control(cmd), receipt)
  assert.equal((await next.delivery(id)).text, '大'.repeat(10))
  await next.send({ to: a, text: '查询' })
  await next.idle()
  assert.equal(status, 'written/reference')
  assert.equal((await next.history({ current: target }))[0].attachment?.characters, 10)
  await next.close()
})

test('搜索续读沿用原检索快照，重开后不会把新命中或后写回的工具参数拼进旧页', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-pages-'))
  let storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { force: true, recursive: true })
  })
  let cursor: string | undefined,
    combined = ''
  const open = () =>
    createTreesCore({
      model: 'm',
      storage,
      sessionId: 'pages',
      initialState: storage.load('pages'),
      pageChars: 45,
      async execute(io) {
        const latest = io.records.at(-1)
        if (latest?.kind === 'message' && ['搜索', '更多'].includes(latest.text)) {
          const more = latest.text === '更多'
          const args = more ? { target: { cursor } } : { term: 'CODE104', scope: { current: io.branch } }
          await io.respond('', [{ id: 'x', name: more ? 'read_tree' : 'search_tree', args }])
          await io.startCall('x')
          const page = await io.invoke('x')
          combined += page.text
          cursor = page.page?.cursor
        } else await io.respond('处理完毕')
      },
    })
  const first = await open(),
    to = first.initialBranchId
  for (const text of ['CODE104 原始📝', '搜索']) {
    await first.send({ to, text })
    await first.idle()
  }
  assert.ok(cursor)
  await first.close()
  storage.close()
  storage = openSessionStore(dir)
  const second = await open()
  await second.send({ to, text: 'CODE104 新增' })
  await second.idle()
  for (let n = 0; n < 16 && cursor; n++) {
    await second.send({ to, text: '更多' })
    await second.idle()
  }
  assert.equal(cursor, undefined)
  const old = JSON.parse(combined)
  assert.equal(old.length, 1)
  assert.equal(old[0].preview, 'CODE104 原始📝')
  assert.ok((await second.search({ scope: { current: to }, term: 'CODE104' })).length > 1)
  await second.close()
})
test('只丢失续读缓存时可打开会话，旧页能回查，游标明确失效且不重新执行', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-expired-'))
  const storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const sessionId = 'expiry'
  let runs = 0,
    cursor = '',
    error = ''
  const execute = async (io: import('../../src/core/index.ts').Turn) => {
    const latest = io.records.at(-1)
    if (latest?.text === '读日志') {
      runs++
      await io.respond('', [{ name: 'bash', args: {}, id: 'log' }])
      await io.startCall('log')
      await io.finishCall('log', { state: 'done', text: '前页🪵后面的结果' })
    } else if (latest?.text === '续读') {
      await io.respond('', [{ name: 'read_tree', args: { target: { cursor } }, id: 'more' }])
      await io.startCall('more')
      error = (await io.invoke('more')).text
    } else await io.respond('收到')
  }
  const options = { sessionId, storage, model: 'demo', execute, pageChars: 3 }
  const tree = await createTreesCore({ ...options, initialState: null })
  const to = tree.initialBranchId
  await tree.send({ to, text: '读日志' })
  await tree.idle()
  const [, response] = await tree.history({ current: to })
  const page = response.calls?.[0].page
  assert.ok(page?.cursor)
  cursor = page.cursor
  await tree.close()
  const saved = storage.load(sessionId)
  assert.ok(saved)
  const remaining = {
    ...saved,
    entries: saved.entries.filter((x) => x.table !== 'results' && x.table !== 'cursors'),
  }
  const damaged = structuredClone(remaining)
  const row = damaged.entries.find((x) => x.table === 'records' && x.key === response.id)?.value
  assert.ok(row && 'calls' in row && row.calls?.[0])
  row.calls[0].text = '截短'
  await assert.rejects(createTreesCore({ ...options, initialState: damaged }), /corrupt_page/)
  const restored = await createTreesCore({ ...options, initialState: remaining })
  const call = (await restored.read({ record: response.id, result: 'log' })).result
  assert.ok(call?.page?.expired)
  assert.equal(call?.text, '前页🪵')
  const cached = await restored.savedResult(response.id, 'log', 1, 8)
  assert.equal(cached.text, '页🪵')
  assert.equal(cached.total, page.total)
  assert.equal(cached.expired, true)
  await assert.rejects(restored.savedResult(response.id, 'log', 3, 8), /page_expired/)
  await restored.send({ to, text: '续读' })
  await restored.idle()
  assert.match(error, /page_expired/)
  assert.equal(runs, 1)
  await restored.close()
})

test('两次整段摘要都没写错误码，SQLite 重开后可沿引用逐层检索工具结果，分支仍从第二份摘要继续', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'trees-nested-'))
  let storage = openSessionStore(dir)
  t.after(() => {
    storage.close()
    rmSync(dir, { force: true, recursive: true })
  })
  let calls = 0
  const open = () =>
    createTreesCore({
      model: 'm',
      storage,
      sessionId: 'nested',
      initialState: storage.load('nested'),
      async generate(m) {
        return m.focus ?? '未知'
      },
      async execute(io) {
        if (io.records.at(-1)?.text === 'B') {
          calls++
          await io.respond('查日志', [{ name: 'read', id: 'log', args: {} }])
          await io.startCall('log')
          await io.finishCall('log', { state: 'done', text: '唯一错误码 E104' })
        } else await io.respond('确认')
      },
    })
  let tree = await open()
  const a = tree.initialBranchId
  const send = async (text: string) => {
    await tree.send({ to: a, text })
    await tree.idle()
  }
  const summarize = async (focus: string) => {
    const rs = await tree.history({ current: a })
    await tree.control({
      kind: 'replace',
      mode: 'summary',
      branch: a,
      focus,
      guard: await tree.guard(a, 'replace'),
      range: { view: rs[0].source, firstSegment: rs[0].segment, lastSegment: rs[rs.length - 1].segment },
    })
    await tree.idle()
    return rs
  }
  for (const text of ['A', 'B', 'C', 'D']) await send(text)
  const all = await summarize('S')
  for (const text of ['E', 'F']) await send(text)
  const next = await summarize('T')
  const first = next[0]
  assert.equal(first.text, 'S')
  await tree.close()
  storage.close()
  storage = openSessionStore(dir)
  tree = await open()
  const [second] = await tree.history({ current: a })
  assert.equal(second.text, 'T')
  const term = 'E104'
  for (const scope of [
    { current: a },
    { range: { on: { current: a }, span: { first: second.id, last: second.id } } },
  ]) {
    assert.deepEqual(await tree.search({ term, scope }), [])
    const hits = await tree.search({ term, scope, references: true })
    assert.deepEqual(
      hits.map((h) => h.record),
      [all[3].id],
    )
    assert.equal(hits[0].locations[0].source, first.reference?.source)
  }
  assert.deepEqual(
    (await tree.search({ scope: 'session', term })).map((h) => h.record),
    [all[3].id],
  )
  const latest = await tree.read({ range: { originalOf: second.id } })
  assert.deepEqual(
    latest.lines?.map((r) => r.id),
    next.map((r) => r.id),
  )
  const earlier = await tree.read({ range: { originalOf: first.id } })
  assert.deepEqual(
    earlier.lines?.map((r) => r.id),
    all.map((r) => r.id),
  )
  assert.equal(earlier.lines?.[3].calls?.[0].text, '唯一错误码 E104')
  await send('G')
  assert.deepEqual(
    (await tree.history({ current: a })).map((r) => r.text),
    ['T', 'G', '确认'],
  )
  assert.equal(calls, 1)
  await tree.close()
})
