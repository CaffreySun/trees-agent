import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type Commit,
  createTreesCore,
  type Entry,
  type Saved,
  type Storage,
} from '../../src/core/index.ts'

function memoryStorage(rejectDeleted = false) {
  let version = 0
  const committed = new Map<string, Entry>()
  const changes = new Map<string, { version: number; changeId: string }>()
  let reject = rejectDeleted
  const storage: Storage & { pending?: Commit } = {
    async confirmChange(change) {
      if (
        reject &&
        change.put.some(
          (row) => row.table === 'branches' && (row.value as { deleted?: boolean }).deleted,
        )
      )
        return { kind: 'rejected', reason: 'full' }
      const prior = changes.get(change.changeId)
      if (prior)
        return prior.version === change.version
          ? { kind: 'committed', version: prior.version, changeId: change.changeId }
          : { kind: 'rejected', reason: 'id_conflict' }
      version = change.version
      for (const row of change.put) committed.set(row.table + '/' + row.key, row)
      for (const row of change.remove) committed.delete(row.table + '/' + row.key)
      changes.set(change.changeId, { version: change.version, changeId: change.changeId })
      return { kind: 'committed', version: change.version, changeId: change.changeId }
    },
    async resolveChange(sessionId, changeId) {
      const prior = changes.get(changeId)
      if (!prior) return { kind: 'unknown' }
      void sessionId
      return { kind: 'committed', version: prior.version, changeId: prior.changeId }
    },
  }
  return {
    storage,
    allow() {
      reject = false
    },
    load(sessionId: string): Saved {
      return { sessionId, version, format: 1, entries: [...committed.values()] }
    },
  }
}

test('空闲分支删除后从分支列表、搜索和操作中消失，子分支保留，共享出处仍可回查', async (t) => {
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      await io.respond('答复')
    },
    async generate() {
      return '摘要'
    },
  })
  t.after(() => tree.close())
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '共同约定' })
  await tree.idle()
  const shared = await tree.history({ current: a })
  assert.equal((await tree.snapshot()).branches[0].busy, false)
  const sharedLast = shared.at(-1)
  assert.ok(sharedLast)
  const b = (await tree.fork({ from: { current: a, record: sharedLast.id }, name: '待删' })).branchId
  const child = (await tree.fork({ from: { current: b, record: sharedLast.id }, name: '保留子分支' }))
    .branchId
  await tree.send({ to: b, text: '待删专属内容' })
  await tree.idle()
  const exclusive = (await tree.history({ current: b })).at(-2)
  assert.equal(exclusive?.text, '待删专属内容')
  assert.ok(exclusive)
  const guard = await tree.guard(b, 'deleteBranch')
  const receipt = await tree.control({ kind: 'deleteBranch', branch: b, guard, confirmed: true })
  assert.ok(receipt.operationId)
  const snap = await tree.snapshot()
  assert.deepEqual(
    snap.branches.map((x) => x.id),
    [a, child],
  )
  assert.equal(snap.initialBranchId, a)
  assert.deepEqual(snap.deletedBranches, [{ id: b, name: '待删' }])
  const kept = snap.branches.find((x) => x.id === child)
  assert.equal(kept?.origin?.branch, b)
  assert.equal(kept?.origin?.record, sharedLast.id)
  assert.deepEqual(await tree.search({ term: '待删专属内容', scope: 'session' }), [])
  const sharedHits = await tree.search({ term: '共同约定', scope: 'session' })
  assert.ok(sharedHits.length > 0)
  assert.ok(sharedHits.every((hit) => hit.locations.every((place) => place.branch !== b)))
  assert.deepEqual(
    (await tree.history({ current: child })).map((r) => [r.id, r.text]),
    shared.map((r) => [r.id, r.text]),
  )
  const origin = await tree.read({ path: { source: kept?.origin?.source } })
  assert.deepEqual(
    origin.lines?.map((r) => r.id),
    shared.map((r) => r.id),
  )
  assert.equal((await tree.read({ record: exclusive.id })).record?.text, '待删专属内容')
  assert.equal(
    tree.branchSummaries().some((x) => x.id === b),
    false,
  )
  await assert.rejects(tree.history({ current: b }), /missing_branches/)
  await assert.rejects(tree.replacements(b), /missing_branches/)
  await assert.rejects(tree.send({ to: b, text: '再发' }), /missing_branches/)
  await assert.rejects(tree.control({ kind: 'rename', branch: b, name: 'x', guard }), {
    code: 'missing_branches',
  })
  await tree.send({ to: child, text: '子分支继续' })
  await tree.send({ to: a, text: '原分支继续' })
  await tree.idle()
  assert.equal((await tree.history({ current: child })).at(-2)?.text, '子分支继续')
  assert.equal((await tree.history({ current: a })).at(-2)?.text, '原分支继续')
})

