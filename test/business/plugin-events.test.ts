import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type Commit,
  type CoreEvent,
  createTreesCore,
  type ToolCheck,
  type Tree,
  TreesError,
} from '../../src/core/index.ts'
import { executeTurn } from '../../src/core/turn.ts'

test('只在分支保存已确认后通知一次，失败、重放与未决变更不提前发布', async (t) => {
  let pending: Commit | undefined
  let resolved = false
  const events: CoreEvent[] = []
  const tree = await createTreesCore({
    sessionId: 'events',
    initialState: null,
    model: 'demo',
    storage: {
      async confirmChange(c) {
        if (c.version === 1) return { kind: 'committed', changeId: c.changeId, version: c.version }
        if (c.put.some((e) => e.table === 'operations' && e.key === 'reject'))
          return { kind: 'rejected', reason: 'test' }
        pending = c
        return { kind: 'unknown' }
      },
      async resolveChange(_session, changeId) {
        if (resolved && pending?.changeId === changeId)
          return { kind: 'committed', changeId, version: pending.version }
        return { kind: 'unknown' }
      },
    },
    onEvent(event) {
      events.push(event)
      throw Error('listener failed')
    },
  })
  t.after(() => tree.close())
  assert.equal(events.length, 1)
  const request = { operationId: 'create', from: { start: tree.initialBranchId } }
  await assert.rejects(tree.fork({ ...request, operationId: 'reject' }), /storage_rejected/)
  await assert.rejects(tree.fork(request), /storage_unknown/)
  assert.equal(events.length, 1)
  resolved = true
  await tree.reconcile()
  const receipt = await tree.fork(request)
  assert.equal(events.length, 2)
  assert.equal(events[1].branch, receipt.branchId)
  assert.equal(tree.branchSummaries().length, 2)
})

test('工具结果回执丢失后等同一变更核实，既不提前通知也不重复执行', async (t) => {
  let awaiting: Commit | undefined
  let confirmed = false
  let dispatches = 0
  const results: CoreEvent[] = []
  const tree = await createTreesCore({
    model: 'demo',
    sessionId: 'tool-result',
    initialState: null,
    storage: {
      async confirmChange(change) {
        if (
          !confirmed &&
          change.put.some(
            (e) => e.table === 'records' && 'calls' in e.value && e.value.calls?.[0].state === 'done',
          )
        ) {
          awaiting = change
          return { kind: 'unknown' }
        }
        return { kind: 'committed', changeId: change.changeId, version: change.version }
      },
      async resolveChange(_session, changeId) {
        return confirmed && awaiting?.changeId === changeId
          ? { kind: 'committed', changeId, version: awaiting.version }
          : { kind: 'unknown' }
      },
    },
    onEvent(e) {
      if (e.type === 'toolResult') results.push(e)
    },
    async execute(io) {
      await executeTurn(
        io,
        [
          {
            name: 'plugin_check',
            label: '检查',
            description: '检查',
            parameters: { type: 'object' },
            pluginId: 'p',
            async execute() {
              dispatches++
              return {
                content: [{ type: 'text', text: 'confirmed' }],
                details: { snapshot: { count: 1 } },
              }
            },
          },
        ],
        {
          validate: (_tool, call) => call.args,
          async request() {
            return {
              text: '回答',
              calls: ['call', 'queued'].map((id) => ({ id, name: 'plugin_check', args: {} })),
            }
          },
        },
      )
    },
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '请求' })
  await assert.rejects(tree.idle(), /storage_unknown/)
  assert.ok((await tree.snapshot()).storagePending)
  assert.equal((await tree.history({ current: branch }))[1].calls?.[0].state, 'running')
  assert.equal(results.length, 0)
  confirmed = true
  await tree.reconcile()
  await tree.reconcile()
  await tree.idle()
  const line = (await tree.history({ current: branch }))[1]
  assert.equal(dispatches, 1)
  assert.deepEqual(line.calls?.[0].snapshot, { count: 1 })
  assert.deepEqual(
    line.calls?.map((call) => call.state),
    ['done', 'skipped'],
  )
  assert.deepEqual(results, [
    {
      type: 'toolResult',
      sessionId: tree.sessionId,
      branch,
      executionId: line.executionId,
      callId: 'call',
      name: 'plugin_check',
      source: 'plugin',
      pluginId: 'p',
      state: 'done',
    },
    {
      type: 'toolResult',
      sessionId: tree.sessionId,
      branch,
      executionId: line.executionId,
      callId: 'queued',
      name: 'plugin_check',
      source: 'plugin',
      pluginId: 'p',
      state: 'skipped',
    },
  ])
})

