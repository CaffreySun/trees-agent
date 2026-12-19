import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore, type Turn } from '../../src/core/index.ts'

async function report(
  io: Turn,
  n: number,
  path: string,
  text: string,
  state: 'error' | 'done' = 'error',
) {
  const id = 'tool-' + n
  await io.respond('', [{ id, name: 'read', args: { path } }])
  await io.startCall(id)
  await io.finishCall(id, { state, text })
}

test('仅连续相同的完整失败暂停当前分支，参数、结果、成功和人工继续都能打断重复', async () => {
  let attempts = 0
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      if (io.branch !== a || attempts >= 11) {
        await io.respond('完成')
        return
      }
      const n = ++attempts
      await report(io, n, n <= 2 ? 'a' : 'b', n <= 4 ? '没有文件' : '无权限', n === 7 ? 'done' : 'error')
    },
  })
  const a = tree.initialBranchId
  const b = (await tree.fork({ from: { start: a } })).branchId
  await tree.send({ to: a, text: '检查' })
  await tree.idle()
  assert.equal(attempts, 10)
  const stopped = (await tree.snapshot()).branches.find((x) => x.id === a)
  assert.equal(stopped?.stopped, 'repeated_tool_failure')
  assert.ok(stopped.next)
  assert.equal(stopped.interrupted, undefined)
  await tree.send({ to: b, text: '其他工作' })
  await tree.idle()
  assert.equal((await tree.history({ current: b })).at(-1)?.text, '完成')
  await tree.control({ branch: a, kind: 'continue', guard: await tree.guard(a, 'continue') })
  await tree.idle()
  assert.equal((await tree.history({ current: a })).at(-1)?.text, '完成')
  await tree.close()
})

test('第三次失败前收到新要求，优先处理补充消息', async () => {
  let runs = 0
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      if (++runs === 3) await tree.send({ to: io.branch, text: '新要求' })
      if (runs <= 5) await report(io, runs, 'x', '不存在')
      else await io.respond('已处理')
    },
  })
  const to = tree.initialBranchId
  await tree.send({ to, text: '查文件' })
  await tree.idle()
  assert.equal(runs, 6)
  assert.equal((await tree.history({ current: to })).at(-1)?.text, '已处理')
  await tree.close()
})

test('分支只反复互发相同回执时暂停，已投递的消息仍可追溯，变化的回执不中断', async () => {
  for (const repeat of [true, false]) {
    let a = '',
      b = '',
      sent = 0
    const tree = await createTreesCore({
      model: 'm',
      async execute(io) {
        if (io.records.at(-1)?.kind !== 'message' || sent >= 12) {
          await io.respond('已发送')
          return
        }
        const id = 'send-' + ++sent
        const to = io.branch === a ? b : a
        const message = { text: repeat ? '已收到' : '处理第' + sent + '项' }
        await io.respond('', [{ id, name: 'send_to_trees_branch', args: { to, message } }])
        await io.startCall(id)
        await io.invoke(id)
      },
    })
    a = tree.initialBranchId
    b = (await tree.fork({ from: { start: a } })).branchId
    await tree.send({ to: a, text: '开始' })
    await tree.idle()
    const s = await tree.snapshot()
    assert.equal(
      s.branches.some((x) => x.stopped === 'repeated_send'),
      repeat,
    )
    if (repeat) assert.ok(sent < 12)
    else assert.equal(sent, 12)
    assert.equal(s.relations.filter((m) => m.actor === 'agent').length, sent)
    await tree.close()
  }
})

test('无新输入时反复发送同一消息只暂停发件分支，不重放或取消已有投递', async () => {
  let sent = 0,
    to = ''
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      if (sent >= 8) return void (await io.respond('结束'))
      const id = 'send-' + ++sent
      await io.respond('', [
        { id, name: 'send_to_trees_branch', args: { to, message: { text: '同一通知' } } },
      ])
      await io.startCall(id)
      await io.invoke(id)
    },
  })
  const from = tree.initialBranchId
  to = (await tree.fork({ from: { start: from } })).branchId
  await tree.control({ kind: 'stop', branch: to, guard: await tree.guard(to, 'stop') })
  await tree.send({ to: from, text: '告诉他' })
  await tree.idle()
  const s = await tree.snapshot()
  assert.equal(s.branches.find((b) => b.id === from)?.stopped, 'repeated_send')
  assert.equal(s.branches.find((b) => b.id === to)?.stopped, 'user_stop')
  assert.equal(sent, 4)
  assert.equal(s.branches.find((b) => b.id === to)?.queue.length, sent)
  await tree.close()
})

test('主动设置上限后分支共用额度，补充额度不重启分支，继续仅由人选择', async () => {
  const runs: string[] = []
  let a = '',
    b = '',
    reply = true
  const tree = await createTreesCore({
    model: 'm',
    maxCalls: 3,
    async execute(io) {
      runs.push(io.branch)
      if (runs.length > 6 || !reply) {
        await io.respond('结束')
        return
      }
      await io.respond('', [
        {
          id: 'sent',
          name: 'send_to_trees_branch',
          args: { to: io.branch === a ? b : a, message: { text: '复核' } },
        },
      ])
      await io.startCall('sent')
      await io.invoke('sent')
    },
  })
  a = tree.initialBranchId
  b = (await tree.fork({ from: { start: a } })).branchId
  await tree.send({ to: a, text: '开始' })
  await tree.idle()
  const first = await tree.snapshot()
  assert.equal(runs.length, 3)
  assert.equal(first.allowance?.used, 3)
  assert.ok(first.branches.some((x) => x.stopped === 'call_limit'))
  const guard = first.allowance?.guard
  assert.ok(guard)
  await tree.grant(guard)
  await assert.rejects(tree.grant(guard), /stale_action/)
  await tree.idle()
  assert.equal(runs.length, 3)
  reply = false
  const paused = first.branches.find((x) => x.stopped === 'call_limit' && x.next)
  assert.ok(paused)
  await tree.control({
    kind: 'continue',
    branch: paused.id,
    guard: await tree.guard(paused.id, 'continue'),
  })
  await tree.idle()
  assert.equal(runs.length, 4)
  await tree.close()
})
