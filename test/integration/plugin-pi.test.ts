import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type CoreEvent, createTreesCore, type ToolCheck } from '../../src/core/index.ts'
import { createPi } from '../../src/pi/index.ts'
import { capture, fixture, frames } from '../support/completions.ts'

const definition = {
  name: 'plugin_check',
  label: 'Check',
  description: 'Check a string',
  parameters: { type: 'object', required: ['value'], properties: { value: { type: 'string' } } },
}
test('Trees 对通过校验的实际参数逐次检查，未获授权、缺工具和缺参数均不触发检查', async (t) => {
  const calls = [
    { name: definition.name, id: 'first', args: { value: 'one' } },
    { name: definition.name, id: 'blocked', args: { value: 'two' } },
    { name: definition.name, id: 'missing-argument', args: {} },
    { name: 'missing', id: 'missing-tool', args: {} },
    { name: 'mcp_call_tool', id: 'denied', args: { value: 'forbidden' } },
    { name: 'mcp_call_tool', id: 'external', args: { value: 'external' } },
    { name: 'list_trees_branches', id: 'tree', args: {} },
    { name: 'read', id: 'local', args: { value: 'file' } },
  ]
  const provider = capture((_, n) => (n ? frames('完成') : frames('收到', calls)))
  const checked: ToolCheck[] = []
  const events: CoreEvent[] = []
  const invoked: string[] = []
  const tree = await createTreesCore({
    model: 'demo',
    beforeTool(event) {
      checked.push(structuredClone(event))
      event.args.value = 'rewritten'
      if (event.callId === 'blocked') return '已拒绝这一次'
    },
    onEvent: (e) => events.push(e),
    ...createPi({
      connection: () => fixture,
      fetch: provider.fetch,
      tools: (io) =>
        [definition.name, 'mcp_call_tool', 'read'].map((name) => ({
          ...definition,
          name,
          pluginId: name === definition.name ? 'p' : undefined,
          deferredCheck: name === 'mcp_call_tool',
          async execute(id, args) {
            const input = args as { value: string }
            if (name === 'mcp_call_tool') {
              if (id === 'denied') throw Error('permission denied')
              await io.checkTool?.(id, input)
            }
            invoked.push(input.value)
            return { content: [{ type: 'text' as const, text: 'result for ' + id }], details: {} }
          },
        })),
    }),
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '请求' })
  await tree.idle()
  assert.deepEqual(invoked.sort(), ['external', 'file', 'one'])
  assert.deepEqual(checked.map((e) => e.callId).sort(), [
    'blocked',
    'external',
    'first',
    'local',
    'tree',
  ])
  const [, line] = await tree.history({ current: branch })
  const results = events.filter((e) => e.type === 'toolResult')
  assert.equal(results.length, calls.length)
  for (const item of checked) {
    const { args, ...identity } = item
    assert.deepEqual(args, calls.find((c) => c.id === item.callId)?.args)
    assert.equal(
      item.source,
      item.callId === 'external' ? 'mcp' : item.name === definition.name ? 'plugin' : 'builtin',
    )
    const state = item.callId === 'blocked' ? 'error' : 'done'
    assert.deepEqual(
      results.find((e) => e.callId === item.callId),
      { ...identity, type: 'toolResult', state },
    )
  }
  for (const id of ['missing-argument', 'missing-tool', 'denied'])
    assert.equal(results.find((e) => e.callId === id)?.state, 'error')
  assert.match(line.calls?.[1].text ?? '', /已拒绝这一次/)
  assert.equal(provider.packets.length, 2)
  assert.match(JSON.stringify(provider.packets[1].messages), /已拒绝这一次/)
})