test('运行中分支删除须确认先停止再删除，取消或拒绝不改状态，同一操作不会重复删除', async (t) => {
  const started = Promise.withResolvers<AbortSignal>()
  let runs = 0
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      runs++
      started.resolve(io.signal)
      await new Promise((_, reject) =>
        io.signal.addEventListener('abort', () => reject(io.signal.reason)),
      )
    },
  })
  t.after(() => tree.close())
  const a = tree.initialBranchId
  const b = (await tree.fork({ from: { start: a }, name: '运行中' })).branchId
  await tree.send({ to: b, text: '执行中任务' })
  const signal = await started.promise
  const queued = await tree.send({ to: b, text: '排队补充' })
  const before = await tree.snapshot()
  const row = before.branches.find((x) => x.id === b)
  assert.equal(row?.busy, true)
  assert.equal(row?.state, 'running')
  const guard = await tree.guard(b, 'deleteBranch')
  await assert.rejects(tree.control({ kind: 'deleteBranch', branch: b, guard, confirmed: true }), {
    code: 'stop_required',
  })
  await assert.rejects(
    tree.control({ kind: 'deleteBranch', branch: b, guard, confirmed: false } as never),
    { code: 'confirmation_required' },
  )
  const refused = await tree.snapshot()
  assert.equal(refused.version, before.version)
  assert.equal(refused.branches.find((x) => x.id === b)?.active, row?.active)
  assert.equal(signal.aborted, false)
  assert.equal((await tree.delivery(queued.messageId)).state, 'queued')
  const receipt = await tree.control({
    kind: 'deleteBranch',
    branch: b,
    guard,
    confirmed: true,
    stop: true,
  })
  assert.equal(signal.aborted, true)
  assert.equal((await tree.delivery(queued.messageId)).state, 'cancelled')
  const after = await tree.snapshot()
  assert.deepEqual(
    after.branches.map((x) => x.id),
    [a],
  )
  assert.equal((await tree.operation(receipt.operationId))?.phase, 'done')
  const replay = await tree.control({
    kind: 'deleteBranch',
    branch: b,
    guard,
    confirmed: true,
    stop: true,
    operationId: receipt.operationId,
  })
  assert.equal(replay.operationId, receipt.operationId)
  assert.equal((await tree.snapshot()).version, after.version)
  await tree.idle()
  assert.equal(runs, 1)
})

test('停止并删除的保存被拒时保留分支、队列和执行，恢复保存后再删除且重开一致', async () => {
  const memory = memoryStorage(true)
  const started = Promise.withResolvers<AbortSignal>()
  let runs = 0
  const tree = await createTreesCore({
    storage: memory.storage,
    sessionId: 'reject-delete',
    initialState: null,
    model: 'm',
    async execute(io) {
      runs++
      started.resolve(io.signal)
      await new Promise((_, fail) => io.signal.addEventListener('abort', () => fail(io.signal.reason)))
    },
  })
  const a = tree.initialBranchId
  const b = (await tree.fork({ from: { start: a }, name: '待删失败' })).branchId
  await tree.send({ to: b, text: '正在跑' })
  const signal = await started.promise
  const queued = await tree.send({ to: b, text: '排队' })
  const guard = await tree.guard(b, 'deleteBranch')
  const version = (await tree.snapshot()).version
  await assert.rejects(
    tree.control({ kind: 'deleteBranch', branch: b, guard, confirmed: true, stop: true }),
    { code: 'storage_rejected' },
  )
  const after = await tree.snapshot()
  assert.equal(after.version, version)
  assert.ok(after.branches.some((x) => x.id === b))
  assert.equal(after.branches.find((x) => x.id === b)?.active !== undefined, true)
  assert.equal(signal.aborted, false)
  assert.equal((await tree.delivery(queued.messageId)).state, 'queued')
  memory.allow()
  await tree.control({ kind: 'deleteBranch', branch: b, guard, confirmed: true, stop: true })
  assert.equal(signal.aborted, true)
  assert.deepEqual(
    (await tree.snapshot()).branches.map((x) => x.id),
    [a],
  )
  await tree.idle()
  assert.equal(runs, 1)
  await tree.close()
  const reopened = await createTreesCore({
    storage: memory.storage,
    sessionId: 'reject-delete',
    initialState: memory.load('reject-delete'),
    model: 'm',
    async execute(io) {
      await io.respond('ok')
    },
  })
  const snap = await reopened.snapshot()
  assert.deepEqual(
    snap.branches.map((x) => x.id),
    [a],
  )
  assert.deepEqual(
    snap.deletedBranches.map((x) => x.id),
    [b],
  )
  await reopened.close()
})

