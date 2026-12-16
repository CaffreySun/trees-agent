import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore } from '../../src/core/index.ts'

test('分支自动往返共用调用额度，补充额度不重启分支，继续仅由人选择', async () => {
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
          name: 'send_branch',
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
