import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type Commit,
  createTreesCore,
  type Line,
  type Material,
  type Tree,
} from '../../src/core/index.ts'

function range(r: Line) {
  return { view: r.source, firstSegment: r.segment, lastSegment: r.segment }
}
async function replace(tree: Tree, branch: string, r: Line, mode: 'omit' | 'summary' = 'summary') {
  return tree.control({
    kind: 'replace',
    branch,
    range: range(r),
    mode,
    guard: await tree.guard(branch, 'replace'),
  })
}
test('手动压缩锁定确认时的选区，等待执行结束才取完整背景，确认后排队内容不进摘要', async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  const materials: Material[] = []
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      if (!materials.length) {
        entered.resolve()
        await release.promise
      }
      await io.respond('回复')
    },
    async generate(m) {
      materials.push(m)
      return '概述'
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '选中这句' })
  await entered.promise
  const [one] = await tree.history({ current: a })
  const task = await replace(tree, a, one)
  assert.equal((await tree.operation(task.operationId))?.phase, 'running')
  await tree.send({ to: a, text: '后来的补充' })
  assert.equal(materials.length, 0)
  release.resolve()
  await tree.idle()
  assert.deepEqual(
    materials[0].records.map((r) => r.text),
    ['选中这句', '回复'],
  )
  assert.deepEqual(materials[0].selection, [one.id])
  assert.deepEqual(
    (await tree.history({ current: a })).map((r) => r.text),
    ['概述', '回复', '后来的补充', '回复'],
  )
  assert.equal((await tree.operation(task.operationId))?.phase, 'done')
  await tree.close()
})

test('失败挡住后项和消息，重试后即使原记录还在，节点重建也需重选', async () => {
  let attempts = 0
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      await io.respond('回应')
    },
    async generate() {
      if (!attempts++) throw Error('low')
      return '第一项'
    },
  })
  const a = tree.initialBranchId
  for (const text of ['开头', '随后']) {
    await tree.send({ to: a, text })
    await tree.idle()
  }
  const before = await tree.history({ current: a })
  const first = await replace(tree, a, before[0]),
    second = await replace(tree, a, before[2], 'omit')
  const msg = await tree.send({ to: a, text: '补充' })
  await tree.idle()
  assert.equal((await tree.operation(first.operationId))?.phase, 'failed')
  assert.equal((await tree.operation(second.operationId))?.phase, 'running')
  assert.equal((await tree.delivery(msg.messageId)).state, 'queued')
  await tree.control({
    kind: 'retryJob',
    jobId: first.operationId,
    branch: a,
    guard: await tree.guard(a, 'retryJob', first.operationId),
  })
  await tree.idle()
  assert.equal(attempts, 2)
  assert.equal((await tree.operation(second.operationId))?.error, 'stale_range')
  await tree.control({
    kind: 'cancelJob',
    jobId: second.operationId,
    branch: a,
    guard: await tree.guard(a, 'cancelJob', second.operationId),
  })
  await tree.idle()
  assert.equal((await tree.delivery(msg.messageId)).state, 'written')
  assert.deepEqual(
    (await tree.history({ current: a })).map((r) => r.text),
    ['第一项', '随后', '回应', '补充', '回应'],
  )
  await tree.close()
})

