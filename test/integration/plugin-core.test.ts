import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { type CoreEvent, createTreesCore, type Tree } from '../../src/core/index.ts'
import { createPi } from '../../src/pi/index.ts'
import { branchReader, openSessionStore } from '../../src/sqlite/index.ts'
import { capture, fixture, frames } from '../support/completions.ts'

const pluginId = 'todo'
const tool = {
  name: 'plugin_todo_add',
  description: 'Add a single item',
  label: 'Add',
  parameters: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'] },
}
const sessionId = 'plugin-core'

for (const stop of [false, true])
  test(
    '共享同一组插件工具，' + (stop ? '保存首项后停止发起方' : '只停等待方') + '，重开不重做',
    async (t) => {
      const directory = mkdtempSync(join(tmpdir(), 'trees-shared-plugins-'))
      let storage = openSessionStore(directory)
      let tree: Tree
      t.after(async () => {
        await tree?.close()
        storage.close()
        rmSync(directory, { recursive: true, force: true })
      })
      const query = { ...tool, name: 'plugin_docs_lookup', description: 'Find an item', label: 'Find' }
      const provider = capture((_, index) =>
        index === 0
          ? frames('执行', [
              ...['B', 'C'].map((item) => ({ id: item, name: tool.name, args: { item } })),
              { id: 'Q', name: query.name, args: { item: 'manual' } },
            ])
          : frames('完成'),
      )
      const started = Promise.withResolvers<void>()
      const queried = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const log: string[] = []
      let guard = ''
      let stopping: Promise<unknown> | undefined
      const adapter = createPi({
        connection: () => fixture,
        fetch: provider.fetch,
        toolSchemas: [tool, query],
        tools: (io) => [
          {
            ...tool,
            pluginId,
            async execute(callId, args) {
              const { item } = args as { item: string }
              const { branch, executionId } = io
              log.push('execute ' + callId)
              const { version, value } = await tree.pluginState(branch, pluginId)
              const list = [...(value as string[]), item]
              await io.progress(callId, '正在添加 ' + item)
              if (item === 'B') {
                guard = await tree.guard(branch, 'stop')
                started.resolve()
                await release.promise
              }
              await tree.savePluginState({ branch, executionId, callId, pluginId, version, value: list })
              return {
                content: [{ type: 'text', text: 'item ' + list.length }],
                details: { snapshot: { list, marker: 'private-board-932' } },
              }
            },
          },
          {
            ...query,
            pluginId: 'docs',
            async execute(id) {
              log.push('execute ' + id)
              return { content: [{ type: 'text', text: 'found' }], details: {} }
            },
          },
        ],
      })
      const events: CoreEvent[] = []
      const handlers = {
        onEvent(event: CoreEvent) {
          events.push(event)
          if (event.type !== 'toolResult') return
          log.push(event.state + ' ' + event.callId)
          if (event.callId === 'Q') queried.resolve()
          if (stop && event.callId === 'B')
            stopping = tree.control({ kind: 'stop', branch: event.branch, guard })
        },
        beforeTool({ callId }: { callId: string }) {
          log.push('check ' + callId)
        },
      }
      const options = { model: 'demo', sessionId, ...adapter, ...handlers }
      tree = await createTreesCore({ ...options, storage, initialState: null })
      const branch = tree.initialBranchId
      await tree.savePluginState({ branch, pluginId, version: null, value: ['A'] })
      await tree.send({ to: branch, text: '批量添加' })
      // The independent query must finish before we allow the first write to commit.
      await Promise.all([started.promise, queried.promise])
      const [, line] = await tree.history({ current: branch })
      const from = { source: line.source, record: line.id }
      const first = (await tree.fork({ from })).branchId
      const second = (await tree.fork({ from })).branchId
      for (const current of [branch, first, second]) {
        const [, response] = await tree.history({ current })
        assert.equal(response.id, line.id)
        assert.equal(response.calls?.[0].progress, '正在添加 B')
        assert.equal(response.calls?.[1].state, 'pending')
        assert.equal(response.calls?.[2].state, 'done')
        assert.deepEqual((await tree.pluginState(current, pluginId)).value, ['A'])
      }
      await tree.control({ kind: 'stop', branch: first, guard: await tree.guard(first, 'stop') })
      release.resolve()
      await tree.idle()
      await stopping
      assert.deepEqual(
        log.filter((step) => step.endsWith(' Q')),
        ['check Q', 'execute Q', 'done Q'],
      )
      assert.deepEqual(
        log.filter((step) => !step.endsWith(' Q')),
        [
          'check B',
          'execute B',
          'done B',
          ...(stop ? ['skipped C'] : ['check C', 'execute C', 'done C']),
        ],
      )
      assert.equal(provider.packets.length, stop ? 1 : 2)
      assert.ok(provider.packets[0].tools?.some(({ function: fn }) => fn.name === tool.name))
      assert.doesNotMatch(JSON.stringify(provider.packets), /private-board-932|正在添加/)
      if (!stop)
        assert.deepEqual(
          provider.packets[1].messages
            .filter((m) => m.role === 'tool')
            .map((m) => [m.tool_call_id, JSON.parse(m.content).text]),
          [
            ['B', 'item 2'],
            ['C', 'item 3'],
            ['Q', 'found'],
          ],
        )
      const results = events.filter((e) => e.type === 'toolResult')
      assert.deepEqual(
        results.map((r) => r.callId),
        ['Q', 'B', 'C'],
      )
      for (const result of results) {
        assert.equal(result.source, 'plugin')
        assert.equal(result.pluginId, result.callId === 'Q' ? 'docs' : pluginId)
        assert.equal(result.branch, branch)
        assert.equal(result.executionId, line.executionId)
      }
      const branches = tree.branchSummaries()
      await tree.close()
      storage.close()
      const directoryReader = branchReader()
      assert.deepEqual(directoryReader.read(directory, sessionId), branches)
      for (const id of [branch, first, second])
        assert.deepEqual(
          directoryReader.pluginState(directory, sessionId, id, pluginId).value,
          stop ? ['A', 'B'] : ['A', 'B', 'C'],
        )
      storage = openSessionStore(directory)
      events.length = 0
      tree = await createTreesCore({ ...options, storage, initialState: storage.load(sessionId) })
      await tree.idle()
      assert.deepEqual(events, [])
      assert.equal(provider.packets.length, stop ? 1 : 2)
      for (const current of [branch, first, second]) {
        assert.deepEqual(
          (await tree.pluginState(current, pluginId)).value,
          stop ? ['A', 'B'] : ['A', 'B', 'C'],
        )
        const [, response] = await tree.history({ current })
        assert.equal(response.id, line.id)
        assert.equal(response.calls?.length, 3)
        assert.equal(response.calls?.[2].text, 'found')
        assert.ok(response.calls?.every((c) => !c.progress))
        assert.deepEqual(response.calls?.[0].snapshot, { list: ['A', 'B'], marker: 'private-board-932' })
        assert.deepEqual(
          response.calls?.[1].snapshot,
          stop ? undefined : { list: ['A', 'B', 'C'], marker: 'private-board-932' },
        )
        assert.equal(response.calls?.[1].state, stop ? 'skipped' : 'done')
      }
    },
  )

