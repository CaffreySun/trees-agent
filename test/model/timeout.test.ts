import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { assignment, authorized } from '../support/authorized.ts'
import { inspect, live } from '../support/model.ts'
import { command } from '../support/timeout.ts'

test('超时排查由模型按约定分叉、查证、投递、压缩、追溯并在放行后修复', async (t) => {
  const { options, packets } = live(t, 52)
  const sample = authorized(t, 'agent')
  const app = await openTrees({ ...options, ...sample.access })
  try {
    const s = await app.sessions.create({ name: '超时排查 · Agent' })
    const root = s.initialBranchId
    const ask = async (to: string, text: string) => {
      await s.send({ to, text })
      await s.idle()
      const result = await inspect(t, s, to)
      assert.equal(result.b.state, 'idle')
      return result
    }
    const baseline = await ask(root, assignment)
    const end = baseline.rows.at(-1)?.id
    assert.ok(end)
    assert.equal(baseline.calls.length, 0)
    const other = (await s.fork({ from: { current: root, record: end }, name: '接口测试' })).branchId
    const start = await ask(
      root,
      '从你刚才确认约定的答复末尾分出两个新分支，名字分别为「实现」和「接口验证」，各附一条只读任务。让实现只查 client.mjs、policy.mjs，等待我明确授权再改。让接口验证只读 request.log 并执行 ' +
        command +
        ' 一次，保留原始结果。它们都只在各自分支简短答复，不互发消息。你只分工，不代做。',
    )
    assert.equal(
      start.calls.filter((c) => c.name === 'fork_trees_branch' && c.state === 'done').length,
      2,
    )
    const list = (await s.snapshot()).branches
    const branch = (name: string) => {
      const b = list.find((b) => b.name === name)
      assert.ok(b)
      assert.equal(b.origin?.record, end)
      assert.equal(b.state, 'idle')
      return b.id
    }
    const code = branch('实现'),
      qa = branch('接口验证')
    const implementation = await inspect(t, s, code)
    const testResult = await inspect(t, s, qa)
    const evidence = testResult.rows.find((r) =>
      r.calls?.some((c) => c.name === 'read' && c.text?.includes('code=E104')),
    )
    assert.ok(evidence)
    assert.ok(testResult.calls.some((c) => c.name === 'bash' && c.args.command === command))
    assert.equal(sample.allowed.length, 1)
    for (const id of [code, qa]) {
      const rows = await s.history({ current: id })
      assert.deepEqual(
        rows.slice(0, 2).map((r) => r.id),
        baseline.rows.map((r) => r.id),
      )
      assert.equal(rows[2].actor, 'agent')
      assert.equal(rows[2].from, root)
    }
    assert.ok(implementation.calls.some((c) => c.name === 'read' && c.text?.includes('timeoutMs')))
    const check = await ask(
      root,
      '第二次请求的错误码是什么？请给出原始证据。仅沿会话历史读取接口验证保存的原始工具结果，不能重新打开文件或执行命令，不投递。',
    )
    assert.match(check.answer, /E104/)
    assert.ok(
      check.calls.some(
        (c) =>
          c.name === 'read_tree' &&
          c.state === 'done' &&
          c.text?.includes('code=E104') &&
          (JSON.stringify(c.args).includes(evidence.id) || c.text.includes(evidence.id)),
      ),
    )
    assert.ok(!check.calls.some((c) => ['read', 'bash', 'send_to_trees_branch'].includes(c.name)))
    assert.equal((await s.history({ current: code })).length, implementation.rows.length)
    await s.control({ branch: code, kind: 'stop', guard: await s.guard(code, 'stop') })
    const first = testResult.rows[2],
      last = testResult.rows.at(-1)
    assert.ok(last)
    const sent = await ask(
      qa,
      '请先用 read_tree 核对本分支原文，从收到的第一条分工任务 ' +
        first.id +
        ' 到你上次答复 ' +
        last.id +
        ' 为止。仅选这个连续区间用 send_to_trees_branch 生成带出处的摘要投给负责修复的「实现」分支，重点是测试结果、日志证据和等待授权。不要直接转述。再按返回的消息编号查投递进度，不重发。',
    )
    const intended = sent.calls.filter((c) => c.name === 'send_to_trees_branch' && c.state === 'done')
    assert.equal(intended.length, 1)
    const envelope = intended[0]
    assert.ok(envelope.text)
    const { messageId } = JSON.parse(envelope.text)
    assert.ok(
      sent.calls.some(
        (c) =>
          c.name === 'check_delivery' && c.args.messageId === messageId && c.text?.includes('queued'),
      ),
    )
    assert.ok(
      sent.calls.some(
        (c) => c.name === 'read_tree' && c.state === 'done' && c.text?.includes('code=E104'),
      ),
    )
    const delivered = await s.delivery(messageId)
    assert.equal(delivered.to, code)
    assert.equal(delivered.state, 'queued')
    assert.equal(delivered.from, qa)
    assert.equal(delivered.sentAt?.branch, qa)
    assert.equal(delivered.reference?.first, first.node)
    assert.equal(delivered.reference?.last, last.node)
    assert.match(delivered.text, /超时|失败/)
    await s.control({ branch: code, kind: 'drain', guard: await s.guard(code, 'drain') })
    await s.idle()
    assert.equal((await s.delivery(messageId)).receivedAt?.branch, code)
    assert.equal((await s.history({ current: code })).filter((r) => r.messageId === messageId).length, 1)
    const before = packets.filter((p) => !p.tools?.length).length
    const compressed = await ask(
      qa,
      '只用 compress_context 将记录 ' +
        evidence.id +
        ' 这一条压缩成摘要，首尾编号相同。只保留测试状态，省掉错误码、具体日志和时间。不要改其他记录，不重新测试。',
    )
    assert.equal(packets.filter((p) => !p.tools?.length).length, before + 1)
    const note = compressed.rows.find((r) => r.kind === 'summary')
    assert.ok(note)
    assert.equal(note.reference?.first, evidence.node)
    assert.equal(note.reference?.last, evidence.node)
    const original = await ask(
      qa,
      '用 ask_context 仅就摘要 ' +
        note.id +
        ' 替换的原文询问第二个请求的错误码并给出原始的记录编号。从原日志工具结果末尾按原出处分出一个叫「复核」的空任务分支，不要给它发任务。',
    )
    assert.match(original.answer, /E104/)
    assert.ok(
      original.calls.some(
        (c) =>
          c.name === 'ask_context' &&
          c.state === 'done' &&
          c.text?.includes('E104') &&
          c.text.includes(evidence.id),
      ),
    )
    const review = (await s.snapshot()).branches.find((b) => b.name === '复核')
    const forks = original.calls.filter((c) => c.name === 'fork_trees_branch')
    t.diagnostic('原文分叉 ' + JSON.stringify(forks.map((c) => c.args)))
    assert.equal(review?.origin?.record, evidence.id)
    assert.equal((await s.history({ current: review.id })).at(-1)?.id, evidence.id)
    assert.equal((await s.history({ current: other })).length, 2)
    sample.permit(code)
    const final = await ask(
      code,
      '现在明确允许你修复，只改 policy.mjs。先核对测试文件和原有约定，修改完成之后单独运行 ' +
        command +
        ' 复测，说明依据和结果。仅允许这个命令，不要给别的分支派任务。',
    )
    assert.ok(final.calls.some((c) => c.name === 'bash' && c.state === 'done'))
    assert.match(final.answer, /150/)
    assert.match(final.answer, /5|五/)
    sample.check()
  } finally {
    await app.close()
  }
})