test('删除起始分支顺延到最早仍存在的分支，唯一分支拒绝删除，重开不触发 corrupt_root', async () => {
  const memory = memoryStorage()
  const tree = await createTreesCore({
    storage: memory.storage,
    sessionId: 'root-shift',
    initialState: null,
    model: 'm',
    async execute(io) {
      await io.respond('答复')
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '根分支记录' })
  await tree.idle()
  const rootLines = await tree.history({ current: a })
  const last = rootLines.at(-1)
  assert.ok(last)
  const b = (await tree.fork({ from: { current: a, record: last.id }, name: '乙' })).branchId
  const c = (await tree.fork({ from: { current: a, record: last.id }, name: '丙' })).branchId
  await tree.control({
    kind: 'deleteBranch',
    branch: a,
    guard: await tree.guard(a, 'deleteBranch'),
    confirmed: true,
  })
  const snap = await tree.snapshot()
  assert.deepEqual(
    snap.branches.map((x) => x.id),
    [b, c],
  )
  assert.equal(snap.initialBranchId, b)
  assert.equal(tree.initialBranchId, b)
  assert.deepEqual(
    (await tree.history({ current: b })).map((x) => x.id),
    rootLines.map((x) => x.id),
  )
  await tree.control({
    kind: 'deleteBranch',
    branch: c,
    guard: await tree.guard(c, 'deleteBranch'),
    confirmed: true,
  })
  await assert.rejects(
    tree.control({
      kind: 'deleteBranch',
      branch: b,
      guard: await tree.guard(b, 'deleteBranch'),
      confirmed: true,
    }),
    { code: 'last_branch' },
  )
  assert.deepEqual(
    (await tree.snapshot()).branches.map((x) => x.id),
    [b],
  )
  assert.equal((await tree.snapshot()).initialBranchId, b)
  await tree.close()
  const reopened = await createTreesCore({
    storage: memory.storage,
    sessionId: 'root-shift',
    initialState: memory.load('root-shift'),
    model: 'm',
    async execute(io) {
      await io.respond('重开答复')
    },
  })
  const restarted = await reopened.snapshot()
  assert.deepEqual(
    restarted.branches.map((x) => x.id),
    [b],
  )
  assert.equal(restarted.initialBranchId, b)
  assert.deepEqual(
    (await reopened.history({ current: b })).map((x) => x.id),
    rootLines.map((x) => x.id),
  )
  await reopened.close()
})

test('删除分支取消待处理的手动压缩和发往它的摘要投递，清理其替换历史入口', async (t) => {
  const started = Promise.withResolvers<AbortSignal>()
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      await io.respond('答复')
    },
    generate(_material, signal) {
      started.resolve(signal)
      return new Promise<string>((_, fail) =>
        signal.addEventListener('abort', () => fail(signal.reason)),
      )
    },
  })
  t.after(() => tree.close())
  const a = tree.initialBranchId
  const b = (await tree.fork({ from: { start: a }, name: '压缩中' })).branchId
  await tree.send({ to: b, text: '等待压缩的原文' })
  await tree.idle()
  const [line] = await tree.history({ current: b })
  assert.ok(line)
  const job = await tree.control({
    kind: 'replace',
    branch: b,
    mode: 'summary',
    range: { view: line.source, firstSegment: line.segment, lastSegment: line.segment },
    guard: await tree.guard(b, 'replace'),
  })
  const signal = await started.promise
  const before = await tree.snapshot()
  assert.equal(before.branches.find((x) => x.id === b)?.busy, true)
  const guard = await tree.guard(b, 'deleteBranch')
  await assert.rejects(tree.control({ kind: 'deleteBranch', branch: b, guard, confirmed: true }), {
    code: 'stop_required',
  })
  await tree.control({ kind: 'deleteBranch', branch: b, guard, confirmed: true, stop: true })
  assert.equal(signal.aborted, true)
  assert.equal((await tree.operation(job.operationId))?.phase, 'cancelled')
  assert.deepEqual(
    (await tree.snapshot()).branches.map((x) => x.id),
    [a],
  )
  await tree.idle()
  await tree.close()

  const pending = Promise.withResolvers<AbortSignal>()
  const sender = await createTreesCore({
    model: 'm',
    async execute(io) {
      await io.respond('收到')
    },
    generate(_material, signal) {
      pending.resolve(signal)
      return new Promise<string>((_, fail) =>
        signal.addEventListener('abort', () => fail(signal.reason)),
      )
    },
  })
  t.after(() => sender.close())
  const x = sender.initialBranchId
  await sender.send({ to: x, text: '源原文' })
  await sender.idle()
  const source = await sender.history({ current: x })
  const first = source[0]
  assert.ok(first)
  const y = (await sender.fork({ from: { start: x }, name: '收摘要' })).branchId
  const sendJob = await sender.control({
    kind: 'sendSummary',
    branch: x,
    to: y,
    range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
    guard: await sender.guard(x, 'sendSummary'),
  })
  const sendSignal = await pending.promise
  await sender.control({
    kind: 'deleteBranch',
    branch: y,
    guard: await sender.guard(y, 'deleteBranch'),
    confirmed: true,
  })
  await sender.idle()
  assert.equal(sendSignal.aborted, true)
  assert.equal((await sender.operation(sendJob.operationId))?.phase, 'cancelled')
  assert.equal((await sender.snapshot()).branches.find((item) => item.id === x)?.jobs?.length ?? 0, 0)
  assert.ok((await sender.snapshot()).relations.every((link) => link.to !== y))
  await sender.send({ to: x, text: '继续工作' })
  await sender.idle()
  assert.equal((await sender.history({ current: x })).at(-2)?.text, '继续工作')
})

