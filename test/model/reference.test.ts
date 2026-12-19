import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { inspect, live } from '../support/model.ts'

test('定向长消息需显式接收，收件分支从引用逐页读到校验词', async (t) => {
  const { options, profile, packets } = live(t, 14)
  const app = await openTrees({
    ...options,
    pageChars: 115,
    connections: [profile, { ...profile, id: 'small', maxBatchBytes: 64 }],
  })
  try {
    const s = await app.sessions.create({ name: '原文引用' })
    const a = s.initialBranchId
    const to = (await s.fork({ from: { start: a }, model: 'small', name: '复核' })).branchId
    const raw =
      '这是一次只读校验。请先逐页读到原文末尾，禁止猜测缺失内容，不改文件，不调用命令，不向其他分支发消息。以下为测试记录。项目在周一确认三个样本的入库状态。第一组只有颜色和重量，未提供数量。第二组缺一个标签，周二收到更新，工作人员补交了标签，仍需核对日期。第三组在周三重新登记并完成核对。周四有两名审核人员分别复查，发现没有额外数据，请保留原记录，等待负责人确认是否重开样本。记录仅用于校验阅读完整性，不需要你处理这些样本。请只回答本条原文最后指定的校验词。校验词为云杉-4921'
    await s.send({
      to: a,
      text:
        '只调用一次 send_to_trees_branch，向分支 ' +
        to +
        ' 发送下面整段原文（message.text，逐字复制，去掉外层引号），发完只回复已发送。\n「' +
        raw +
        '」',
    })
    await s.idle()
    const from = await inspect(t, s, a)
    assert.equal(
      from.calls.filter((c) => c.name === 'send_to_trees_branch' && c.state === 'done').length,
      1,
    )
    const target = (await s.snapshot()).branches.find((b) => b.id === to)
    assert.equal(target?.queue.length, 1)
    const id = target.queue[0]
    const pending = await s.delivery(id)
    assert.equal(pending.actor, 'agent')
    assert.equal(pending.text, raw)
    assert.equal(pending.state, 'queued')
    assert.equal(target.overflow?.referenceId, id)
    assert.deepEqual(await s.history({ current: to }), [])
    const before = packets.length
    const request = {
      kind: 'acceptReference' as const,
      branch: to,
      messageId: id,
      confirmed: true as const,
      guard: await s.guard(to, 'acceptReference', id),
    }
    await s.control(request)
    await s.idle()
    const receiver = await inspect(t, s, to)
    const first = JSON.stringify(packets[before]?.messages)
    assert.ok(
      first.includes(id) &&
        first.includes('attachment') &&
        !first.includes('云杉') &&
        !first.includes('只读校验'),
    )
    assert.equal((await s.delivery(id)).receivedAs, 'reference')
    const progress = await s.referenceProgress(id)
    t.diagnostic(
      JSON.stringify({
        pages: progress.pages.length,
        confirmed: progress.confirmed,
        total: progress.total,
      }),
    )
    assert.equal(progress.total, Array.from(raw).length)
    assert.equal(progress.confirmed, progress.total)
    assert.equal(progress.returned, progress.total)
    assert.ok(progress.pages.length >= 3)
    assert.equal(
      receiver.calls
        .filter((c) => c.name === 'read_tree' && c.state === 'done')
        .map((c) => c.text)
        .join(''),
      raw,
    )
    assert.match(receiver.answer, /云杉-4921/)
    await assert.rejects(s.control(request), /stale_action/)
  } finally {
    await app.close()
  }
})
