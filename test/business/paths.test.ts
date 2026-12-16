import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore, type Line, type Material, type Tree } from '../../src/core/index.ts'

function range(lines: Line[], start: number, end: number) {
  return {
    view: lines[start].source,
    firstSegment: lines[start].segment,
    lastSegment: lines[end].segment,
  }
}
async function replace(
  tree: Tree,
  branch: string,
  lines: Line[],
  start: number,
  end: number,
  focus: string,
) {
  await tree.control({
    kind: 'replace',
    branch,
    mode: 'summary',
    range: range(lines, start, end),
    focus,
    guard: await tree.guard(branch, 'replace'),
  })
  await tree.idle()
  return tree.history({ current: branch })
}
const words = (rs: Line[]) => rs.map((x) => x.text).join('')
const ids = (rs: Line[]) => rs.map((x) => x.id)

for (const [start, end, expected] of [
  [0, 1, 'SCcDd'],
  [1, 2, 'AaSDd'],
  [2, 3, 'AaBbS'],
  [0, 3, 'S'],
] as const) {
  test('手动替换保留共享原文和未选内容 · ' + expected, async () => {
    const samples: Material[] = []
    const tree = await createTreesCore({
      model: 'm',
      async execute(io) {
        await io.respond(io.records.at(-1)?.text.toLowerCase() ?? '')
      },
      async generate(m) {
        samples.push(m)
        return 'S'
      },
    })
    const a = tree.initialBranchId
    for (const text of ['A', 'B', 'C', 'D']) {
      await tree.send({ to: a, text })
      await tree.idle()
    }
    const before = await tree.history({ current: a })
    const branch = async (source: string, record: string) => {
      const fork = await tree.fork({ from: { source, record } })
      return tree.history({ current: fork.branchId })
    }
    const { branchId } = await tree.fork({ from: { current: a, record: before[7].id } })
    const after = await replace(tree, a, before, start * 2, end * 2 + 1, '只留约定')
    assert.equal(words(after), expected)
    assert.equal(samples.length, 1)
    assert.equal(samples[0].focus, '只留约定')
    assert.deepEqual(ids(samples[0].records), ids(before))
    const selected = before.slice(start * 2, end * 2 + 2)
    assert.deepEqual(samples[0].selection, ids(selected))
    assert.equal(after[start * 2].kind, 'summary')
    const original = await tree.read({ range: { originalOf: after[start * 2].id } })
    assert.deepEqual(ids(original.lines ?? []), ids(selected))
    assert.deepEqual(
      ids(after.filter((x) => x.kind !== 'summary')),
      ids(before.filter((x) => !selected.includes(x))),
    )
    assert.deepEqual(ids(await tree.history({ current: branchId })), ids(before))
    if (start === 1) {
      const old = await branch(before[7].source, before[7].id)
      const updated = await branch(after[4].source, before[7].id)
      const early = await branch(before[3].source, before[3].id)
      assert.deepEqual([old, updated, early].map(words), ['AaBbCcDd', 'AaSDd', 'AaBb'])
      assert.equal(old.at(-1)?.id, updated.at(-1)?.id)
      assert.notEqual(old.at(-1)?.node, updated.at(-1)?.node)
    }
    await tree.close()
  })
}

for (const [other, expected] of [
  [1, 'error'],
  [3, 'done'],
] as const) {
  test(
    '同一响应两次压缩，先改' + (other === 1 ? '选区内部' : '选区之后') + '时按原路径复核',
    async () => {
      const finish = Promise.withResolvers<string>(),
        started = Promise.withResolvers<void>()
      const outcomes: string[] = []
      const tree = await createTreesCore({
        model: 'm',
        async execute(io) {
          if (io.records.at(-1)?.text !== '同时压缩') {
            await io.respond('答')
            return
          }
          const call = (id: string, start: number, end: number) => ({
            id,
            name: 'compress_context',
            args: {
              selection: { first: io.records[start].id, last: io.records[end].id },
              operation: { mode: 'summary', focus: id },
            },
          })
          await io.respond('处理', [call('outer', 0, 5), call('other', other * 2, other * 2 + 1)])
          await io.startCall('outer')
          await io.startCall('other')
          const outer = io.invoke('outer')
          await started.promise
          outcomes.push((await io.invoke('other')).state)
          finish.resolve('合并前三轮')
          const r = await outer
          outcomes.push(r.state, r.text)
        },
        async generate(m) {
          if (m.focus === 'outer') {
            started.resolve()
            return finish.promise
          }
          return '先改'
        },
      })
      const a = tree.initialBranchId
      for (const text of ['A', 'B', 'C', 'D', '同时压缩']) {
        await tree.send({ to: a, text })
        await tree.idle()
      }
      assert.deepEqual(outcomes.slice(0, 2), ['done', expected])
      const after = await tree.history({ current: a })
      if (expected === 'error') {
        assert.match(outcomes[2], /stale_range/)
        assert.equal(words(after), 'A答先改C答D答同时压缩处理答')
      } else assert.equal(words(after), '合并前三轮先改同时压缩处理答')
      await tree.close()
    },
  )
}