for (const kind of ['replace', 'sendSummary'] as const) {
  for (const [scenario, generated, stopped] of [
    ['停止保存失败，记录再次生成的尝试', false, false],
    ['停止保存失败，复用已生成的摘要', true, false],
    ['停止已保存，丢弃待写入的摘要', true, true],
  ] as const) {
    test(`${kind} ${scenario}`, async (t) => {
      const started = Promise.withResolvers<AbortSignal>()
      const answer = Promise.withResolvers<string>()
      const hold = Promise.withResolvers<void>()
      const stopSeen = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let calls = 0
      let confirm = false,
        pending: Commit | undefined
      const includes = (c: Commit, id: string) =>
        c.events.some((e) => e.table === 'operations' && e.key === id)
      const tree = await createTreesCore({
        model: 'm',
        maxCalls: 5,
        storage: {
          async confirmChange(c) {
            if (includes(c, 'rename')) await hold.promise
            if (includes(c, 'stop')) {
              stopSeen.resolve()
              await release.promise
              pending = c
              if (kind === 'sendSummary') return { kind: 'unknown' }
              if (!stopped) return { kind: 'rejected', reason: 'full' }
            }
            return { kind: 'committed', changeId: c.changeId, version: c.version }
          },
          async resolveChange() {
            if (!confirm || !pending) return { kind: 'unknown' }
            return stopped
              ? { kind: 'committed', changeId: pending.changeId, version: pending.version }
              : { kind: 'rejected', reason: 'full' }
          },
        },
        sessionId: 'test',
        initialState: null,
        async execute(io) {
          await io.respond('答复')
        },
        async generate(_, signal) {
          if (++calls > 1) return '再次生成'
          started.resolve(signal)
          return answer.promise
        },
      })
      t.after(() => tree.close())
      const branch = tree.initialBranchId
      const to = (await tree.fork({ from: { start: branch } })).branchId
      await tree.send({ to: branch, text: '原文' })
      await tree.idle()
      const [line] = await tree.history({ current: branch })
      const job = await tree.control({
        branch,
        guard: await tree.guard(branch, kind),
        range: range(line),
        ...(kind === 'replace' ? { kind } : { kind, to }),
      })
      const signal = await started.promise
      // Hold the writer so a finished summary is still waiting for its turn to commit.
      const rename = tree.control({
        branch,
        kind: 'rename',
        name: '改名',
        operationId: 'rename',
        guard: await tree.guard(branch, 'rename'),
      })
      if (generated) answer.resolve('已生成')
      await new Promise<void>((resolve) => setImmediate(resolve))
      const stop = tree.control({
        branch,
        kind: 'stop',
        operationId: 'stop',
        guard: await tree.guard(branch, 'stop'),
      })
      hold.resolve()
      await rename
      await stopSeen.promise
      assert.ok(signal.aborted)
      assert.equal(calls, 1)
      release.resolve()
      if (kind === 'sendSummary') {
        await assert.rejects(stop, /storage_unknown/)
        assert.equal(calls, 1)
        confirm = true
        if (stopped) await tree.reconcile()
        else await assert.rejects(tree.reconcile(), /storage_rejected/)
      } else if (stopped) await stop
      else await assert.rejects(stop, /storage_rejected/)
      await tree.idle()
      const op = await tree.operation(job.operationId)
      if (stopped) {
        assert.equal(op?.phase, 'cancelled')
        assert.equal(calls, 1)
        assert.equal((await tree.snapshot()).allowance?.used, 2)
        assert.deepEqual(
          (await tree.history({ current: branch })).map((x) => x.text),
          ['原文', '答复'],
        )
        assert.deepEqual(await tree.history({ current: to }), [])
        return
      }
      assert.equal(op?.phase, 'done')
      assert.equal(calls, generated ? 1 : 2)
      assert.equal(op.attempt, calls)
      assert.equal((await tree.snapshot()).allowance?.used, 1 + calls + Number(kind === 'sendSummary'))
      assert.deepEqual(
        (await tree.history({ current: kind === 'sendSummary' ? to : branch })).map((x) => x.text),
        [generated ? '已生成' : '再次生成', ...(kind === 'sendSummary' ? ['答复'] : [])],
      )
    })
  }

  test(`同一分支重建 ${kind} 后，旧的分支停止和全会话确认都不能取消新任务`, async (t) => {
    const started = [Promise.withResolvers<AbortSignal>(), Promise.withResolvers<AbortSignal>()]
    let calls = 0
    const tree = await createTreesCore({
      model: 'm',
      async execute(io) {
        await io.respond('回复')
      },
      async generate(_, signal) {
        started[calls++].resolve(signal)
        return new Promise<string>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        )
      },
    })
    t.after(() => tree.close())
    const branch = tree.initialBranchId
    const to = (await tree.fork({ from: { start: branch } })).branchId
    await tree.send({ to: branch, text: '材料' })
    await tree.idle()
    const [first] = await tree.history({ current: branch })
    const submit = async (focus: string) =>
      tree.control({
        ...(kind === 'replace' ? { kind } : { kind, to }),
        branch,
        range: range(first),
        focus,
        guard: await tree.guard(branch, kind),
      })
    const old = await submit('数字')
    await started[0].promise
    const stop = { kind: 'stop', branch, guard: await tree.guard(branch, 'stop') } as const
    const preview = await tree.impact()
    await tree.control({
      kind: 'cancelJob',
      branch,
      jobId: old.operationId,
      guard: await tree.guard(branch, 'cancelJob', old.operationId),
    })
    await tree.idle()
    const current = await submit('日期')
    const signal = await started[1].promise
    await assert.rejects(tree.control(stop), /stale_action/)
    await assert.rejects(tree.pauseAll(preview.guard), /impact_changed/)
    assert.equal(signal.aborted, false)
    assert.equal((await tree.operation(current.operationId))?.phase, 'running')
    await tree.control({ ...stop, guard: await tree.guard(branch, 'stop') })
    await tree.idle()
    assert.equal(signal.aborted, true)
    assert.equal((await tree.operation(current.operationId))?.phase, 'cancelled')
  })
}

