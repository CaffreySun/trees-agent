import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore, type Invocation, type Line } from '../../src/core/index.ts'
import type { RuntimeTool } from '../../src/core/runtime-tool.ts'
import { executeTurn } from '../../src/core/turn.ts'

function tool(execute: RuntimeTool['execute'], name = 'plugin_write'): RuntimeTool {
  return {
    name,
    label: '工具',
    description: '测试',
    parameters: { type: 'object' },
    pluginId: name,
    execute,
  }
}
const call = (id: string, name = 'plugin_write') => ({ id, name, args: {} })
const result = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} })
const validate = (_tool: unknown, call: Invocation) => call.args

test('单轮按插件排队。先完成的结果先通知，续做仍按声明顺序配对，答复期间的新消息继续处理', async (t) => {
  const other = Promise.withResolvers<void>()
  const replying = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const order: string[] = []
  const turns: Line[][] = []
  const tree = await createTreesCore({
    model: 'demo',
    beforeTool({ callId }) {
      order.push('check:' + callId)
    },
    onEvent(event) {
      if (event.type !== 'toolResult') return
      order.push('saved:' + event.callId)
      if (event.callId === 'other') other.resolve()
    },
    execute(io) {
      return executeTurn(
        io,
        [
          tool(async (id) => {
            if (id === 'first') await other.promise
            return result(id)
          }),
          tool(async (id) => result(id), 'plugin_query'),
        ],
        {
          validate,
          async request(_tools, emit) {
            turns.push(io.records)
            if (turns.length === 1) {
              await emit('先')
              await emit('', '准备工具')
              return {
                text: '先检查',
                calls: [call('first'), call('second'), call('other', 'plugin_query')],
              }
            }
            if (turns.length === 2) {
              await emit('完成')
              replying.resolve()
              await release.promise
              return { text: '完成', calls: [] }
            }
            return { text: '收到补充', calls: [] }
          },
        },
      )
    },
  })
  t.after(() => tree.close())
  const to = tree.initialBranchId
  await tree.send({ to, text: '工作' })
  await replying.promise
  await tree.send({ to, text: '补充' })
  release.resolve()
  await tree.idle()
  assert.deepEqual(order, [
    'check:first',
    'check:other',
    'saved:other',
    'saved:first',
    'check:second',
    'saved:second',
  ])
  assert.equal(turns.length, 3)
  assert.equal(turns[1].at(-1)?.text, '先检查')
  assert.deepEqual(
    turns[1].at(-1)?.calls?.map(({ id, text }) => [id, text]),
    [
      ['first', 'first'],
      ['second', 'second'],
      ['other', 'other'],
    ],
  )
  assert.deepEqual(
    turns[2].map((r) => r.text),
    ['工作', '先检查', '完成', '补充'],
  )
})

test('没有检查插件时，停止仍区分授权中、已派发和排队，迟到进度与结果无效', async (t) => {
  const authorizing = Promise.withResolvers<void>()
  const sent = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  const actions: string[] = []
  const tree = await createTreesCore({
    model: 'demo',
    execute(io) {
      const remote = tool(async (id, args) => {
        authorizing.resolve()
        await release.promise
        await io.checkTool?.(id, args)
        actions.push(id)
        return result('late')
      }, 'mcp_call_tool')
      delete remote.pluginId
      remote.deferredCheck = true
      const local = tool(async (id, _args, _signal, progress) => {
        actions.push(id)
        sent.resolve()
        await release.promise
        progress?.(result('late'))
        return result('late')
      })
      return executeTurn(io, [remote, local], {
        validate,
        async request() {
          return { text: '', calls: [call('approval', remote.name), call('running'), call('queued')] }
        },
      }).finally(finished.resolve)
    },
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '工作' })
  await Promise.all([authorizing.promise, sent.promise])
  await tree.control({ branch, kind: 'stop', guard: await tree.guard(branch, 'stop') })
  release.resolve()
  await finished.promise
  await tree.idle()
  const [, response] = await tree.history({ current: branch })
  assert.deepEqual(actions, ['running'])
  assert.deepEqual(
    response.calls?.map((c) => c.state),
    ['aborted', 'unknown', 'skipped'],
  )
  assert.doesNotMatch(JSON.stringify(response), /late/)
})

