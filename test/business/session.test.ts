import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore } from '../../src/core/index.ts'

test('技能正文取不到或只取到一部分时，不入队、不建分支，普通消息仍可发送', async (t) => {
  for (const selectSkills of [
    undefined,
    () => ({}),
    () => ({ review: '核对' }),
    () => ({ review: '核对', other: '无关内容' }),
  ]) {
    const tree = await createTreesCore({ model: 'demo', selectSkills })
    t.after(() => tree.close())
    const branch = tree.initialBranchId
    const before = await tree.snapshot()
    const task = { text: '核对金额和日期', skills: ['review', 'date'] }
    await assert.rejects(tree.send({ ...task, to: branch, operationId: 'send' }), {
      code: 'missing_skill',
    })
    await assert.rejects(tree.fork({ from: { start: branch }, task, operationId: 'fork' }), {
      code: 'missing_skill',
    })
    assert.deepEqual(await tree.snapshot(), before)
    assert.equal(await tree.operation('send'), undefined)
    assert.equal(await tree.operation('fork'), undefined)
    assert.ok((await tree.send({ to: branch, text: '普通消息', skills: [] })).messageId)
  }
})

test('投递先排队，重复提交不会再投递，复用标识改变内容会报冲突', async () => {
  const tree = await createTreesCore({ model: 'fixture' })
  const to = tree.initialBranchId
  const request = { to, text: '核对版本', operationId: 'ticket-1' }
  const result = await tree.send(request)
  assert.deepEqual(await tree.send(request), result)
  assert.equal((await tree.delivery(result.messageId)).state, 'queued')
  assert.deepEqual((await tree.snapshot()).branches[0].queue, [result.messageId])
  await assert.rejects(tree.send({ ...request, text: '另一个要求' }), /id_conflict/)
  await tree.close()
})

test('未确认时查询与通知保持旧版本，丢回执只核对原提交，拒绝不入队', async () => {
  const gate = Promise.withResolvers<void>(),
    waiting = Promise.withResolvers<void>()
  const changes: string[] = []
  let lost = ''
  const tree = await createTreesCore({
    model: 'fixture',
    sessionId: 'saved',
    initialState: null,
    storage: {
      async confirmChange(c) {
        if (c.version === 1) return { kind: 'committed', version: c.version, changeId: c.changeId }
        if (!lost) {
          lost = c.changeId
          return { kind: 'unknown' }
        }
        return { kind: 'rejected', reason: 'full' }
      },
      async resolveChange(_, key) {
        assert.equal(key, lost)
        waiting.resolve()
        await gate.promise
        return { kind: 'committed', version: 2, changeId: key }
      },
    },
  })
  tree.subscribe((c) => changes.push(c.changeId))
  const to = tree.initialBranchId
  const sending = tree.send({ to, text: '等待确认' })
  await waiting.promise
  assert.equal((await tree.snapshot()).version, 1)
  assert.deepEqual(changes, [])
  gate.resolve()
  const receipt = await sending
  assert.deepEqual(changes, [lost])
  await assert.rejects(tree.send({ to, text: '拒绝' }), /storage_rejected/)
  assert.deepEqual((await tree.snapshot()).branches[0].queue, [receipt.messageId])
  await tree.close()
})

test('一轮确认后写入消息并保留首次位置，从回复分叉能读到同一段，无任务不启动', async () => {
  const inputs: string[][] = []
  const tree = await createTreesCore({
    model: 'fixture',
    async execute(io) {
      inputs.push(io.records.map((r) => r.text))
      await io.respond('已核对')
    },
  })
  const a = tree.initialBranchId
  const sent = await tree.send({ to: a, text: '要求' })
  await tree.idle()
  const received = await tree.delivery(sent.messageId)
  assert.equal(received.state, 'written')
  assert.ok(received.receivedAt)
  const records = await tree.history({ current: a })
  assert.equal(received.receivedAt.record, records[0].id)
  assert.deepEqual(
    records.map((r) => r.text),
    ['要求', '已核对'],
  )
  const b = await tree.fork({ from: { current: a, record: records[1].id } })
  await tree.idle()
  assert.deepEqual(
    (await tree.history({ current: b.branchId })).map((r) => r.id),
    records.map((r) => r.id),
  )
  assert.deepEqual(inputs, [['要求']])
  await tree.close()
})

test('思考等级随分支继承，换模型清空，在途请求和历史保留原值，旧窗口不能覆盖', async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  const requests: (string | undefined)[] = []
  const tree = await createTreesCore({
    model: 'first',
    thinking: 'high',
    async execute(io) {
      requests.push(io.thinking)
      entered.resolve()
      await release.promise
      await io.respond('完成')
    },
  })
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '第一条' })
  await entered.promise
  const guard = await tree.guard(branch, 'model')
  await tree.control({ kind: 'model', model: 'first', thinking: 'low', branch, guard })
  await assert.rejects(
    tree.control({ kind: 'model', model: 'first', thinking: 'off', branch, guard }),
    /stale_action/,
  )
  const same = await tree.fork({ from: { start: branch } })
  const other = await tree.fork({ from: { start: branch }, model: 'second' })
  const rows = (await tree.snapshot()).branches
  assert.equal(rows[0].executionThinking, 'high')
  assert.equal(rows[0].thinking, 'low')
  assert.equal(rows.find((b) => b.id === same.branchId)?.thinking, 'low')
  assert.equal(rows.find((b) => b.id === other.branchId)?.thinking, undefined)
  release.resolve()
  await tree.idle()
  await tree.send({ to: branch, text: '继续' })
  await tree.idle()
  assert.deepEqual(requests, ['high', 'low'])
  const lines = await tree.history({ current: branch })
  assert.equal((await tree.turn(lines[1].id)).thinking, 'high')
  await tree.close()
})

test('发送时核对窗口看到的模型，过期请求不入队，已确认的操作仍只返回原凭据', async () => {
  const tree = await createTreesCore({ model: 'A' })
  const to = tree.initialBranchId
  const seen = await tree.guard(to, 'model')
  const first = { to, text: '第一条', operationId: 'first' }
  const one = await tree.send(first, seen)
  await tree.control({ kind: 'model', branch: to, guard: seen, model: 'B' })
  await assert.rejects(tree.send({ to, text: '暂不发送' }, seen), /model_changed/)
  assert.deepEqual(await tree.send(first, seen), one)
  assert.equal((await tree.snapshot()).branches[0].queue.length, 1)
  await tree.close()
})