test('摘要发送只读旧选区，确认时的发送位置和接收位置彼此独立；停止时不允许迟到投递', async () => {
  const materials: Material[] = []
  const hold = Promise.withResolvers<string>(),
    started = Promise.withResolvers<void>()
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      await io.respond('回应')
    },
    async generate(m) {
      materials.push(m)
      if (materials.length === 2) {
        started.resolve()
        return hold.promise
      }
      return '任务交接'
    },
  })
  const a = tree.initialBranchId
  for (const text of ['选区', '背景']) {
    await tree.send({ to: a, text })
    await tree.idle()
  }
  const [selected] = await tree.history({ current: a })
  const { branchId: to } = await tree.fork({ from: { start: a } })
  await replace(tree, a, selected, 'omit')
  const sentAt = (await tree.snapshot()).branches[0].tip
  const action = {
    kind: 'sendSummary',
    branch: a,
    to,
    guard: await tree.guard(a, 'sendSummary'),
    range: range(selected),
  } as const
  const receipt = await tree.control({ ...action, operationId: 'origin' })
  await tree.idle()
  const messageId = (await tree.operation(receipt.operationId))?.result?.messageId
  assert.ok(messageId)
  assert.deepEqual(await tree.control({ ...action, operationId: 'origin' }), receipt)
  const delivery = await tree.delivery(messageId)
  assert.deepEqual(delivery.sentAt, sentAt)
  assert.ok(delivery.reference)
  assert.equal(
    (await tree.read({ path: { contextOf: delivery.reference.source } })).source,
    selected.source,
  )
  assert.deepEqual(
    (await tree.history({ source: delivery.reference.source })).map((r) => r.id),
    materials[0].selection,
  )
  assert.equal(delivery.receivedAt?.branch, to)
  assert.deepEqual(
    materials[0].records.map((r) => r.text),
    ['选区', '回应'],
  )
  const cancelled = await tree.control(action)
  await started.promise
  await tree.control({ branch: a, kind: 'stop', guard: await tree.guard(a, 'stop') })
  await tree.idle()
  hold.resolve('迟到')
  assert.equal((await tree.operation(cancelled.operationId))?.phase, 'cancelled')
  assert.deepEqual(
    (await tree.history({ current: to })).map((r) => r.text),
    ['任务交接', '回应'],
  )
  await tree.close()
})
for (const decision of ['retryJob', 'cancelJob'] as const) {
  test('先压晚段失败，早段等到用户决定后读取相应背景 · ' + decision, async () => {
    const materials: Material[] = []
    const ready = Promise.withResolvers<void>(),
      late = Promise.withResolvers<string>()
    const tree = await createTreesCore({
      model: 'demo',
      async execute(io) {
        await io.respond('答复')
      },
      async generate(m) {
        materials.push(m)
        if (materials.length === 1) throw Error('失败')
        if (m.records[0].id === m.selection[0]) {
          ready.resolve()
          return late.promise
        }
        return '晚段摘要'
      },
    })
    const a = tree.initialBranchId
    for (const text of ['早段', '晚段']) {
      await tree.send({ to: a, text })
      await tree.idle()
    }
    const rows = await tree.history({ current: a })
    const first = await replace(tree, a, rows[2])
    const next = await replace(tree, a, rows[0])
    const msg = await tree.send({ to: a, text: '保留排队' })
    await tree.idle()
    assert.equal(materials.length, 1)
    assert.equal((await tree.operation(first.operationId))?.phase, 'failed')
    assert.equal((await tree.operation(next.operationId))?.phase, 'running')
    await tree.control({
      branch: a,
      kind: decision,
      jobId: first.operationId,
      guard: await tree.guard(a, decision, first.operationId),
    })
    await ready.promise
    assert.equal((await tree.delivery(msg.messageId)).state, 'queued')
    assert.deepEqual(materials.at(-1)?.selection, [rows[0].id, rows[1].id])
    assert.deepEqual(
      materials.at(-1)?.records.map((r) => r.text),
      ['早段', '答复', ...(decision === 'retryJob' ? ['晚段摘要'] : ['晚段', '答复'])],
    )
    late.resolve('早段摘要')
    await tree.idle()
    assert.equal((await tree.delivery(msg.messageId)).state, 'written')
    assert.equal((await tree.operation(next.operationId))?.phase, 'done')
    await tree.close()
  })
}

