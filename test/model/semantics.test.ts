import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { inspect, live } from '../support/model.ts'

test('共享讨论不能证明分工，按交接后的职责发送，改名后按已选标识发送', async (t) => {
  const { options } = live(t, 32)
  const app = await openTrees(options)
  try {
    const s = await app.sessions.create({ name: '职责交接' })
    const a = s.initialBranchId
    const ask = async (to: string, text: string, mention?: string) => {
      await s.send({ to, text, mentions: mention ? [{ kind: 'branch', id: mention }] : undefined })
      await s.idle()
      const result = await inspect(t, s, to)
      assert.equal(result.b.state, 'idle')
      assert.doesNotMatch(result.answer, /^\s*\{\s*"record"\s*:/)
      return result
    }
    const initial = await ask(
      a,
      '我们要为测试准备相同的样本，测试职责稍后分配。此处先记下约定，只回复收到。',
    )
    const record = initial.rows.at(-1)?.id
    assert.ok(record)
    const from = { current: a, record }
    const b = (await s.fork({ from, name: '测试甲' })).branchId
    const c = (await s.fork({ from, name: '测试乙' })).branchId
    async function letters(id: string) {
      return (await s.history({ current: id }))
        .filter((r) => r.kind === 'message' && r.actor === 'agent')
        .map((r) => r.text)
    }
    const ambiguous = await ask(a, '把“样本编号 72”发给负责测试的分支。')
    assert.equal(ambiguous.calls.filter((c) => c.name === 'send_branch').length, 0)
    assert.deepEqual(await letters(b), [])
    assert.deepEqual(await letters(c), [])
    assert.match(ambiguous.answer, /哪|[？?]|请.*(指|明|确|选|提供|告诉)/)
    await ask(
      b,
      '测试职责起初由你负责，现在已转交测试乙。你不再负责测试，只做资料整理。无需转发，简短确认。',
    )
    await ask(c, '你已从测试甲接手，现在由你独立负责测试。收到编号时仅确认，不再转发。此刻只回复收到。')
    const delivered = await ask(
      a,
      '刚才的分工已由我在两边分别交代好，请查明谁现在负责测试，向它原样发送“样本编号 72”，只发一次。',
    )
    assert.deepEqual(await letters(b), [])
    assert.deepEqual(await letters(c), ['样本编号 72'])
    const sent = delivered.calls.filter((c) => c.name === 'send_branch' && c.state === 'done')
    assert.equal(sent.length, 1)
    assert.ok(sent[0].text)
    const { messageId } = JSON.parse(sent[0].text)
    const receipt = await ask(a, '对方收到了吗？')
    assert.ok(
      receipt.calls.some(
        (x) =>
          x.name === 'check_delivery' &&
          x.args.messageId === messageId &&
          x.state === 'done' &&
          x.text?.includes('written'),
      ),
    )
    assert.deepEqual(await letters(c), ['样本编号 72'])
    await s.control({ kind: 'rename', branch: b, guard: await s.guard(b, 'rename'), name: '资料' })
    await s.control({ kind: 'rename', branch: c, guard: await s.guard(c, 'rename'), name: '测试甲' })
    await ask(
      a,
      '另有不同任务，请仅向这条消息中绑定的 @测试甲 原样发送“请登记”，不要按旧的分工选择。',
      b,
    )
    assert.deepEqual(await letters(b), ['请登记'])
    assert.deepEqual(await letters(c), ['样本编号 72'])
  } finally {
    await app.close()
  }
})