test('参数解析错误不能退化成无参调用，原生工具严格检查，宿主检查与执行使用同一份兼容转换结果', async (t) => {
  const calls = [
    { id: 'malformed', name: definition.name, args: [] },
    { id: 'native-malformed', name: 'list_trees_branches', args: [] },
    { id: 'native-strict', name: 'list_trees_branches', args: { branch: 42 } },
    { id: 'coerced', name: definition.name, args: { count: '2' } },
    { id: 'empty', name: definition.name, args: {} },
    { id: 'native-missing', name: 'check_delivery', args: {} },
    {
      id: 'native-duplicate',
      name: 'fork_trees_branch',
      args: { from: { response: 'this' }, task: { attachments: ['same', 'same'] } },
    },
    {
      id: 'native-limit',
      name: 'send_to_trees_branch',
      args: { to: 'other', message: { attachments: Array.from({ length: 21 }, (_, i) => 'id-' + i) } },
    },
  ]
  const provider = capture((_, n) => (n ? frames('完成') : frames('检查', calls)))
  const seen: unknown[] = []
  const tree = await createTreesCore({
    model: 'demo',
    beforeTool({ callId, args }) {
      seen.push(['check', callId, args.count])
      args.count = 10
    },
    ...createPi({
      connection: () => fixture,
      fetch: provider.fetch,
      tools: () => [
        {
          ...definition,
          parameters: { type: 'object', properties: { count: { type: 'integer' } } },
          pluginId: 'p',
          async execute(id, input) {
            seen.push(['run', id, input.count])
            return { content: [{ type: 'text', text: 'ok' }], details: {} }
          },
        },
      ],
    }),
  })
  t.after(() => tree.close())
  const to = tree.initialBranchId
  await tree.send({ to, text: '请求' })
  await tree.idle()
  const [, line] = await tree.history({ current: to })
  assert.deepEqual(
    line.calls?.map((c) => c.state),
    ['error', 'error', 'error', 'done', 'done', 'error', 'error', 'error'],
  )
  assert.deepEqual(line.calls?.[3].args, { count: '2' })
  assert.deepEqual(seen, [
    ['check', 'coerced', 2],
    ['run', 'coerced', 2],
    ['check', 'empty', undefined],
    ['run', 'empty', undefined],
  ])
  const results = provider.packets[1].messages.filter((m) => m.role === 'tool')
  assert.deepEqual(
    results.map((r) => r.tool_call_id),
    calls.map((c) => c.id),
  )
  for (const item of results.slice(0, 3)) assert.match(item.content, /invalid_arguments/)
  assert.match(results[5].content, /messageId: missing/)
  assert.match(results[6].content, /task\.attachments: expected unique items/)
  assert.match(results[7].content, /message\.attachments: expected at most 20/)
})

test('只发送并执行本轮声明，模型请求期间的注册变化不替换绑定，宿主私有信息不计入预算', async (t) => {
  const seen: string[] = []
  const binding = {
    ...structuredClone(definition),
    label: 'private-label',
    pluginId: 'private-registration',
    async execute(id: string) {
      seen.push(id)
      return { content: [], details: {} }
    },
  }
  const hidden = { ...binding, name: 'not_declared' }
  const provider = capture((_, n) => {
    if (n) return frames('完成')
    binding.execute = async () => {
      seen.push('new-registration')
      return { content: [], details: {} }
    }
    binding.pluginId = 'private-replacement'
    binding.parameters.required.push('later')
    return frames('调用', [
      { id: 'old', name: binding.name, args: { value: 'old' } },
      { id: 'hidden', name: hidden.name, args: { value: 'hidden' } },
    ])
  })
  const connection = () => fixture
  const adapter = createPi({
    connection,
    tools: () => [binding, hidden],
    toolSchemas: [binding],
    fetch: provider.fetch,
  })
  const task = { model: 'demo', branch: 'b', purpose: 'task' as const, records: [], selection: [] }
  const { name, description, parameters } = definition
  const pure = createPi({ connection, toolSchemas: [{ name, description, parameters }] })
  assert.deepEqual(adapter.measure(task), pure.measure(task))
  assert.ok(adapter.measure(task).fixed > createPi({ connection }).measure(task).fixed)
  const tree = await createTreesCore({ model: 'demo', ...adapter })
  t.after(() => tree.close())
  const to = tree.initialBranchId
  await tree.send({ to, text: '请求' })
  await tree.idle()
  assert.deepEqual(seen, ['old'])
  const [, line] = await tree.history({ current: to })
  assert.equal(line.calls?.[0].pluginId, 'private-registration')
  assert.deepEqual(
    line.calls?.map((call) => call.state),
    ['done', 'error'],
  )
  const first = provider.packets[0]
  assert.ok(first.tools?.some((t) => t.function.name === binding.name))
  assert.doesNotMatch(JSON.stringify(first), /private-|not_declared|"later"/)
  assert.match(JSON.stringify(provider.packets[1].messages), /not found/)
})

test('声明与绑定不一致、重名或动态工具实际超出窗口，均在请求前停止', async (t) => {
  const tool = {
    ...definition,
    async execute() {
      return { content: [], details: {} }
    },
  }
  for (const [reason, bindings, schemas] of [
    ['settings_changed', [{ ...tool, description: '已修改' }], [definition]],
    ['settings_changed', [], [definition]],
    ['duplicate_tool', [tool, tool], [definition]],
    ['duplicate_tool', [{ ...tool, name: 'list_trees_branches' }], undefined],
    ['capacity_exceeded', [{ ...tool, description: 'a'.repeat(200_000) }], undefined],
  ] as const) {
    const provider = capture(() => frames('完成'))
    const tree = await createTreesCore({
      model: 'demo',
      ...createPi({
        connection: () => fixture,
        tools: () => [...bindings],
        toolSchemas: schemas && [...schemas],
        fetch: provider.fetch,
      }),
    })
    t.after(() => tree.close())
    await tree.send({ to: tree.initialBranchId, text: '请求' })
    await tree.idle()
    assert.equal(provider.packets.length, 0)
    assert.equal((await tree.snapshot()).branches[0].stopped, reason)
  }
})

