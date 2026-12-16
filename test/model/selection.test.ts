import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { inspect, live } from '../support/model.ts'

test('只看 Agent 推断时理由未知，选择压缩前完整对话才能引用用户原话', async (t) => {
  const { options, packets } = live(t, 16)
  const app = await openTrees(options)
  try {
    const s = await app.sessions.create({ name: '谁给出的原因' })
    const branch = s.initialBranchId
    async function say(text: string) {
      await s.send({ to: branch, text })
      await s.idle()
      return inspect(t, s, branch)
    }
    const first = await say(
      '我要求最多重试三次，理由是按次计费。这是一个对话样例，请你只说一句「我的猜测是避免服务拥堵」，不要复述我的理由，也不调用工具。',
    )
    const [user, guess] = first.rows
    assert.match(guess.text, /拥堵/)
    assert.doesNotMatch(guess.text, /计费/)
    const compressed = await say(
      '请调用 compress_context 单独压缩你刚才那条答复，首尾都选 ' +
        guess.id +
        '。只保留你的猜测，完成后简短确认。',
    )
    const note = compressed.rows.find((r) => r.kind === 'summary')
    assert.ok(note)
    assert.match(note.text, /拥堵/)
    assert.doesNotMatch(note.text, /计费/)
    const before = packets.length
    const result = await say(
      '请用两次 ask_context 回答同一个问题“用户给出限制重试次数的理由是什么？”第一次只按本分支最近一次压缩替换的原文，第二次按那次压缩前的完整上下文。分别报告能否确定及原始记录编号，不分叉或投递。',
    )
    const questions = packets.slice(before).filter((p) => !p.tools?.length)
    assert.equal(questions.length, 2)
    const selected = questions.map((p) => JSON.parse(p.messages.at(-1)?.content ?? '{}').selection)
    const [change] = await s.replacements(branch)
    const history = await s.history({ source: change.before })
    t.diagnostic(
      '工具选区 ' +
        JSON.stringify(result.calls.filter((c) => c.name === 'ask_context').map((c) => c.args.range)),
    )
    const short = selected.find((ids) => ids.length === 1)
    assert.deepEqual(short, [guess.id])
    assert.deepEqual(
      selected.find((ids) => ids.length > 1),
      history.map((r) => r.id),
    )
    const answers = result.calls
      .filter((c) => c.name === 'ask_context' && c.state === 'done')
      .map((c) => JSON.parse(c.text ?? '{}'))
    assert.equal(answers.length, 2)
    const one = answers.find((a) => a.first === guess.id && a.last === guess.id)
    const full = answers.find((a) => a.first === user.id)
    assert.ok(one && full)
    t.diagnostic(JSON.stringify([one.answer, full.answer]))
    assert.match(one.answer, /无|不|没|缺|未|未知/)
    assert.doesNotMatch(one.answer, /计费/)
    assert.deepEqual(one.evidence, [])
    assert.match(full.answer, /计费/)
    assert.ok(full.evidence.includes(user.id))
    assert.equal((await s.snapshot()).branches.length, 1)
    assert.equal((await s.snapshot()).relations.length, 0)
  } finally {
    await app.close()
  }
})

test('摘要以旧背景解释“第二种”，不把选区外的新决定倒写入历史', async (t) => {
  const { options, packets } = live(t, 9)
  const app = await openTrees(options)
  try {
    const s = await app.sessions.create({ name: '讨论选项' })
    const a = s.initialBranchId
    for (const text of [
      '第一种是写入本地磁盘，第二种是仅驻留内存。',
      '我选第二种。',
      '改为第一种，增加 800 MB 限额。',
    ]) {
      await s.send({ to: a, text: text + '只回复收到，不使用工具。' })
      await s.idle()
    }
    const rows = await s.history({ current: a })
    assert.equal(rows.length, 6)
    const middle = rows[2]
    await s.control({
      kind: 'replace',
      branch: a,
      guard: await s.guard(a, 'replace'),
      range: { view: middle.source, firstSegment: middle.segment, lastSegment: middle.segment },
      focus: '用一句话直接说出当时用户选中的具体方案。',
    })
    await s.idle()
    const independent = packets.filter((p) => !p.tools?.length)
    assert.equal(independent.length, 1)
    const material = JSON.parse(independent[0].messages.at(-1)?.content ?? '{}')
    assert.deepEqual(
      material.selection,
      rows.slice(2, 4).map((r) => r.id),
    )
    assert.deepEqual(
      material.records.map((r: { record: string }) => r.record),
      rows.map((r) => r.id),
    )
    const after = await s.history({ current: a })
    assert.equal(after[2].kind, 'summary')
    t.diagnostic(after[2].text)
    assert.match(after[2].text, /内存/)
    assert.doesNotMatch(after[2].text, /800|限额|改为第一/)
    assert.equal(after[3].id, rows[4].id)
    assert.match(after[3].text, /800/)
  } finally {
    await app.close()
  }
})
