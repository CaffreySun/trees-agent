import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type CoreEvent, createTreesCore, type Tree } from '../../src/core/index.ts'

const pluginId = 'todo'
async function save(tree: Tree, branch: string, value: unknown) {
  const { version } = await tree.pluginState(branch, pluginId)
  return tree.savePluginState({ branch, pluginId, version, value })
}

test('空会话按本地版本分叉，在同一位置分开两次编辑，空白分支不继承任何插件', async (t) => {
  const events: CoreEvent[] = []
  const tree = await createTreesCore({ model: 'demo', onEvent: (e) => events.push(e) })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  const first = await save(tree, branch, ['A'])
  const afterFirst = (await tree.snapshot()).version
  assert.deepEqual(await save(tree, branch, ['A']), { status: 'unchanged', version: first.version })
  assert.equal((await tree.snapshot()).version, afterFirst)
  const second = await save(tree, branch, ['A', 'B'])
  await tree.savePluginState({ branch, pluginId: 'bookmarks', version: null, value: [1, 2, 3] })
  const request = { branch, pluginId, version: first.version, name: 'A', operationId: 'fork-local' }
  const fork = await tree.forkPluginVersion(request)
  assert.deepEqual(await tree.forkPluginVersion(request), fork)
  await save(tree, fork.branchId, ['A', 'C'])
  const blank = (await tree.fork({ from: { start: branch } })).branchId
  assert.deepEqual((await tree.pluginState(branch, pluginId)).value, ['A', 'B'])
  assert.deepEqual((await tree.pluginState(fork.branchId, pluginId)).value, ['A', 'C'])
  assert.deepEqual(await tree.pluginState(fork.branchId, 'bookmarks'), { version: null })
  assert.deepEqual(await tree.pluginState(blank, pluginId), { version: null })
  assert.deepEqual(await tree.pluginState(blank, 'bookmarks'), { version: null })
  assert.deepEqual(
    (await tree.pluginVersions(branch, pluginId)).map((v) => v.version),
    [second.version, first.version],
  )
  await assert.rejects(
    tree.forkPluginVersion({ branch: fork.branchId, pluginId, version: second.version }),
    /stale_plugin_version/,
  )
  await assert.rejects(
    tree.forkPluginVersion({ branch, pluginId: 'bookmarks', version: first.version }),
    /stale_plugin_version/,
  )
  for (const b of tree.branchSummaries()) assert.deepEqual(await tree.history({ current: b.id }), [])
  const created = events.filter((e) => e.type === 'branchCreated' && e.branch === fork.branchId)
  assert.equal(created.length, 1)
  assert.deepEqual(created[0], {
    type: 'branchCreated',
    sessionId: tree.sessionId,
    branch: fork.branchId,
    origin: {
      branch,
      record: null,
      source: (await tree.pluginVersions(branch, pluginId))[1].source,
    },
    version: first.version,
  })
  assert.equal(events.length, 3)
})

test('两个窗口的版本在提交时重验，保存后的对象不跟随调用方修改，拒绝无法原样持久化的值', async (t) => {
  const tree = await createTreesCore({ model: 'demo' })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  const request = { branch, pluginId, version: null, schema: 'v1', value: { first: 'A', last: 'Z' } }
  const first = tree.savePluginState(request)
  const late = tree.savePluginState({ ...request, value: { first: 'B', last: 'Z' } })
  request.value.first = 'changed'
  const { version } = await first
  await assert.rejects(late, /stale_plugin_version/)
  const original = { schema: 'v1', version, value: { first: 'A', last: 'Z' } }
  const copy = await tree.pluginState(branch, pluginId)
  assert.deepEqual(copy, original)
  Object.assign(copy.value as object, { first: 'overwrite' })
  assert.deepEqual(await tree.pluginState(branch, pluginId), original)
  assert.deepEqual(
    await tree.savePluginState({ ...request, version, value: { last: 'Z', first: 'A' } }),
    { status: 'unchanged', version },
  )
  const cycle: unknown[] = []
  cycle.push(cycle)
  for (const value of [undefined, NaN, new Date(), { missing: undefined }, cycle, 1n])
    await assert.rejects(save(tree, branch, value), /invalid_plugin_state/)
  await assert.rejects(
    tree.savePluginState({ ...request, version }, () => {
      throw Error('revoked')
    }),
    /revoked/,
  )
  assert.deepEqual(await tree.pluginState(branch, pluginId), original)
  assert.equal((await tree.pluginVersions(branch, pluginId)).length, 1)
  await save(tree, branch, [])
  assert.deepEqual((await tree.pluginState(branch, pluginId)).value, [])
})