test('选完未确认时追加到同一段，发送仍用旧区间，压缩用确认时完整段，后来的新段不扩大选区', async () => {
  const start = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  const materials: Material[] = []
  let count = 0
  const tree = await createTreesCore({
    model: 'demo',
    async execute(io) {
      if (++count === 1) {
        start.resolve()
        await release.promise
      }
      await io.respond('回应')
    },
    async generate(m) {
      materials.push(m)
      return '已整理'
    },
  })
  const a = tree.initialBranchId
  const b = (await tree.fork({ from: { start: a } })).branchId
  await tree.send({ to: a, text: '开头' })
  await start.promise
  const [first] = await tree.history({ current: a })
  release.resolve()
  await tree.idle()
  await tree.send({ to: a, text: '另一段' })
  await tree.idle()
  const rows = await tree.history({ current: a })
  const sent = await tree.control({
    branch: a,
    kind: 'sendSummary',
    to: b,
    range: range(first),
    guard: await tree.guard(a, 'sendSummary'),
  })
  await tree.idle()
  await replace(tree, a, first)
  await tree.idle()
  assert.deepEqual(materials[0].selection, [first.id])
  assert.deepEqual(
    materials[1].selection,
    rows.slice(0, 2).map((r) => r.id),
  )
  assert.deepEqual(
    materials[1].records.map((r) => r.id),
    rows.map((r) => r.id),
  )
  const key = (await tree.operation(sent.operationId))?.result?.messageId
  assert.ok(key)
  const letter = await tree.delivery(key)
  assert.equal(letter.sentAt?.record, rows[3].id)
  assert.equal(letter.reference?.last, first.node)
  await assert.rejects(replace(tree, a, first), /stale_range/)
  assert.deepEqual(
    (await tree.history({ current: a })).map((r) => r.text),
    ['已整理', '另一段', '回应'],
  )
  await tree.close()
})