test('删除分支后其他分支的摘要出处、历史引用和 @ 提及仍可回查，删除不改动其他分支收到的消息', async (t) => {
  const memory = memoryStorage()
  const options = { storage: memory.storage, sessionId: 'refs', model: 'm' }
  const tree = await createTreesCore({
    ...options,
    initialState: null,
    async execute(io) {
      await io.respond('源答复')
    },
    async generate() {
      return '摘要内容'
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '引用原文-甲' })
  await tree.idle()
  const source = await tree.history({ current: a })
  const first = source[0]
  assert.ok(first)
  const b = (await tree.fork({ from: { start: a }, name: '收件' })).branchId
  await tree.control({
    kind: 'sendSummary',
    branch: a,
    to: b,
    range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
    guard: await tree.guard(a, 'sendSummary'),
  })
  await tree.send({
    to: b,
    text: '请 @ 引用',
    mentions: [{ kind: 'branch', id: a }],
  })
  await tree.idle()
  const received = await tree.history({ current: b })
  const summary = received.find((r) => r.text === '摘要内容')
  assert.ok(summary?.reference)
  assert.equal(summary?.from, a)
  const mention = received.find((r) => r.mentions?.some((m) => m.id === a))
  assert.ok(mention)
  await tree.control({
    kind: 'deleteBranch',
    branch: a,
    guard: await tree.guard(a, 'deleteBranch'),
    confirmed: true,
  })
  const snap = await tree.snapshot()
  assert.deepEqual(snap.deletedBranches, [{ id: a, name: '起始分支' }])
  assert.deepEqual(
    snap.branches.map((x) => x.id),
    [b],
  )
  assert.deepEqual(await tree.search({ term: '引用原文-甲', scope: 'session' }), [])
  const original = await tree.read({ range: { originalOf: summary.id } })
  assert.deepEqual(
    original.lines?.map((r) => r.text),
    ['引用原文-甲', '源答复'],
  )
  const followed = await tree.search({
    term: '引用原文-甲',
    scope: { current: b },
    references: true,
  })
  assert.ok(followed.length > 0)
  assert.equal(followed[0].locations[0]?.branch, a)
  assert.equal((await tree.read({ record: first.id })).record?.text, '引用原文-甲')
  const reference = summary.reference
  assert.ok(reference)
  assert.deepEqual(
    (await tree.history({ source: reference.source })).map((r) => r.text),
    ['引用原文-甲', '源答复'],
  )
  assert.deepEqual((await tree.history({ current: b })).find((r) => r.id === mention.id)?.mentions, [
    { kind: 'branch', id: a },
  ])
  await tree.send({ to: b, text: '收件继续' })
  await tree.idle()
  assert.equal((await tree.history({ current: b })).at(-2)?.text, '收件继续')
  await tree.close()
  const reopened = await createTreesCore({
    ...options,
    initialState: memory.load('refs'),
    async execute(io) {
      await io.respond('重开后继续')
    },
  })
  const lines = await reopened.history({ current: b })
  assert.ok(lines.some((r) => r.id === summary.id && r.reference))
  assert.ok(lines.some((r) => r.id === mention.id))
  assert.equal(
    (await reopened.search({ term: '引用原文-甲', scope: { current: b }, references: true })).length > 0,
    true,
  )
  await reopened.close()

  const inboxMemory = memoryStorage()
  const inbox = await createTreesCore({
    storage: inboxMemory.storage,
    sessionId: 'inbox',
    initialState: null,
    model: 'm',
    async execute(io) {
      await io.respond('处理了来信')
    },
  })
  t.after(() => inbox.close())
  const target = inbox.initialBranchId
  await inbox.control({
    kind: 'stop',
    branch: target,
    guard: await inbox.guard(target, 'stop'),
  })
  const sender = (await inbox.fork({ from: { start: target }, name: '发送方' })).branchId
  const sent = await inbox.control({
    kind: 'sendDirect',
    branch: sender,
    to: target,
    text: '来自将被删除的分支',
    guard: await inbox.guard(sender, 'sendDirect'),
  })
  assert.ok(sent.messageId)
  assert.ok((await inbox.snapshot()).relations.some((link) => link.from === sender))
  await inbox.control({
    kind: 'deleteBranch',
    branch: sender,
    guard: await inbox.guard(sender, 'deleteBranch'),
    confirmed: true,
  })
  assert.ok((await inbox.snapshot()).relations.every((link) => link.from !== sender))
  assert.equal((await inbox.delivery(sent.messageId)).state, 'queued')
  await inbox.control({
    kind: 'drain',
    branch: target,
    guard: await inbox.guard(target, 'drain'),
  })
  await inbox.idle()
  const arrived = await inbox.history({ current: target })
  assert.equal(arrived.find((r) => r.text === '来自将被删除的分支')?.from, sender)
})

test('确认后分支开始或结束运行，旧确认失效且不停止工作，新确认按当时状态生效', async (t) => {
  const release = Promise.withResolvers<void>()
  const started = Promise.withResolvers<AbortSignal>()
  let runs = 0
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      runs++
      started.resolve(io.signal)
      await release.promise
      await io.respond('完成')
    },
  })
  t.after(() => tree.close())
  const a = tree.initialBranchId
  const b = (await tree.fork({ from: { start: a }, name: '并发变化' })).branchId
  const idleGuard = await tree.guard(b, 'deleteBranch')
  await tree.send({ to: b, text: '开始执行' })
  const signal = await started.promise
  await assert.rejects(
    tree.control({ kind: 'deleteBranch', branch: b, guard: idleGuard, confirmed: true }),
    { code: 'stale_action' },
  )
  assert.equal(signal.aborted, false)
  assert.equal(runs, 1)
  assert.equal(
    (await tree.snapshot()).branches.some((x) => x.id === b),
    true,
  )
  release.resolve()
  await tree.idle()
  await assert.rejects(
    tree.control({
      kind: 'deleteBranch',
      branch: b,
      guard: idleGuard,
      confirmed: true,
      stop: true,
    }),
    { code: 'stale_action' },
  )
  await tree.control({
    kind: 'deleteBranch',
    branch: b,
    guard: await tree.guard(b, 'deleteBranch'),
    confirmed: true,
  })
  assert.deepEqual(
    (await tree.snapshot()).branches.map((x) => x.id),
    [a],
  )
  await tree.idle()
  assert.equal(runs, 1)
})