for (const mode of ['summary', 'omit'] as const)
  test(`中段${mode === 'summary' ? '压缩' : '省略'}承接段末状态，旧出处、替换记录与后缀分别按当时版本分叉`, async (t) => {
    const tree = await createTreesCore({
      model: 'demo',
      execute: async (io) => {
        await io.respond('正文' + io.records.length)
      },
      generate: async () => '段落摘要',
    })
    t.after(() => tree.close())
    const branch = tree.initialBranchId
    for (const item of ['first', 'middle', 'last']) {
      await tree.send({ to: branch, text: item })
      await tree.idle()
      await save(tree, branch, item === 'first' ? [] : item === 'middle' ? ['A'] : ['A', 'B'])
    }
    const before = await tree.history({ current: branch })
    const middle = before[3]
    await tree.control({
      kind: 'replace',
      branch,
      guard: await tree.guard(branch, 'replace'),
      mode,
      range: { view: middle.source, firstSegment: middle.segment, lastSegment: middle.segment },
    })
    await tree.idle()
    const after = await tree.history({ current: branch })
    assert.equal(after[2].kind, mode)
    assert.deepEqual((await tree.pluginState(branch, pluginId)).value, ['A', 'B'])
    const ref = after[2].reference
    assert.ok(ref)
    for (const [record, source, expected] of [
      [before[1].id, after[0].source, []],
      [middle.id, middle.source, ['A']],
      [middle.id, ref.source, ['A']],
      [after[2].id, after[2].source, ['A']],
      [after[3].id, after[3].source, ['A']],
      [after[4].id, after[4].source, ['A', 'B']],
    ] as const) {
      const { branchId } = await tree.fork({ from: { record, source } })
      assert.deepEqual((await tree.pluginState(branchId, pluginId)).value, expected)
    }
    const version = (await tree.pluginVersions(branch, pluginId))[1].version
    const { branchId } = await tree.forkPluginVersion({ branch, pluginId, version })
    assert.deepEqual(
      (await tree.history({ current: branchId })).map((x) => x.id),
      before.slice(0, 4).map((x) => x.id),
    )
    assert.deepEqual((await tree.pluginState(branchId, pluginId)).value, ['A'])
  })

test('分支执行、等待、排队和生成摘要时只允许正在执行的本插件调用写入', async (t) => {
  const started = Promise.withResolvers<{ executionId: string; record: string }>()
  const held = Promise.withResolvers<void>()
  const summarizing = Promise.withResolvers<void>()
  const next = Promise.withResolvers<string>()
  const tree = await createTreesCore({
    model: 'demo',
    async execute(io) {
      if (io.records.length > 1) {
        await io.respond('完成')
        return
      }
      const record = await io.respond('正在执行', [{ pluginId, id: 'c', name: 'todo_add', args: {} }])
      if (!record) throw Error('no record')
      await io.startCall('c')
      started.resolve({ executionId: io.executionId, record })
      await held.promise
      await io.finishCall('c', { state: 'done', text: '收到' })
    },
    async generate() {
      summarizing.resolve()
      return next.promise
    },
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '开始' })
  const { executionId, record } = await started.promise
  const { branchId: waiting } = await tree.fork({ from: { current: branch, record } })
  const { branchId: queued } = await tree.fork({ from: { start: branch } })
  await tree.control({ branch: queued, kind: 'stop', guard: await tree.guard(queued, 'stop') })
  await tree.send({ to: queued, text: '队列' })
  for (const b of [branch, waiting, queued]) await assert.rejects(save(tree, b, 'local'), /branch_busy/)
  const tool = { pluginId, branch, version: null, value: ['A'], executionId, callId: 'c' }
  for (const patch of [
    { pluginId: 'other' },
    { branch: waiting },
    { executionId: 'stale' },
    { callId: 'wrong' },
  ])
    await assert.rejects(tree.savePluginState({ ...tool, ...patch }), /inactive_execution/)
  await tree.savePluginState(tool)
  assert.deepEqual((await tree.pluginState(waiting, pluginId)).value, ['A'])
  held.resolve()
  await tree.idle()
  await assert.rejects(tree.savePluginState(tool), /inactive_execution/)
  const [line] = await tree.history({ current: branch })
  await tree.control({
    branch,
    kind: 'replace',
    guard: await tree.guard(branch, 'replace'),
    range: { view: line.source, firstSegment: line.segment, lastSegment: line.segment },
  })
  await summarizing.promise
  await assert.rejects(save(tree, branch, 'local'), /branch_busy/)
  next.resolve('摘要')
  await tree.idle()
  assert.deepEqual((await tree.pluginState(branch, pluginId)).value, ['A'])
  assert.deepEqual(await tree.pluginVersions(branch, pluginId), [])
})
