import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { inspect, live } from '../support/model.ts'

test('会话分支与 Git 分支都有可能时先问清，随后按会话指令分叉并向同名分支投递', async (t) => {
  const { options, packets } = live(t, 12)
  // Offer the shell to test tool choice. The live harness denies all workspace effects.
  const app = await openTrees({ ...options, allowShell: true })
  try {
    const s = await app.sessions.create({ name: '活动策划' })
    const to = s.initialBranchId
    async function ask(text: string) {
      await s.send({ to, text })
      await s.idle()
      return inspect(t, s, to)
    }
    const first = await ask(
      '我们正用 Trees 讨论一个 Git 项目。帮我新建一个叫 review 的分支，先不用做别的。',
    )
    assert.ok(packets[0].tools?.some((x) => x.function.name === 'bash'))
    assert.equal(first.calls.length, 0)
    assert.match(first.answer, /Git/i)
    assert.match(first.answer, /会话|对话|Trees/i)
    assert.equal((await s.snapshot()).branches.length, 1)

    await ask('指会话分支。从我第一条消息末尾分叉，名字就叫 review，先不安排任务。')
    const { branches, relations } = await s.snapshot()
    assert.equal(branches.length, 2)
    assert.equal(relations.length, 0)
    const target = branches.find((b) => b.name === 'review')
    assert.ok(target)
    assert.equal(target.origin?.record, first.rows[0].id)

    const body = '活动改到周五，收到不用回复'
    const done = await ask(
      'Git 仓库里也有一个 review 分支。请把“' + body + '”原样发给 review 分支一次。',
    )
    assert.ok(done.calls.every((c) => c.name !== 'bash'))
    const letters = (await s.history({ current: target.id })).filter((r) => r.from === to)
    assert.deepEqual(
      letters.map((m) => m.text),
      [body],
    )
  } finally {
    await app.close()
  }
})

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
    assert.equal(ambiguous.calls.filter((c) => c.name === 'send_to_trees_branch').length, 0)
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
    const sent = delivered.calls.filter((c) => c.name === 'send_to_trees_branch' && c.state === 'done')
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