test('内置工具参数检查之后可拒绝，监听不能替换参数，失败与未执行的通知不带输出', async (t) => {
  const events: CoreEvent[] = []
  const checked: ToolCheck[] = []
  const tree = await createTreesCore({
    model: 'demo',
    beforeTool(event) {
      checked.push(structuredClone(event))
      if (event.callId === 'blocked') return '禁止创建'
      if (event.callId === 'failed') throw Error('private diagnostic')
      event.args.from = { start: 'does-not-exist' }
    },
    onEvent: (event) => events.push(event),
    async execute(io) {
      const args = { from: { response: 'this' } }
      await io.respond('记录', [
        ...['ok', 'blocked', 'failed'].map((id) => ({ name: 'fork_trees_branch', id, args })),
        { id: 'invalid', name: 'fork_trees_branch', args: {} },
        { id: 'aborted', name: 'mcp_call_tool', args: {} },
        { id: 'busy', name: 'bash', args: {} },
        { id: 'never', name: 'read', args: {} },
      ])
      for (const id of ['ok', 'blocked', 'failed', 'invalid']) {
        await io.startCall(id)
        await io.invoke(id)
      }
      await io.startCall('aborted')
      await io.progress('aborted', 'pending')
      await io.finishCall('aborted', { state: 'aborted', text: 'cancelled' })
      await io.startCall('busy')
      await io.progress('busy', 'private progress')
    },
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '开始' })
  await tree.idle()
  assert.equal(tree.branchSummaries().length, 2)
  const line = (await tree.history({ current: branch }))[1]
  const calls = line.calls
  assert.ok(calls)
  assert.deepEqual(
    checked.map((x) => x.callId),
    ['ok', 'blocked', 'failed'],
  )
  for (const e of checked) assert.deepEqual(e.args, { from: { response: 'this' } })
  assert.match(calls[1].text ?? '', /禁止创建/)
  assert.match(calls[2].text ?? '', /tool_check_failed/)
  assert.doesNotMatch(calls[2].text ?? '', /private diagnostic/)
  assert.equal(calls[5].progress, undefined)
  const results = events.filter((e) => e.type === 'toolResult')
  assert.deepEqual(
    results.map((e) => [e.callId, e.state]),
    [
      ['ok', 'done'],
      ['blocked', 'error'],
      ['failed', 'error'],
      ['invalid', 'error'],
      ['aborted', 'aborted'],
      ['busy', 'unknown'],
      ['never', 'skipped'],
    ],
  )
  for (const result of results) {
    assert.deepEqual(Object.keys(result).sort(), [
      'branch',
      'callId',
      'executionId',
      'name',
      'sessionId',
      'source',
      'state',
      'type',
    ])
    assert.equal(result.branch, branch)
    assert.equal(result.sessionId, tree.sessionId)
    assert.equal(result.executionId, line.executionId)
    assert.equal(result.source, result.callId === 'aborted' ? 'mcp' : 'builtin')
  }
  const forks = events.filter((e) => e.type === 'branchCreated')
  assert.equal(forks.length, 2)
  assert.equal(forks[1].origin?.branch, branch)
  assert.equal(forks[1].origin?.record, line.id)
  assert.equal(forks[1].executionId, line.executionId)
})

