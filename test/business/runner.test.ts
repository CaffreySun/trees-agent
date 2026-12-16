import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore, type Tree, type Turn } from '../../src/core/index.ts'

async function act(tree: Tree, branch: string, kind: 'stop' | 'continue' | 'resume' | 'drain') {
  return tree.control({ kind, branch, guard: await tree.guard(branch, kind) })
}
test('停等待者再恢复必须等原响应，共享结束时只处理自己的任务', async () => {
  const inputs: Turn[] = [],
    entered = Promise.withResolvers<string>(),
    release = Promise.withResolvers<void>()
  const tree = await createTreesCore({
    model: 'test',
    async execute(io) {
      inputs.push(io)
      if (inputs.length === 1) {
        const record = await io.respond('检索中')
        assert.ok(record)
        entered.resolve(record)
        await release.promise
        await io.respond('检索完毕')
      } else await io.respond('已完成')
    },
  })
  const current = tree.initialBranchId
  await tree.send({ to: current, text: '核实' })
  const record = await entered.promise
  const { branchId: b } = await tree.fork({ from: { current, record }, task: '复核' })
  await tree.fork({ from: { current: b, record } })
  await act(tree, b, 'stop')
  assert.equal(inputs[0].signal.aborted, false)
  await act(tree, b, 'drain')
  assert.equal((await tree.snapshot()).branches[1].state, 'waiting')
  assert.equal(inputs.length, 1)
  release.resolve()
  await tree.idle()
  assert.deepEqual(
    inputs.map((i) => i.branch),
    [current, b],
  )
  assert.deepEqual(
    inputs[1].records.map((x) => x.text),
    ['核实', '检索中检索完毕', '复核'],
  )
  await tree.close()
})