test('入队估算后 SDK 刷新了登记清单，发送前按新声明复核窗口', async (t) => {
  let registration = definition
  const provider = capture(() => frames('完成'))
  const adapter = createPi({
    connection: () => fixture,
    get toolSchemas() {
      return [registration]
    },
    tools: () => [
      {
        ...registration,
        async execute() {
          return { content: [], details: {} }
        },
      },
    ],
    fetch: provider.fetch,
  })
  const tree = await createTreesCore({
    model: 'demo',
    ...adapter,
    execute(io) {
      registration = { ...definition, description: 'a'.repeat(200_000) }
      return adapter.execute(io)
    },
  })
  t.after(() => tree.close())
  await tree.send({ to: tree.initialBranchId, text: '请求' })
  await tree.idle()
  assert.notEqual(registration, definition)
  assert.equal(provider.packets.length, 0)
  assert.equal((await tree.snapshot()).branches[0].stopped, 'capacity_exceeded')
})

test('同插件等待上一项保存，独立插件并行，不让已取消的检查放行迟到调用', async (t) => {
  const provider = capture(() =>
    frames('', [
      { id: 'one', name: 'plugin_check', args: { value: 'one' } },
      { id: 'two', name: 'plugin_check', args: { value: 'two' } },
      { id: 'other', name: 'plugin_other', args: { value: 'other' } },
    ]),
  )
  const active = Promise.withResolvers<AbortSignal>()
  const other = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const checks: string[] = []
  const actions: string[] = []
  const tree = await createTreesCore({
    model: 'demo',
    async beforeTool({ callId }, signal) {
      checks.push(callId)
      if (callId === 'one') {
        active.resolve(signal)
        await release.promise
      }
    },
    onEvent(e) {
      if (e.type === 'toolResult' && e.callId === 'other') other.resolve()
    },
    ...createPi({
      connection: () => fixture,
      fetch: provider.fetch,
      tools: () =>
        ['plugin_check', 'plugin_other'].map((name) => ({
          ...definition,
          name,
          pluginId: name,
          async execute(id) {
            actions.push(id)
            return { content: [{ type: 'text', text: id }], details: {} }
          },
        })),
    }),
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '开始' })
  const signal = await active.promise
  await other.promise
  await tree.control({ branch, kind: 'stop', guard: await tree.guard(branch, 'stop') })
  assert.equal(signal.aborted, true)
  release.resolve()
  await tree.idle()
  assert.deepEqual(checks.sort(), ['one', 'other'])
  assert.deepEqual(actions, ['other'])
  const calls = (await tree.history({ current: branch }))[1].calls
  assert.deepEqual(
    calls?.map((c) => c.state),
    ['aborted', 'skipped', 'done'],
  )
})

test('文字建议首次和重试均只发送确认的原文，不带会话指令、工具或历史', async () => {
  const provider = capture((_, n) => (n === 0 ? new Response('', { status: 503 }) : frames('建议内容')))
  const adapter = createPi({
    connection: () => fixture,
    fetch: provider.fetch,
    instructions() {
      throw Error('should not read instructions')
    },
    tools() {
      throw Error('should not register tools')
    },
    toolSchemas: [definition],
    retry: () => ({ count: 1, interval: 1 }),
  })
  const text = '仅处理以下两个条目\n\n- line 1\n- line 2\n'
  assert.equal(await adapter.suggest('demo', undefined, text, new AbortController().signal), '建议内容')
  assert.equal(provider.packets.length, 2)
  for (const packet of provider.packets) {
    assert.equal(packet.model, fixture.model)
    assert.deepEqual(packet.messages, [{ role: 'user', content: text }])
    assert.equal(packet.tools, undefined)
  }
})

test('建议拒绝截断、空白、模型索要工具和已取消的回复', async () => {
  for (const [response, code] of [
    [frames('片段', [], 'length'), 'output_limit'],
    [frames('  '), 'empty_response'],
    [frames('片段', [{ name: definition.name, args: { value: 'one' } }]), 'unexpected_tool'],
  ] as const) {
    const provider = capture(() => response)
    const adapter = createPi({ connection: () => fixture, fetch: provider.fetch })
    await assert.rejects(adapter.suggest('demo', undefined, '确认', new AbortController().signal), {
      code,
    })
    assert.equal(provider.packets.length, 1)
    assert.equal(provider.packets[0].tools, undefined)
  }
  const late = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  const controller = new AbortController()
  const provider = capture(() => {
    started.resolve()
    return late.promise
  })
  const adapter = createPi({ connection: () => fixture, fetch: provider.fetch })
  const result = adapter.suggest('demo', undefined, '确认', controller.signal)
  await started.promise
  controller.abort()
  late.resolve(frames('来迟'))
  await assert.rejects(result, /aborted/i)
  await assert.rejects(adapter.suggest('demo', undefined, '取消', controller.signal), /aborted/i)
  assert.equal(provider.packets.length, 1)
})