test('工具快照、本地状态和进度不进入普通请求、摘要、问答、查树或上下文预算', async (t) => {
  const marker = 'only-for-views-9023'
  const inputs: string[] = []
  const reads: string[] = []
  let turns = 0
  let tree: Tree
  tree = await createTreesCore({
    model: 'demo',
    pageChars: 100000,
    measure: (p) => {
      inputs.push(JSON.stringify(p))
      return {}
    },
    generate: async (material) => {
      inputs.push(JSON.stringify(material))
      return material.purpose === 'question'
        ? JSON.stringify({ answer: 'ok', evidence: material.selection })
        : '摘要'
    },
    async execute(io) {
      inputs.push(JSON.stringify(io.records))
      if (++turns === 1) {
        await io.respond('回答', [{ pluginId: 'plugin', id: 'tool', name: 'plugin_add', args: {} }])
        await io.startCall('tool')
        await io.progress('tool', marker)
        await io.finishCall('tool', {
          state: 'done',
          text: 'visible receipt',
          snapshot: { list: [marker] },
        })
      } else if (turns === 2) {
        const record = io.records[1].id
        const path = { source: io.records[1].source }
        const calls = [
          { id: 'read', name: 'read_tree', args: { target: { record } } },
          { id: 'result', name: 'read_tree', args: { target: { record, result: 'tool' } } },
          { id: 'history', name: 'read_tree', args: { target: { path } } },
          { id: 'question', name: 'ask_context', args: { question: 'what?', range: path } },
          { id: 'branches', name: 'list_trees_branches', args: {} },
        ]
        await io.respond('查询', calls)
        for (const call of calls) {
          await io.startCall(call.id)
          const output = await io.invoke(call.id)
          reads.push(output.text)
        }
      } else await io.respond('结束')
    },
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  await tree.savePluginState({ branch, pluginId: 'plugin', version: null, value: [marker] })
  await tree.send({ to: branch, text: '开始' })
  await tree.idle()
  assert.equal(turns, 3)
  assert.equal(reads.length, 5)
  for (const text of reads.slice(0, 3)) assert.match(text, /visible receipt/)
  assert.match(reads[3], /answer/)
  assert.match(reads[4], /branch/)
  assert.deepEqual(await tree.search({ scope: 'session', term: marker }), [])
  const history = await tree.history({ current: branch })
  assert.deepEqual(history[1].calls?.[0].snapshot, { list: [marker] })
  const [first] = history
  await tree.control({
    branch,
    kind: 'replace',
    guard: await tree.guard(branch, 'replace'),
    range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
  })
  await tree.idle()
  assert.equal((await tree.history({ current: branch }))[0].text, '摘要')
  assert.ok(inputs.some((text) => text.includes('"purpose":"question"')))
  assert.ok(inputs.some((text) => text.includes('"purpose":"summary"')))
  for (const input of [...inputs, ...reads]) assert.ok(!input.includes(marker))
})

test('消息出处验证选中路径、编号和写入分支，保留 Markdown，失败工具不取消已定稿回答', async (t) => {
  const waiting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const markdown = '## Report\n\n- A\n- B\n\n~~~js\nconst ok = true\n~~~\n'
  let turn = 0
  const tree = await createTreesCore({
    model: 'demo',
    generate: async () => '摘要正文',
    async execute(io) {
      if (++turn > 1) {
        await io.respond('结束')
        return
      }
      await io.respond(markdown, [{ id: 'check', name: 'test', args: { private: 'hidden' } }])
      await io.startCall('check')
      waiting.resolve()
      await release.promise
      await io.finishCall('check', { state: 'error', text: 'internal result' })
    },
  })
  t.after(() => tree.close())
  const writer = tree.initialBranchId
  await tree.send({ to: writer, text: '原文' })
  await waiting.promise
  const [user, response] = await tree.history({ current: writer })
  const { branchId: branch } = await tree.fork({ from: { current: writer, record: response.id } })
  const [copy] = await tree.history({ current: branch })
  const point = { branch, writer, source: copy.source, record: response.id }
  assert.equal((await tree.messageSource(point)).complete, false)
  release.resolve()
  await tree.idle()
  assert.deepEqual(await tree.messageSource(point), {
    ...point,
    text: markdown,
    kind: 'response',
    complete: true,
  })
  assert.deepEqual(await tree.messageSource({ ...point, record: user.id }), {
    ...point,
    record: user.id,
    text: '原文',
    kind: 'user',
    complete: true,
  })
  await tree.control({
    kind: 'rename',
    branch,
    guard: await tree.guard(branch, 'rename'),
    name: '已改名',
  })
  await tree.control({
    kind: 'replace',
    branch,
    guard: await tree.guard(branch, 'replace'),
    range: { view: copy.source, firstSegment: copy.segment, lastSegment: copy.segment },
  })
  await tree.idle()
  const [summary] = await tree.history({ current: branch })
  assert.equal((await tree.messageSource(point)).text, markdown)
  assert.deepEqual(await tree.messageSource({ branch, source: summary.source, record: summary.id }), {
    branch,
    writer: branch,
    source: summary.source,
    record: summary.id,
    kind: 'summary',
    text: '摘要正文',
    complete: true,
  })
  for (const patch of [
    { branch: writer },
    { writer: branch },
    { source: summary.source },
    { record: 'unknown' },
  ])
    await assert.rejects(tree.messageSource({ ...point, ...patch }), /invalid_plugin_source/)
  await tree.control({
    branch: writer,
    kind: 'sendDirect',
    guard: await tree.guard(writer, 'sendDirect'),
    to: branch,
    text: '分支来信',
  })
  await tree.idle()
  const letter = (await tree.history({ current: branch }))[1]
  assert.equal(
    (await tree.messageSource({ branch, record: letter.id, source: letter.source })).kind,
    'branch',
  )
})

test('截断、异常和取消的回答不能当作完整消息', async (t) => {
  for (const error of ['output_limit', 'execution_failed', 'user_stop']) {
    const produced = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    const tree = await createTreesCore({
      model: 'demo',
      execute: async (io) => {
        await io.respond('部分正文')
        produced.resolve()
        if (error === 'user_stop') await hold.promise
        throw new TreesError(error)
      },
    })
    t.after(() => tree.close())
    const branch = tree.initialBranchId
    await tree.send({ to: branch, text: '请求' })
    await produced.promise
    if (error === 'user_stop')
      await tree.control({ branch, kind: 'stop', guard: await tree.guard(branch, 'stop') })
    hold.resolve()
    await tree.idle()
    const line = (await tree.history({ current: branch }))[1]
    const message = await tree.messageSource({ branch, source: line.source, record: line.id })
    assert.equal(message.complete, false)
    assert.equal(message.reason, error)
  }
})