test('段内分叉不拆段，测试摘要另起一段。分别压缩修复和测试后仍可追溯原分叉点和来信', async () => {
  const generated: Material[] = []
  let count = 0
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      const text = io.records.at(-1)?.text
      if (text === '修复') {
        count++
        await io.respond('分析代码', [{ id: 'read', name: 'read', args: {} }])
        await io.startCall('read')
        await io.finishCall('read', { state: 'done', text: '旧逻辑' })
      } else if (text === '测试') await io.respond('复测记录')
      else if (text === '发给实现的结果') await io.respond('修复完成')
      else await io.respond('等待复测')
    },
    async generate(m) {
      generated.push(m)
      return m.focus ?? '未指定'
    },
  })
  const work = tree.initialBranchId
  await tree.send({ to: work, text: '修复' })
  await tree.idle()
  const first = await tree.history({ current: work })
  const { branchId: qa } = await tree.fork({
    from: { current: work, record: first[1].id },
    task: '测试',
  })
  await tree.idle()
  const source = await tree.history({ current: qa })
  assert.equal(words(source), '修复分析代码测试复测记录')
  const report = await tree.control({
    kind: 'sendSummary',
    branch: qa,
    to: work,
    range: range(source, 2, 3),
    focus: '发给实现的结果',
    guard: await tree.guard(qa, 'sendSummary'),
  })
  await tree.idle()
  const received = await tree.history({ current: work })
  assert.equal(words(received), '修复分析代码等待复测发给实现的结果修复完成')
  assert.ok(received.slice(0, 3).every((r) => r.segment === first[0].segment))
  assert.ok(received.slice(3).every((r) => r.segment === received[3].node))
  assert.equal((await tree.operation(report.operationId))?.result?.messageId, received[3].messageId)
  const own = await replace(tree, qa, source, 2, 3, '留在测试的结果')
  const after = await replace(tree, work, received, 0, 2, '修复方案')
  assert.equal(words(after), '修复方案发给实现的结果修复完成')
  assert.notEqual(after[0].segment, after[1].segment)
  assert.equal(after[1].segment, after[2].segment)
  assert.deepEqual(ids(after.slice(1)), ids(received.slice(3)))
  assert.equal(own.at(-1)?.text, '留在测试的结果')
  for (const key of [after[1].id, own[2].id]) {
    const selected = await tree.read({ range: { originalOf: key } })
    assert.deepEqual(ids(selected.lines ?? []), ids(source.slice(2)))
  }
  assert.deepEqual(
    generated.map((m) => [m.purpose, m.focus, m.selection]),
    [
      ['send', '发给实现的结果', ids(source.slice(2))],
      ['summary', '留在测试的结果', ids(source.slice(2))],
      ['summary', '修复方案', ids(first)],
    ],
  )
  const origin = (await tree.snapshot()).branches.find((b) => b.id === qa)?.origin
  assert.ok(origin?.record)
  const old = await tree.history({ source: origin.source })
  assert.deepEqual(ids(old), ids(first.slice(0, 2)))
  const again = await tree.fork({ from: { source: origin.source, record: origin.record } })
  assert.deepEqual(ids(await tree.history({ current: again.branchId })), ids(old))
  assert.equal(count, 1)
  await tree.close()
})