test('停止发起方立即放弃不响应取消的调用，旧回调不能写进后继；继续首轮不消耗排队消息', async () => {
  const turns: Turn[] = [],
    entered = Promise.withResolvers<string>()
  const tree = await createTreesCore({
    model: 'test',
    async execute(io) {
      turns.push(io)
      if (turns.length === 1) {
        const record = await io.respond('前半段')
        assert.ok(record)
        entered.resolve(record)
        await new Promise(() => {})
      } else await io.respond('完成')
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '原任务' })
  const record = await entered.promise
  const { branchId: b } = await tree.fork({ from: { current: a, record }, task: '自己的任务' })
  const q = await tree.send({ to: a, text: '排队' })
  const old = await tree.guard(a, 'stop')
  await act(tree, a, 'stop')
  assert.equal(turns[0].signal.aborted, true)
  assert.equal(await turns[0].respond('迟到的回答'), false)
  const resume = await tree.guard(a, 'continue')
  await tree.control({ kind: 'continue', guard: resume, branch: a })
  await assert.rejects(tree.control({ kind: 'continue', guard: resume, branch: a }), /stale_action/)
  await tree.idle()
  assert.deepEqual(
    turns.filter((t) => t.branch === a).map((io) => io.records.map((r) => r.text)),
    [['原任务'], ['原任务', '前半段'], ['原任务', '前半段', '完成', '排队']],
  )
  assert.equal(turns.find((t) => t.branch === b)?.records[1].interrupted, true)
  assert.equal((await tree.delivery(q.messageId)).state, 'written')
  await assert.rejects(tree.control({ kind: 'stop', guard: old, branch: a }), /stale_action/)
  await tree.close()
})

const calls = ['read', 'edit', 'write'].map((name, i) => ({
  id: 'call-' + i,
  name,
  args: { path: 'notes' },
}))
test('一组工具乱序完成后只续发一次；等待方不接管工具；切模型只影响下一次', async () => {
  const turns: Turn[] = []
  const tree = await createTreesCore({
    model: 'small',
    async execute(io) {
      turns.push(io)
      if (turns.length !== 1) {
        await io.respond('回答')
        return
      }
      const record = await io.respond('', calls)
      assert.ok(record)
      await tree.fork({ from: { current: io.branch, record } })
      await tree.control({
        branch: io.branch,
        kind: 'model',
        model: 'large',
        guard: await tree.guard(io.branch, 'model'),
      })
      for (const call of calls) assert.equal(await io.startCall(call.id), true)
      for (const call of calls.toReversed())
        await io.finishCall(call.id, { text: call.name, state: call.name === 'edit' ? 'error' : 'done' })
    },
  })
  await tree.send({ to: tree.initialBranchId, text: '先检查再执行' })
  await tree.idle()
  assert.deepEqual(
    turns.map((t) => t.model),
    ['small', 'large'],
  )
  assert.deepEqual(
    turns[1].records[1].calls?.map((c) => c.text),
    ['read', 'edit', 'write'],
  )
  assert.deepEqual(
    turns[1].records[1].calls?.map((c) => c.state),
    ['done', 'error', 'done'],
  )
  await tree.close()
})

test('保存工具结果时收到停止，立刻中止外部调用，仍按已确认结果收尾', async () => {
  const blocked = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  let signal: AbortSignal | undefined
  const tree = await createTreesCore({
    sessionId: 'x',
    initialState: null,
    model: 'm',
    storage: {
      async confirmChange(c) {
        if (
          c.put.some(
            (x) => x.table === 'records' && 'calls' in x.value && x.value.calls?.[0].state === 'done',
          )
        ) {
          blocked.resolve()
          await release.promise
        }
        return { kind: 'committed', version: c.version, changeId: c.changeId }
      },
      async resolveChange() {
        return { kind: 'unknown' }
      },
    },
    async execute(io) {
      signal = io.signal
      await io.respond('', calls)
      await io.startCall('call-0')
      await io.startCall('call-1')
      await io.finishCall('call-0', { text: '已经返回', state: 'done' })
      await io.finishCall('call-1', { text: '迟到', state: 'done' })
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '请求' })
  await blocked.promise
  const guard = await tree.guard(a, 'stop')
  const stop = tree.control({ branch: a, kind: 'stop', guard })
  const aborted = signal?.aborted
  release.resolve()
  await stop
  await tree.idle()
  assert.equal(aborted, true)
  assert.deepEqual(
    (await tree.history({ current: a }))[1].calls?.map((c) => c.state),
    ['done', 'unknown', 'skipped'],
  )
  await tree.close()
})

test('登记请求的保存结果未知，核对完成也不擅自重放，能从已写入进度继续', async () => {
  let resolve = false
  const turns: Turn[] = []
  const tree = await createTreesCore({
    sessionId: 'lost',
    model: 'm',
    initialState: null,
    storage: {
      async confirmChange(c) {
        if (c.version === 3) return { kind: 'unknown' }
        return { kind: 'committed', version: c.version, changeId: c.changeId }
      },
      async resolveChange(_, key) {
        return resolve ? { kind: 'committed', version: 3, changeId: key } : { kind: 'unknown' }
      },
    },
    async execute(io) {
      turns.push(io)
      await io.respond('成功')
    },
  })
  const a = tree.initialBranchId
  const sent = await tree.send({ to: a, text: '只有一次' })
  await assert.rejects(tree.idle(), /storage_unknown/)
  assert.equal((await tree.snapshot()).storagePending, true)
  assert.equal((await tree.delivery(sent.messageId)).state, 'queued')
  resolve = true
  await tree.reconcile()
  assert.equal((await tree.delivery(sent.messageId)).state, 'written')
  assert.equal((await tree.snapshot()).branches[0].state, 'stopped')
  assert.equal(turns.length, 0)
  await act(tree, a, 'continue')
  await tree.idle()
  assert.deepEqual(
    turns.map((t) => t.records.map((x) => x.text)),
    [['只有一次']],
  )
  await tree.close()
})

test('未记录发送目标时不消费额度或队列，显式选择另一模型的分支独立生效', async () => {
  let target: string | undefined
  const sent: string[] = []
  const tree = await createTreesCore({
    model: 'same',
    maxCalls: 5,
    modelTarget(model) {
      return model === 'other' ? 'second' : target
    },
    async execute(io) {
      sent.push(io.model)
      await io.respond('done')
    },
  })
  const branch = tree.initialBranchId
  const initial = await tree.guard(branch, 'model')
  target = 'first'
  const msg = await tree.send({ to: branch, text: '稍后核对' })
  await tree.idle()
  const before = await tree.snapshot()
  assert.equal(before.branches[0].stopped, 'model_target_changed')
  assert.equal(before.allowance?.used, 0)
  assert.equal((await tree.delivery(msg.messageId)).state, 'queued')
  await assert.rejects(
    tree.control({ branch, kind: 'model', model: 'same', guard: initial }),
    /stale_action/,
  )
  const child = await tree.fork({ from: { start: branch }, task: '明确选另一项', model: 'other' })
  await tree.idle()
  assert.deepEqual(sent, ['other'])
  assert.equal(
    (await tree.snapshot()).branches.find((b) => b.id === child.branchId)?.modelTarget,
    'second',
  )
  await tree.control({ branch, kind: 'model', model: 'same', guard: await tree.guard(branch, 'model') })
  await tree.idle()
  assert.deepEqual(sent, ['other'])
  await act(tree, branch, 'drain')
  await tree.idle()
  assert.deepEqual(sent, ['other', 'same'])
  await tree.close()
})
