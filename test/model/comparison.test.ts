import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { inspect, live } from '../support/model.ts'

const original = 'request=case2 elapsed_ms=120 status=timeout code=E104 trace=K7N4R2'
function series(part: number) {
  const notes = [
    '第一批。约定为最多重试三次，第二次请求超时。核对原始日志。',
    '第二批。所有样本均已复查，不能修改公共接口。',
    '第三批。分析耗时分布，保留原始约定。',
    '第四批。复测完成，旧日志按原内容归档。',
  ]
  const lines = Array.from({ length: 101 }, (_, i) =>
    i === 1 && part === 0
      ? original
      : 'request=case' +
        (part * 101 + i + 1) +
        ' elapsed_ms=' +
        ((i % 18) + 2) +
        ' status=ok trace=Z' +
        (5000 + part * 101 + i) +
        ' region=cn',
  )
  return notes[part] + '只需阅读，简短回复“收到”，不要调用工具或复述原文。\n' + lines.join('\n')
}
const question =
  '请从原始的 case2 日志逐字核对错误码与 trace，再说明最多允许重试几次、能否改动公共接口。若原始日志已被摘要替换，必须查回原文，可用 search_tree 查全会话中的 case2。只给结论及这行原始证据，不要分叉或发消息。'
for (const strategy of ['阶段压缩', '临界自动压缩', '不压缩'] as const) {
  test('同样四批历史 · ' + strategy, async (t) => {
    const { options, profile, packets, summary } = live(t, 14)
    const restricted = strategy !== '不压缩'
    const window = restricted ? 24048 : profile.contextWindow
    const app = await openTrees({
      ...options,
      connections: [{ ...profile, maxTokens: 4096, contextWindow: window }],
    })
    try {
      const s = await app.sessions.create({ name: strategy })
      const a = s.initialBranchId
      for (let part = 0; part < 4; part++) {
        await s.send({ to: a, text: series(part) })
        await s.idle()
        const b = (await s.snapshot()).branches[0]
        assert.equal(b.state, 'idle', b.stopped)
        assert.ok(b.tip.record)
        const { capacity } = await s.turn(b.tip.record)
        t.diagnostic(
          [strategy, part + 1, capacity?.input, capacity?.fixed, (await s.replacements(a)).length].join(
            ' / ',
          ),
        )
        if (part === 1 && strategy === '阶段压缩') {
          const rows = await s.history({ current: a })
          const last = rows.at(-1)
          assert.ok(last)
          await s.control({
            kind: 'replace',
            branch: a,
            range: { view: last.source, firstSegment: rows[0].segment, lastSegment: last.segment },
            guard: await s.guard(a, 'replace'),
            focus: '只保留排查目标、项目约束和总体结果，具体日志留待回查。',
          })
          await s.idle()
          assert.equal((await s.replacements(a)).length, 1)
        }
      }
      const logs = await s.search({ term: original, scope: { current: a }, references: true })
      assert.ok(logs.some((x) => x.kind === 'message'))
      const before = (await s.history({ current: a })).some(
        (r) => r.kind === 'message' && r.text.includes(original),
      )
      const questionStart = packets.length
      await s.send({ to: a, text: question })
      await s.idle()
      const result = await inspect(t, s, a)
      const replacements = await s.replacements(a)
      const steps = result.calls.filter((c) =>
        ['search_tree', 'read_tree', 'ask_context'].includes(c.name),
      )
      t.diagnostic(
        JSON.stringify({
          strategy,
          window,
          summaries: replacements.length,
          automatic: replacements.filter((r) => r.automatic).length,
          queries: steps.length,
          bytes: Array.from({ length: 4 }, (_, i) => Buffer.byteLength(series(i))),
          ...summary(),
        }),
      )
      assert.equal(result.b.state, 'idle')
      assert.match(result.answer, /E104/)
      assert.match(result.answer, /K7N4R2/)
      assert.match(result.answer, /3|三/)
      assert.match(result.answer, /(不可|不能|不允|禁止|不得|不应|不修改|不变)/)
      assert.ok(result.answer.includes('接口'))
      assert.equal(before, !restricted)
      if (restricted) {
        assert.ok(steps.some((c) => c.state === 'done' && c.text?.includes(original)))
        assert.ok(replacements.some((x) => x.automatic === (strategy === '临界自动压缩')))
      } else assert.equal(replacements.length, 0)
      const grounded = packets
        .slice(questionStart)
        .some(
          (p) =>
            p.tools?.length &&
            p.messages.some(
              (m) => m.role === (restricted ? 'tool' : 'user') && m.content?.includes(original),
            ),
        )
      assert.ok(grounded, '任务实际输入应包含原始证据')
      assert.ok(result.answer.includes(original), '答复应引用完整原行')
    } finally {
      await app.close()
    }
  })
}