test('结果保存被拒时，中止仍在等待的并行调用，迟到授权和输出均不改变收尾', async (t) => {
  const waiting = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<void>()
  const late = Promise.withResolvers<boolean>()
  const actions: string[] = []
  const tree = await createTreesCore({
    model: 'demo',
    sessionId: 'parallel',
    initialState: null,
    storage: {
      async confirmChange(change) {
        const finished = change.put.some(
          (row) =>
            row.table === 'records' && 'calls' in row.value && row.value.calls?.[0].state === 'done',
        )
        if (finished) return { kind: 'rejected', reason: 'test' }
        return { kind: 'committed', changeId: change.changeId, version: change.version }
      },
      async resolveChange() {
        return { kind: 'unknown' }
      },
    },
    execute(io) {
      const first = tool(async (id) => {
        await waiting.promise
        actions.push(id)
        return result(id)
      })
      const external = tool(async (id, args) => {
        waiting.resolve(io.signal)
        await release.promise
        late.resolve(await io.progress(id, 'late'))
        await io.checkTool?.(id, args)
        actions.push(id)
        return result('late')
      }, 'approval')
      external.deferredCheck = true
      return executeTurn(io, [first, external], {
        validate,
        async request() {
          return { text: '处理中', calls: [call('first'), call('queued'), call('other', external.name)] }
        },
      })
    },
  })
  t.after(() => tree.close())
  const to = tree.initialBranchId
  await tree.send({ to, text: '工作' })
  const signal = await waiting.promise
  await tree.idle()
  assert.equal(signal.aborted, true)
  assert.equal((await tree.snapshot()).branches[0].stopped, 'storage_rejected')
  release.resolve()
  assert.equal(await late.promise, false)
  await tree.idle()
  const [, response] = await tree.history({ current: to })
  assert.deepEqual(actions, ['first'])
  assert.deepEqual(
    response.calls?.map((c) => c.state),
    ['unknown', 'skipped', 'aborted'],
  )
  assert.doesNotMatch(JSON.stringify(response), /late/)
})

test('编号无法配对或最终正文冲突时保留已确认正文，整批不执行。空响应不生成记录或重发', async (t) => {
  for (const [reason, text, calls] of [
    ['invalid_call', '已确认', [call('first'), call('first')]],
    ['invalid_call', '已确认', [call('first'), call('')]],
    ['invalid_call', '已确认', [call('first'), call('   ')]],
    ['inconsistent_stream', '改写', [call('first')]],
    ['empty_response', '', []],
  ] as const) {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let requests = 0
    const actions: string[] = []
    const tree = await createTreesCore({
      model: 'demo',
      execute(io) {
        return executeTurn(
          io,
          [
            tool(async (id) => {
              actions.push(id)
              return result(id)
            }),
          ],
          {
            validate,
            async request(_tools, emit) {
              requests++
              if (text) await emit('已确认')
              started.resolve()
              await release.promise
              return { text, calls: [...calls] }
            },
          },
        )
      },
    })
    t.after(() => tree.close())
    const to = tree.initialBranchId
    await tree.send({ to, text: '工作' })
    await started.promise
    const queued = await tree.send({ to, text: '补充' })
    release.resolve()
    await tree.idle()
    assert.equal(requests, 1)
    assert.deepEqual(actions, [])
    assert.equal((await tree.snapshot()).branches[0].stopped, reason)
    assert.equal((await tree.delivery(queued.messageId)).state, 'queued')
    const lines = await tree.history({ current: to })
    assert.deepEqual(
      lines.map((r) => r.text),
      text ? ['工作', '已确认'] : ['工作'],
    )
    assert.equal(lines[1]?.calls, undefined)
    if (text) assert.equal(lines[1].interrupted, true)
  }
})
