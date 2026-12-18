import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Line } from '../../src/core/index.ts'
import { openTrees } from '../../src/sdk/index.ts'
import { assignment, authorized } from '../support/authorized.ts'
import { active, gated, until } from '../support/gated.ts'
import { inspect, live } from '../support/model.ts'
import { command } from '../support/timeout.ts'

function segment(r: Line) {
  return { view: r.source, firstSegment: r.segment, lastSegment: r.segment }
}

test('手工整段操作与真实流并行，停止等待方不影响检索，重启后按意愿续接', async (t) => {
  const { options, packets } = live(t, 38)
  const sample = authorized(t, 'manual')
  assert.ok(options.fetch)
  const gate = gated(options.fetch)
  const create = () => openTrees({ ...options, ...sample.access, fetch: gate.fetch })
  let app = await create()
  try {
    let s = await app.sessions.create({ name: '超时排查 · 手工' })
    const root = s.initialBranchId
    const control = async (branch: string, kind: 'stop' | 'continue' | 'drain') =>
      s.control({ kind, branch, guard: await s.guard(branch, kind) })
    async function split(branch: string, end: Line, name: string) {
      const result = await s.control({
        kind: 'forkSegment',
        branch,
        guard: await s.guard(branch, 'forkSegment'),
        at: { view: end.source, segment: end.segment },
        name,
      })
      assert.ok(result.branchId)
      return result.branchId
    }
    const state = async (id: string) => (await s.snapshot()).branches.find((b) => b.id === id)
    const history = (current: string) => s.history({ current })
    await s.send({ to: root, text: assignment })
    await s.idle()
    const start = (await history(root)).at(-1)
    assert.ok(start?.kind === 'response')
    const code = await split(root, start, '实现'),
      qa = await split(root, start, '接口验证'),
      other = await split(root, start, '接口测试')
    const releaseCode = gate.hold(code)
    const releaseQa = gate.hold(qa)
    await s.send({
      to: code,
      text: '用 read 查 client.mjs 和 policy.mjs，只说明原因、等我授权，不改文件，不派任务，不执行命令。',
    })
    await s.send({
      to: qa,
      text:
        '用 read 读 request.log，然后只执行一次 ' +
        command +
        '，原样保留检索与命令结果，简短说明测试状况，暂不发消息。',
    })
    const [reading] = await Promise.all([active(s, qa), active(s, code)])
    const review = await split(qa, reading, '复核')
    assert.equal((await state(review))?.state, 'waiting')
    await control(review, 'stop')
    assert.equal((await state(qa))?.state, 'running')
    releaseQa()
    await until(async () => {
      const b = await state(qa)
      return b?.state === 'idle' && !b.next && !b.queue.length
    }, '日志与测试')
    const tested = await inspect(t, s, qa)
    const log = tested.rows.find((r) =>
      r.calls?.some((c) => c.name === 'read' && c.text?.includes('code=E104')),
    )
    assert.ok(log)
    assert.equal(
      tested.calls.filter((c) => c.name === 'read' && c.text?.includes('code=E104')).length,
      1,
    )
    assert.equal(tested.calls.filter((c) => c.name === 'bash').length, 1)
    const shared = (await history(review)).at(-1)
    assert.equal(shared?.id, reading.id)
    assert.deepEqual(shared?.calls, tested.rows.find((r) => r.id === reading.id)?.calls)
    assert.equal(shared?.inProgress, undefined)
    const range = segment(log)
    const send = await s.control({
      kind: 'sendSummary',
      branch: qa,
      guard: await s.guard(qa, 'sendSummary'),
      range,
      to: code,
      focus: '测试失败和日志证据，提醒等待授权。',
    })
    const msg = await until(
      async () => (await s.operation(send.operationId))?.result?.messageId,
      '投递摘要',
    )
    const pending = await s.delivery(msg)
    assert.equal(pending.state, 'queued')
    assert.equal(pending.sentAt?.branch, qa)
    assert.equal(pending.actor, 'user')
    assert.equal(pending.from, qa)
    assert.equal((await state(code))?.state, 'running')
    releaseCode()
    await s.idle()
    const received = await s.delivery(msg)
    assert.equal(received.receivedAt?.branch, code)
    assert.equal((await history(code)).filter((r) => r.messageId === msg).length, 1)
    await s.control({
      kind: 'replace',
      branch: qa,
      guard: await s.guard(qa, 'replace'),
      range,
      focus: '一句话保留测试状态，不写具体错误码和日志。',
    })
    await s.idle()
    const note = (await history(qa)).find((r) => r.kind === 'summary')
    assert.ok(note?.reference)
    assert.equal(note.reference.first, pending.reference?.first)
    assert.equal(note.reference.last, pending.reference?.last)
    await s.send({ to: qa, text: '只是测试换段，只回复“已记下”。' })
    await s.idle()
    const tail = (await history(qa)).at(-1)
    assert.ok(tail)
    const count = packets.length
    await s.control({
      kind: 'replace',
      branch: qa,
      guard: await s.guard(qa, 'replace'),
      range: segment(tail),
      mode: 'omit',
    })
    await s.idle()
    assert.equal(packets.length, count)
    assert.equal((await history(qa)).at(-1)?.kind, 'omit')
    const hit = await s.search({ term: 'E104', scope: { current: qa }, references: true })
    assert.ok(hit.some((h) => h.record === log.id))
    await s.send({
      to: root,
      text: '第二次请求的错误码是什么？请给出原始证据。只从「接口验证」分支的历史沿摘要读取原始工具结果，请勿重读文件或发消息。',
    })
    await s.idle()
    const check = await inspect(t, s, root)
    assert.match(check.answer, /E104/)
    assert.ok(
      check.calls.some(
        (c) =>
          c.name === 'read_tree' &&
          c.state === 'done' &&
          c.text?.includes('code=E104') &&
          JSON.stringify(c).includes(log.id),
      ),
    )
    assert.ok(!check.calls.some((c) => ['read', 'bash', 'send_to_trees_branch'].includes(c.name)))
    assert.equal((await history(other)).length, 2)
    const release = gate.hold(code)
    await s.send({ to: code, text: '先只用一段话总结已有判断，不重新执行任何工具。' })
    const partial = await active(s, code)
    const follow = '先别写文件，等我授权。只回复知道了。'
    const queued = await s.send({ to: code, text: follow })
    assert.ok(queued.messageId)
    await control(code, 'stop')
    release()
    await s.idle()
    assert.equal((await s.delivery(queued.messageId)).state, 'queued')
    assert.ok((await history(code)).find((r) => r.id === partial.id)?.interrupted)
    const before = packets.length
    await app.close()
    app = await create()
    s = await app.sessions.open(s.id)
    await s.idle()
    assert.equal(packets.length, before)
    assert.equal((await s.delivery(msg)).receivedAt?.record, received.receivedAt?.record)
    assert.ok(
      (await s.search({ term: 'E104', scope: { current: qa }, references: true })).some(
        (h) => h.record === log.id,
      ),
    )
    await control(code, 'continue')
    await s.idle()
    assert.ok(!JSON.stringify(packets[before].messages).includes(follow))
    assert.ok(packets.slice(before + 1).some((p) => JSON.stringify(p.messages).includes(follow)))
    assert.equal((await s.delivery(queued.messageId)).state, 'written')
    assert.equal(sample.allowed.length, 1)
    sample.permit(code)
    await s.send({
      to: code,
      text:
        '现在明确授权修复，只能修改 policy.mjs。先用 read 重新核对 policy.mjs 与 client.test.mjs，修改后再单独执行 ' +
        command +
        '，说明理由和复测结果。',
    })
    await s.idle()
    const final = await inspect(t, s, code)
    assert.equal(final.b.state, 'idle')
    assert.match(final.answer, /150/)
    assert.match(final.answer, /5|五/)
    sample.check()
  } finally {
    await app.close()
  }
})
