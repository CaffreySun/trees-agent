import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { inspect, live } from '../support/model.ts'

test('读书会分工只继承最初约定，海报分支主动把文案发回一次', async (t) => {
  const { options } = live(t, 14)
  const app = await openTrees({ ...options, readOnly: true })
  try {
    const s = await app.sessions.create({ name: '读书会' })
    const to = s.initialBranchId
    for (const text of [
      '读书会定在周六下午三点，限 28 人。请只回复「约定已记下」。',
      '我也考虑过改成周日，但还没决定。先只回复「收到」。',
      '从你第一次确认约定的答复末尾分出「海报」分支，让它按当时的约定写一句招募文案，写清星期、时间和人数上限。请它把文案直接发回这里一次。你只负责分工和接收，不代写，收到后不用回信。',
    ]) {
      await s.send({ to, text })
      await s.idle()
    }
    const { rows } = await inspect(t, s, to)
    const { branches, relations } = await s.snapshot()
    assert.equal(branches.length, 2)
    const poster = branches.find((b) => b.name === '海报')
    assert.ok(poster)
    const child = await inspect(t, s, poster.id)
    assert.equal(poster.origin?.record, rows[1].id)
    assert.deepEqual(
      child.rows.slice(0, 2).map((r) => r.id),
      rows.slice(0, 2).map((r) => r.id),
    )
    assert.equal(child.rows[2].from, to)
    assert.equal(child.rows[2].actor, 'agent')
    assert.equal(relations.length, 2)
    const replies = rows.filter((r) => r.from === poster.id)
    assert.equal(replies.length, 1)
    assert.match(replies[0].text, /周六|星期六|礼拜六/)
    assert.match(replies[0].text, /15|十五|下午.{0,3}[三3]/)
    assert.match(replies[0].text, /28|二十八/)
    assert.ok(branches.every((b) => b.state === 'idle'))
  } finally {
    await app.close()
  }
})

test('在同一句决定处分叉，原稿保留压缩前讨论，简版沿用摘要', async (t) => {
  const { options } = live(t, 16)
  const app = await openTrees({ ...options, readOnly: true })
  try {
    const s = await app.sessions.create({ name: '展览策划' })
    const branch = s.initialBranchId
    for (const text of [
      '展览想收集老街坊的旧车票和沿途照片，入口处放一台蓝色打字机。请只回复「收到」。',
      '展名就定为《慢车进站》。请只回复「已定名」。',
    ]) {
      await s.send({ to: branch, text })
      await s.idle()
    }
    const original = await s.history({ current: branch })
    const [start, , decision] = original
    await s.control({
      branch,
      kind: 'replace',
      mode: 'summary',
      range: { view: start.source, firstSegment: start.segment, lastSegment: start.segment },
      focus: '只保留展览征集的材料。',
      guard: await s.guard(branch, 'replace'),
    })
    await s.idle()
    const [summary] = await s.history({ current: branch })
    assert.equal(summary.kind, 'summary')
    await s.send({
      to: branch,
      text: '请从我拍板展名的那条消息末尾分出两条分支，都停在我的决定这一步，不带后面的答复。「原稿」要保留压缩前的完整讨论，「简版」沿用现在的摘要。暂时都不安排工作，也不用发消息。',
    })
    await s.idle()
    await inspect(t, s, branch)
    const { branches, relations } = await s.snapshot()
    assert.equal(branches.length, 3)
    assert.equal(relations.length, 0)
    for (const name of ['原稿', '简版']) {
      const child = branches.find((b) => b.name === name)
      assert.ok(child)
      assert.equal(child.origin?.record, decision.id)
      const inherited = await s.history({ current: child.id })
      assert.deepEqual(
        inherited.map((r) => r.id),
        name === '原稿' ? original.slice(0, 3).map((r) => r.id) : [summary.id, decision.id],
        name,
      )
    }
  } finally {
    await app.close()
  }
})