test('摘要完整背景超限保留原文，明确主动省略仍能提交且原文和原分叉点可查', async () => {
  let generated = 0
  const tree = await createTreesCore({
    model: 'demo',
    measure: (p) => (p.purpose === 'summary' ? { input: p.records.length, limit: 3 } : {}),
    async execute(io) {
      await io.respond('响应')
    },
    async generate() {
      generated++
      return '提要'
    },
  })
  const a = tree.initialBranchId
  for (const text of ['A', 'B E104', 'C', 'D']) {
    await tree.send({ to: a, text })
    await tree.idle()
  }
  const before = await tree.history({ current: a })
  const first = await replace(tree, a, before[2])
  await tree.idle()
  assert.equal((await tree.operation(first.operationId))?.error, 'material_too_large')
  assert.deepEqual(await tree.history({ current: a }), before)
  await tree.control({
    kind: 'cancelJob',
    branch: a,
    jobId: first.operationId,
    guard: await tree.guard(a, 'cancelJob', first.operationId),
  })
  await tree.control({
    kind: 'replace',
    branch: a,
    range: { ...range(before[2]), lastSegment: before[4].segment },
    mode: 'omit',
    guard: await tree.guard(a, 'replace'),
  })
  const after = await tree.history({ current: a })
  assert.equal(generated, 0)
  assert.deepEqual(
    after.map((r) => r.kind),
    ['message', 'response', 'omit', 'message', 'response'],
  )
  const note = after[2]
  assert.equal(new Set(after.map((r) => r.segment)).size, 3)
  assert.deepEqual(
    (await tree.read({ range: { originalOf: note.id } })).lines?.map((r) => r.id),
    before.slice(2, 6).map((r) => r.id),
  )
  assert.deepEqual(await tree.search({ term: 'E104', scope: { current: a } }), [])
  assert.equal(
    (await tree.search({ term: 'E104', scope: { current: a }, references: true }))[0]?.record,
    before[2].id,
  )
  const old = (await tree.fork({ from: { source: before[0].source, record: before[3].id } })).branchId
  const clean = (await tree.fork({ from: { current: a, record: note.id } })).branchId
  assert.deepEqual(
    (await tree.history({ current: old })).map((r) => r.id),
    before.slice(0, 4).map((r) => r.id),
  )
  assert.deepEqual(
    (await tree.history({ current: clean })).map((r) => r.id),
    after.slice(0, 3).map((r) => r.id),
  )
  await tree.close()
})
test('原执行停止时同时取消等待中的替换与摘要投递，恢复只处理用户保留的队列', async () => {
  const ready = Promise.withResolvers<string>()
  let count = 0,
    generated = 0
  const tree = await createTreesCore({
    model: 'demo',
    async execute(io) {
      if (++count === 2) {
        const id = await io.respond('未结束')
        assert.ok(id)
        ready.resolve(id)
        return new Promise<void>(() => {})
      }
      await io.respond('收到')
    },
    async generate() {
      generated++
      return '摘要'
    },
  })
  const a = tree.initialBranchId,
    b = (await tree.fork({ from: { start: a } })).branchId
  await tree.send({ to: a, text: '旧任务' })
  await tree.idle()
  await tree.send({ to: a, text: '新任务' })
  await ready.promise
  const rows = await tree.history({ current: a })
  const old = await tree.send({ to: a, text: '应取消' })
  const retained = await tree.send({ to: a, text: '保留' })
  const one = await replace(tree, a, rows[0], 'omit'),
    two = await replace(tree, a, rows[2])
  const letter = await tree.control({
    branch: a,
    kind: 'sendSummary',
    range: range(rows[2]),
    to: b,
    guard: await tree.guard(a, 'sendSummary'),
  })
  await tree.control({ branch: a, kind: 'stop', guard: await tree.guard(a, 'stop') })
  await tree.send({ to: a, text: '后来' })
  await tree.idle()
  for (const item of [one, two, letter])
    assert.equal((await tree.operation(item.operationId))?.phase, 'cancelled')
  assert.equal(count, 2)
  assert.equal((await tree.delivery(retained.messageId)).state, 'queued')
  await tree.control({
    branch: a,
    kind: 'cancelDelivery',
    messageId: old.messageId,
    guard: await tree.guard(a, 'cancelDelivery', old.messageId),
  })
  await tree.control({ branch: a, kind: 'drain', guard: await tree.guard(a, 'drain') })
  await tree.idle()
  assert.deepEqual(
    (await tree.history({ current: a })).slice(-3).map((r) => r.text),
    ['保留', '后来', '收到'],
  )
  assert.equal(generated, 0)
  assert.equal(count, 3)
  assert.deepEqual(await tree.history({ current: b }), [])
  assert.equal((await tree.replacements(a)).length, 0)
  await tree.close()
})