test('进程中断时重开只收尾未知与未执行调用，下一次重开不重复通知', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trees-plugin-exit-'))
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {createTreesCore} from './src/core/index.ts'
    import {openSessionStore} from './src/sqlite/index.ts'
    const storage=openSessionStore(process.argv[1])
    const tree=await createTreesCore({storage,model:'demo',sessionId:process.argv[2],initialState:null,
      async execute(io){
        const record=await io.respond('添加三项',['A','B','C'].map(id=>({id,name:'todo_add',pluginId:'todo',args:{}})))
        await tree.fork({from:{current:io.branch,record}})
        await io.startCall('A')
        await tree.savePluginState({branch:io.branch,pluginId:'todo',version:null,value:['A'],executionId:io.executionId,callId:'A'})
        await io.finishCall('A',{state:'done',text:'1',snapshot:['A']})
        await io.startCall('B')
        await io.progress('B','尚未返回')
        process.exit(73)
      }
    })
    await tree.send({to:tree.initialBranchId,text:'开始'})
    await tree.idle()
  `,
      directory,
      sessionId,
    ],
    { encoding: 'utf8', timeout: 10000 },
  )
  assert.equal(child.status, 73, child.stderr)
  const reader = branchReader()
  const unopened = reader.read(directory, sessionId)
  assert.deepEqual(
    unopened.map((b) => b.state),
    ['running', 'waiting'],
  )
  for (const b of unopened)
    assert.deepEqual(reader.pluginState(directory, sessionId, b.id, pluginId).value, ['A'])
  assert.deepEqual(reader.read(directory, sessionId), unopened)
  const storage = openSessionStore(directory)
  t.after(() => {
    storage.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const events: CoreEvent[] = []
  let executed = 0
  for (let i = 0; i < 2; i++) {
    const initialState = storage.load(sessionId)
    assert.ok(initialState)
    if (i === 1) {
      // Older versions could retain the last progress string after interruption.
      const record = initialState.entries.find((e) => e.table === 'records' && 'calls' in e.value)?.value
      assert.ok(record && 'calls' in record && record.calls)
      record.calls[1].progress = '过期进度'
    }
    const tree = await createTreesCore({
      model: 'demo',
      sessionId,
      storage,
      initialState,
      onEvent: (e) => events.push(e),
      execute: async () => {
        executed++
      },
    })
    await tree.idle()
    for (const { id: current } of tree.branchSummaries()) {
      assert.deepEqual((await tree.pluginState(current, pluginId)).value, ['A'])
      const [, response] = await tree.history({ current })
      assert.deepEqual(
        response.calls?.map((c) => [c.state, c.progress, c.snapshot]),
        [
          ['done', undefined, ['A']],
          ['unknown', undefined, undefined],
          ['skipped', undefined, undefined],
        ],
      )
    }
    await tree.close()
  }
  assert.equal(executed, 0)
  assert.deepEqual(
    events.map((e) => e.type === 'toolResult' && [e.callId, e.state]),
    [
      ['B', 'unknown'],
      ['C', 'skipped'],
    ],
  )
})

test('只读分支查询不初始化空库，不占用会话，不改变旧状态，找不到目标与空状态各自可辨', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trees-plugin-reader-'))
  const reader = branchReader()
  assert.throws(() => reader.pluginState(directory, sessionId, 'missing', pluginId), { code: 'ENOENT' })
  assert.deepEqual(readdirSync(directory), [])
  const storage = openSessionStore(directory)
  t.after(() => {
    storage.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const tree = await createTreesCore({ model: 'demo', storage, sessionId, initialState: null })
  const branch = tree.initialBranchId
  const lookup = () => reader.pluginState(directory, sessionId, branch, pluginId)
  assert.deepEqual(lookup(), { version: null })
  const { version } = await tree.savePluginState({
    branch,
    pluginId,
    version: null,
    value: ['A'],
    schema: 'v2',
  })
  await tree.savePluginState({
    branch,
    pluginId: 'unrelated',
    version: null,
    value: { other: 'private' },
  })
  const result = lookup()
  assert.deepEqual(result, { version, value: ['A'], schema: 'v2' })
  assert.deepEqual(lookup(), await tree.pluginState(branch, pluginId))
  assert.throws(() => reader.pluginState(directory, 'other', branch, pluginId), /incompatible/)
  assert.throws(() => reader.pluginState(directory, sessionId, 'missing', pluginId), /missing_branches/)
  await tree.close()
  storage.close()
  const files = () => readdirSync(directory).map((name) => [name, readFileSync(join(directory, name))])
  const before = files()
  assert.deepEqual(lookup(), result)
  assert.deepEqual(reader.pluginState(directory, sessionId, branch, 'empty'), { version: null })
  assert.deepEqual(files(), before)
})

test('旧库接入插件后，重开还能从无对话的本地版本和压缩前的原出处分别分叉', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'trees-plugin-local-'))
  const storage = openSessionStore(directory)
  const options = { model: 'demo', sessionId, storage }
  t.after(() => {
    storage.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const original = await createTreesCore({ ...options, initialState: null })
  const branch = original.initialBranchId
  await original.close()
  const legacy = storage.load(sessionId)
  assert.ok(legacy && !legacy.entries.some((e) => e.table === 'pluginVersions'))
  const tree = await createTreesCore({
    ...options,
    initialState: legacy,
    async execute(io) {
      await io.respond('原文 ' + io.records.length)
    },
    async generate() {
      return '摘要'
    },
  })
  const a = await tree.savePluginState({ branch, pluginId, version: null, value: ['A'] })
  const b = await tree.savePluginState({ branch, pluginId, version: a.version, value: ['A', 'B'] })
  const { branchId: child } = await tree.forkPluginVersion({ branch, pluginId, version: a.version })
  await tree.savePluginState({ branch: child, pluginId, version: a.version, value: ['A', 'C'] })
  const { branchId: blank } = await tree.fork({ from: { start: branch } })
  await tree.send({ to: branch, text: '第一段' })
  await tree.idle()
  await tree.send({ to: branch, text: '第二段' })
  await tree.idle()
  await tree.savePluginState({ branch, pluginId, version: b.version, value: ['A', 'B', 'D'] })
  const [, line] = await tree.history({ current: branch })
  const point = { branch, source: line.source, record: line.id, writer: branch }
  await tree.control({
    branch,
    kind: 'replace',
    guard: await tree.guard(branch, 'replace'),
    range: { view: line.source, firstSegment: line.segment, lastSegment: line.segment },
  })
  await tree.idle()
  await tree.close()
  const saved = storage.load(sessionId)
  assert.ok(saved)
  const restored = await createTreesCore({ ...options, initialState: saved })
  assert.deepEqual((await restored.pluginState(branch, pluginId)).value, ['A', 'B', 'D'])
  assert.deepEqual((await restored.pluginState(child, pluginId)).value, ['A', 'C'])
  assert.deepEqual(await restored.pluginState(blank, pluginId), { version: null })
  assert.equal((await restored.messageSource(point)).text, '原文 1')
  const previous = await restored.fork({ from: { source: point.source, record: point.record } })
  assert.deepEqual((await restored.pluginState(previous.branchId, pluginId)).value, ['A', 'B'])
  const fromLocal = await restored.forkPluginVersion({ branch, pluginId, version: a.version })
  assert.deepEqual((await restored.pluginState(fromLocal.branchId, pluginId)).value, ['A'])
  assert.deepEqual(await restored.history({ current: fromLocal.branchId }), [])
  await restored.close()
  const revision = saved.entries.find(
    (row) => row.table === 'pluginVersions' && row.key === a.version,
  )?.value
  assert.ok(revision && !('previous' in revision))
  Object.assign(revision, { previous: a.version })
  await assert.rejects(createTreesCore({ ...options, initialState: saved }), /corrupt_plugin_version/)
})
