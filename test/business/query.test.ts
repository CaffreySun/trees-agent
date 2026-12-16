import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore } from '../../src/core/index.ts'

test('递归检索限制在命中的出处，直接读取引用不能越界，重建后按记录可区分新旧位置', async () => {
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      await io.respond('结果')
    },
    async generate() {
      return '无法连接'
    },
  })
  const a = tree.initialBranchId
  for (const text of ['E104', '下一轮']) {
    await tree.send({ to: a, text })
    await tree.idle()
  }
  const [one, , tail] = await tree.history({ current: a })
  await tree.fork({ from: { current: a, record: tail.id } })
  async function replace(mode: 'summary' | 'omit') {
    const [r] = await tree.history({ current: a })
    await tree.control({
      branch: a,
      kind: 'replace',
      mode,
      range: { view: r.source, firstSegment: r.segment, lastSegment: r.segment },
      guard: await tree.guard(a, 'replace'),
    })
    await tree.idle()
    return (await tree.history({ current: a }))[0]
  }
  const summary = await replace('summary')
  await replace('omit')
  const search = { term: 'E104', scope: { current: a } }
  assert.deepEqual(await tree.search(search), [])
  const [local] = await tree.search({ ...search, references: true })
  assert.equal(local.record, one.id)
  assert.deepEqual(
    local.locations.map((l) => l.source),
    [summary.reference?.source],
  )
  assert.equal((await tree.read({ path: { contextOf: local.locations[0].source } })).source, one.source)
  const [global] = await tree.search({ term: tail.id, scope: 'session' })
  assert.equal(global.locations.length, 4)
  const records = await tree.read({ range: { originalOf: summary.id } })
  assert.deepEqual(
    records.lines?.map((r) => r.text),
    ['E104', '结果'],
  )
  await assert.rejects(
    tree.read({ range: { originalOf: summary.id, part: { first: one.id, last: tail.id } } }),
    /outside_range/,
  )
  const latest = await tree.read({ range: { compression: { latest: 'self' }, full: true } }, a)
  assert.equal(latest.lines?.length, 4)
  assert.equal(latest.source, one.source)
  assert.deepEqual((await tree.read({ sharedAt: { current: a, record: tail.id } })).branches, [a])
  assert.equal((await tree.read({ locations: tail.id })).locations?.length, 4)
  await assert.rejects(tree.read({ position: { current: a, record: one.id } }), /record_replaced/)
  await tree.close()
})

test('复用摘要出处只能查看原范围，指定所在上下文才展开。分叉继承完整前缀且来源止于分叉点', async () => {
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      await io.respond('答复')
    },
    async generate() {
      return '中间摘要'
    },
  })
  const a = tree.initialBranchId
  for (const text of ['前置约定', '中段任务', '后来补充']) {
    await tree.send({ to: a, text })
    await tree.idle()
  }
  const lines = await tree.history({ current: a })
  const r = lines[2]
  await tree.control({
    kind: 'replace',
    branch: a,
    mode: 'summary',
    guard: await tree.guard(a, 'replace'),
    range: { view: r.source, firstSegment: r.segment, lastSegment: r.segment },
  })
  await tree.idle()
  const summary = (await tree.history({ current: a }))[2]
  const original = await tree.read({ range: { originalOf: summary.id } })
  const source = original.source
  assert.ok(source)
  assert.notEqual(source, r.source)
  const picked = await tree.read({ path: { source } })
  assert.deepEqual(
    picked.lines?.map((x) => x.id),
    lines.slice(2, 4).map((x) => x.id),
  )
  assert.ok(picked.lines?.every((x) => x.source === source))
  const [hit] = await tree.search({ scope: { current: a }, term: '中段任务', references: true })
  assert.equal(hit.locations[0].source, source)
  assert.deepEqual(await tree.search({ term: '后来补充', scope: { source } }), [])
  await assert.rejects(tree.read({ range: { on: { source }, through: r.id } }), /outside_range/)
  await assert.rejects(
    tree.read({ range: { on: { source }, span: { first: r.id, last: lines[4].id } } }),
    /outside_range/,
  )
  await assert.rejects(tree.fork({ from: { source, record: lines[0].id } }), /outside_range|stale_point/)
  const expanded = await tree.read({ path: { contextOf: source } })
  assert.equal(expanded.source, r.source)
  assert.equal(expanded.lines?.length, 6)
  const { branchId } = await tree.fork({ from: { source, record: r.id } })
  const child = (await tree.snapshot()).branches.find((x) => x.id === branchId)
  assert.ok(child?.origin)
  assert.deepEqual(
    (await tree.history({ current: branchId })).map((x) => x.id),
    lines.slice(0, 3).map((x) => x.id),
  )
  assert.equal((await tree.read({ path: { contextOf: child.origin.source } })).lines?.length, 3)
  const empty = await tree.fork({ from: { start: a } })
  const root = (await tree.snapshot()).branches.find((b) => b.id === empty.branchId)?.origin
  assert.ok(root)
  assert.deepEqual((await tree.read({ path: { source: root.source } })).lines, [])
  await tree.close()
})
