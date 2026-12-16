import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore, type Line, type Material, type Tree, type Turn } from '../../src/core/index.ts'

function range(r: Line) {
  return { view: r.source, firstSegment: r.segment, lastSegment: r.segment }
}
async function control(tree: Tree, branch: string, kind: 'stop' | 'drain' | 'continue') {
  return tree.control({ kind, branch, guard: await tree.guard(branch, kind) })
}
async function completed(tree: Tree, operationId: string) {
  const finished = Promise.withResolvers<string>()
  async function check() {
    const op = await tree.operation(operationId)
    if (op?.result?.messageId) finished.resolve(op.result.messageId)
    else if (op?.phase !== 'running') finished.reject(Error(op?.error ?? 'no delivery'))
  }
  const off = tree.subscribe(() => void check())
  try {
    await check()
    return await finished.promise
  } finally {
    off()
  }
}

test('两份摘要逆序完成，与用户和跨分支消息按投递顺序合批，先让工具和手动压缩收尾', async () => {
  const logs = Promise.withResolvers<void>(),
    end = Promise.withResolvers<void>(),
    slow = Promise.withResolvers<string>(),
    started = Promise.withResolvers<void>()
  const work: Turn[] = [],
    notes: Material[] = []
  const tree = await createTreesCore({
    model: 'demo',
    async execute(io) {
      work.push(io)
      if (work.length === 2) {
        await io.respond('在查', [{ id: 'test', name: 'bash', args: {} }])
        await io.startCall('test')
        logs.resolve()
        await end.promise
        await io.finishCall('test', { state: 'done', text: '实测完成' })
      } else await io.respond('回复')
    },
    async generate(m) {
      notes.push(m)
      if (m.focus === '先确认') {
        started.resolve()
        return slow.promise
      }
      return m.purpose === 'send' ? '先投递的报告' : '早期讨论摘要'
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '最初目标' })
  await tree.idle()
  const rows = await tree.history({ current: a })
  const b = (await tree.fork({ from: { current: a, record: rows[1].id } })).branchId
  const from = (await tree.history({ current: b }))[0]
  await tree.send({ to: a, text: '查询状态' })
  await logs.promise
  async function send(focus: string) {
    return tree.control({
      branch: b,
      kind: 'sendSummary',
      guard: await tree.guard(b, 'sendSummary'),
      range: range(from),
      to: a,
      focus,
    })
  }
  const first = await send('先确认')
  await started.promise
  const user = await tree.send({ to: a, text: '用户补充' })
  const direct = await tree.control({
    branch: b,
    kind: 'sendDirect',
    guard: await tree.guard(b, 'sendDirect'),
    to: a,
    text: '手工交代',
  })
  const second = await send('后确认')
  await tree.control({
    branch: a,
    kind: 'replace',
    guard: await tree.guard(a, 'replace'),
    range: range(rows[0]),
  })
  const fast = await completed(tree, second.operationId)
  slow.resolve('后投递的报告')
  const late = await completed(tree, first.operationId)
  const ids = [user.messageId, direct.messageId, fast, late]
  assert.deepEqual((await tree.snapshot()).branches[0].queue, ids)
  assert.equal(notes.length, 2)
  assert.equal(work.length, 2)
  end.resolve()
  await tree.idle()
  assert.equal(notes.length, 3)
  assert.deepEqual(
    notes[2].selection,
    rows.map((r) => r.id),
  )
  assert.deepEqual(
    notes[2].records.map((r) => r.text),
    ['最初目标', '回复', '查询状态', '在查'],
  )
  assert.equal(notes[2].records.at(-1)?.calls?.[0].text, '实测完成')
  assert.equal(work.length, 3)
  const final = work[2].records
  assert.equal(final[0].text, '早期讨论摘要')
  assert.equal(final[2].calls?.[0].text, '实测完成')
  assert.deepEqual(
    final.slice(-4).map((r) => r.messageId),
    ids,
  )
  assert.deepEqual(
    final.slice(-4).map((r) => r.text),
    ['用户补充', '手工交代', '先投递的报告', '后投递的报告'],
  )
  assert.deepEqual(
    final.slice(-4).map((r) => r.from),
    [undefined, b, b, b],
  )
  assert.deepEqual(
    final.slice(-4).map((r) => !!r.reference),
    [false, false, true, true],
  )
  assert.equal(new Set(final.slice(-4).map((r) => r.segment)).size, 1)
  assert.equal((await tree.history({ current: a })).at(-1)?.segment, final.at(-1)?.segment)
  await tree.close()
})
for (const scenario of [
  '取消单条',
  '只停等待方',
  '只停发起方',
  '依次停止',
  '提前恢复',
  '提前恢复后中断',
] as const) {
  test('三级分叉共享同一次执行 · ' + scenario, async () => {
    const begin = Promise.withResolvers<string>(),
      end = Promise.withResolvers<void>()
    const work: Turn[] = []
    const tree = await createTreesCore({
      model: 'demo',
      async execute(io) {
        work.push(io)
        if (work.length > 1) {
          await io.respond('接手')
          return
        }
        const id = await io.respond('在执行', [{ id: 'run', name: 'bash', args: {} }])
        assert.ok(id)
        await io.startCall('run')
        begin.resolve(id)
        await end.promise
        await io.finishCall('run', { state: 'done', text: '测试完成' })
      },
    })
    const a = tree.initialBranchId
    await tree.send({ to: a, text: '跑一次' })
    const record = await begin.promise
    const fork = await tree.fork({ from: { current: a, record }, task: '分析结果' })
    const b = fork.branchId
    assert.ok(fork.messageId)
    const shared = (await tree.history({ current: b })).at(-1)
    assert.ok(shared)
    const child = await tree.control({
      branch: b,
      kind: 'forkSegment',
      at: { view: shared.source, segment: shared.segment },
      guard: await tree.guard(b, 'forkSegment'),
    })
    const c = child.branchId
    assert.ok(c)
    const more = await tree.send({ to: b, text: '补充约束' })
    const interrupted = ['只停发起方', '依次停止', '提前恢复后中断'].includes(scenario)
    const paused = ['只停等待方', '依次停止'].includes(scenario)
    if (scenario === '取消单条') {
      await tree.control({
        branch: b,
        kind: 'cancelDelivery',
        messageId: more.messageId,
        guard: await tree.guard(b, 'cancelDelivery', more.messageId),
      })
      assert.equal((await tree.delivery(more.messageId)).state, 'cancelled')
    }
    if (paused || scenario.startsWith('提前恢复')) {
      await control(tree, b, 'stop')
      assert.equal(work[0].signal.aborted, false)
      if (!paused) await control(tree, b, 'drain')
    }
    const during = await tree.snapshot()
    assert.equal(during.branches[1].state, paused ? 'stopped' : 'waiting')
    assert.equal(during.branches[2].state, 'waiting')
    assert.equal(during.branches[2].origin?.branch, b)
    assert.equal(during.branches[2].origin?.record, record)
    assert.equal((await tree.delivery(fork.messageId)).state, 'queued')
    assert.equal(work.length, 1)
    if (interrupted) await control(tree, a, 'stop')
    assert.equal(work[0].signal.aborted, interrupted)
    if (!interrupted) end.resolve()
    await tree.idle()
    if (interrupted) end.resolve()
    const after = await tree.snapshot()
    assert.equal(after.branches[2].state, 'idle')
    assert.equal(after.branches[1].state, paused ? 'stopped' : 'idle')
    for (const current of [a, b, c]) {
      const rows = await tree.history({ current })
      const old = rows.find((r) => r.id === record)
      assert.equal(old?.calls?.[0].state, interrupted ? 'unknown' : 'done')
      assert.equal(!!old?.interrupted, interrupted)
    }
    if (paused) {
      assert.equal((await tree.delivery(fork.messageId)).state, 'queued')
      await control(tree, b, 'drain')
      await tree.idle()
    }
    const input = work.find((io) => io.branch === b)
    assert.ok(input)
    assert.deepEqual(
      input.records.slice(2).map((r) => r.text),
      scenario === '取消单条' ? ['分析结果'] : ['分析结果', '补充约束'],
    )
    assert.equal(work.filter((io) => io.branch === b).length, 1)
    assert.equal(work.filter((io) => io.branch === c).length, 0)
    assert.equal((await tree.history({ current: c })).length, 2)
    await tree.close()
  })
}
