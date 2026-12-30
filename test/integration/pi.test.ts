import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore } from '../../src/core/index.ts'
import { createPi } from '../../src/pi/index.ts'
import { capture, fixture, frames } from '../support/completions.ts'

test('网关在流内报告推理长度耗尽时提示调整输出预留，不重发或保存推理正文', async (t) => {
  const response = [
    { choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'private trace' } }] },
    { error: { type: 'length_error', message: 'finish_reason length during reasoning' } },
  ]
  const f = capture(
    () =>
      new Response(response.map((x) => 'data: ' + JSON.stringify(x) + '\n\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
      }),
  )
  const tree = await createTreesCore({
    model: 'm',
    thinking: 'max',
    ...createPi({
      connection: () => ({ ...fixture, model: 'org/deepseek-v4.1-flash' }),
      fetch: f.fetch,
    }),
  })
  t.after(() => tree.close())
  const to = tree.initialBranchId
  await tree.send({ to, text: '继续' })
  await tree.idle()
  assert.equal((await tree.snapshot()).branches[0].stopped, 'output_limit')
  assert.equal(f.packets.length, 1)
  assert.equal((await tree.history({ current: to })).length, 1)
})

test('网关已返回 200 后报告上游超时、断流或过载仍可重试，参数错误和未知拒绝保持暂停', async () => {
  const cases = [
    ['upstream request timeout', true],
    ['unexpected EOF', true],
    ['server overloaded, please retry', true],
    ['upstream 502 Bad Gateway', true],
    ['上游服务繁忙，请稍后重试', true],
    ['invalid_request_error: invalid timeout parameter', false],
    ['access denied', false],
  ] as const
  await Promise.all(
    cases.map(async ([message, retry]) => {
      const f = capture((_, i) =>
        i
          ? frames('恢复')
          : new Response('data: ' + JSON.stringify({ error: { message } }) + '\n\n', {
              headers: { 'content-type': 'text/event-stream' },
            }),
      )
      const tree = await createTreesCore({
        model: 'm',
        ...createPi({
          connection: () => fixture,
          fetch: f.fetch,
          retry: () => ({ count: 1, interval: 1 }),
        }),
      })
      try {
        const to = tree.initialBranchId
        await tree.send({ to, text: '开始' })
        await tree.idle()
        assert.equal(f.packets.length, retry ? 2 : 1, message)
        assert.deepEqual(
          (await tree.history({ current: to })).map((l) => l.text),
          retry ? ['开始', '恢复'] : ['开始'],
        )
      } finally {
        await tree.close()
      }
    }),
  )
})

test('网络异常和限流在同一轮重试，遵守 Retry-After，工具只运行一次，额度只扣一次', async () => {
  const sent: number[] = []
  const provider = capture((_, i) => {
    sent.push(Date.now())
    if (i === 0) throw new TypeError('fetch failed')
    if (i === 1) return new Response('busy', { status: 429, headers: { 'Retry-After': '2' } })
    if (i === 2) return frames('', [{ name: 'check', args: {} }])
    return frames('完成')
  })
  let count = 0
  const tree = await createTreesCore({
    model: 'm',
    maxCalls: 2,
    ...createPi({
      connection: () => fixture,
      fetch: provider.fetch,
      retry: () => ({ count: 2, interval: 1 }),
      tools: () => [
        {
          name: 'check',
          label: '验证',
          description: '验证',
          parameters: { type: 'object', properties: {} },
          async execute() {
            count++
            return { content: [{ type: 'text', text: '执行成功' }], details: {} }
          },
        },
      ],
    }),
  })
  try {
    const to = tree.initialBranchId
    await tree.send({ to, text: '核对' })
    await tree.idle()
    assert.equal(sent.length, 4)
    assert.ok(sent[1] - sent[0] >= 950 && sent[2] - sent[1] >= 1950)
    assert.equal(count, 1)
    assert.deepEqual(
      (await tree.history({ current: to })).map((x) => x.text),
      ['核对', '', '完成'],
    )
  } finally {
    await tree.close()
  }
})

test('重试等待可取消，额度和参数错误不会重试，切换密钥后不发送原请求', async () => {
  for (const mode of ['cancel', 'rotate', 'exhaust', 'quota', 'bad', 'long', 'empty']) {
    const f = capture((_, i) => {
      if (mode === 'empty') return i === 0 ? frames('', [], null) : frames('恢复')
      const status = mode === 'quota' || mode === 'long' ? 429 : mode === 'bad' ? 400 : 503
      return Response.json(
        { error: { message: mode === 'quota' ? 'insufficient_quota' : 'busy' } },
        { status, headers: mode === 'long' ? { 'Retry-After': '301' } : {} },
      )
    })
    const connection = { ...fixture }
    const tree = await createTreesCore({
      model: 'm',
      ...createPi({
        connection: () => connection,
        fetch: f.fetch,
        retry: () => ({ count: 1, interval: 1 }),
      }),
    })
    try {
      const branch = tree.initialBranchId
      await tree.send({ to: branch, text: '请求' })
      if (mode === 'cancel' || mode === 'rotate') {
        for (let i = 0; i < 100 && !(await tree.snapshot()).branches[0].retry; i++)
          await new Promise((done) => setTimeout(done, 5))
        assert.equal((await tree.snapshot()).branches[0].retry?.attempt, 1)
        if (mode === 'cancel')
          await tree.control({ branch, kind: 'stop', guard: await tree.guard(branch, 'stop') })
        else connection.apiKey = 'fake-replacement'
      }
      await tree.idle()
      const state = (await tree.snapshot()).branches[0]
      assert.equal(f.packets.length, mode === 'empty' || mode === 'exhaust' ? 2 : 1, mode)
      assert.equal(state.retry, undefined)
      if (mode === 'empty') assert.equal(state.state, 'idle')
      else {
        assert.equal(state.state, 'stopped')
        assert.equal((await tree.history({ current: branch })).length, 1)
      }
      if (mode === 'rotate') assert.equal(state.stopped, 'settings_changed')
    } finally {
      await tree.close()
    }
  }
})

test('pi-ai 解析真实流，Trees 执行单轮，按协议传工具结果和调用编号', async () => {
  const f = capture((_, i) =>
    i === 0 ? frames('我来查', [{ name: 'check', args: { name: '根目录' } }]) : frames('核对完成'),
  )
  const calls: string[] = []
  const adapter = createPi({
    connection: () => fixture,
    fetch: f.fetch,
    tools: () => [
      {
        name: 'check',
        description: '查询',
        label: '查',
        parameters: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
          additionalProperties: false,
        },
        async execute(id, args) {
          calls.push(id, JSON.stringify(args))
          return { content: [{ type: 'text', text: '校验成功' }], details: {} }
        },
      },
    ],
  })
  const tree = await createTreesCore({ model: 'm', ...adapter })
  await tree.send({ to: tree.initialBranchId, text: '核对📝' })
  await tree.idle()
  assert.deepEqual(calls, ['c0', '{"name":"根目录"}'])
  assert.equal(f.packets.length, 2)
  assert.equal(f.packets[0].model, fixture.model)
  assert.ok(f.packets[0].tools?.some((x) => x.function.name === 'check'))
  const last = f.packets[1].messages.at(-1)
  assert.equal(last?.role, 'tool')
  assert.equal(last?.tool_call_id, 'c0')
  assert.match(last?.content ?? '', /校验成功/)
  const result = await tree.history({ current: tree.initialBranchId })
  assert.deepEqual(
    result.map((r) => r.text),
    ['核对📝', '我来查', '核对完成'],
  )
  assert.equal(result[1].calls?.[0].state, 'done')
  await tree.close()
})

test('参数截断、断流、服务拒绝均不执行工具或重试，不在记录中暴露凭据', async () => {
  for (const reason of ['length', null, 'denied']) {
    let ran = 0
    const f = capture(() =>
      reason === 'denied'
        ? new Response('{"error":{"message":"401 testing-only"}}', { status: 401 })
        : frames('局部输出', [{ name: 'write', args: {} }], reason),
    )
    const tree = await createTreesCore({
      model: 'm',
      ...createPi({
        connection: () => fixture,
        fetch: f.fetch,
        tools: () => [
          {
            name: 'write',
            label: '写',
            description: '写',
            parameters: { type: 'object', properties: {} },
            async execute() {
              ran++
              return { content: [], details: {} }
            },
          },
        ],
      }),
    })
    await tree.send({ to: tree.initialBranchId, text: '更新' })
    await tree.idle()
    const b = (await tree.snapshot()).branches[0]
    const history = await tree.history({ current: b.id })
    assert.equal(ran, 0)
    assert.equal(b.state, 'stopped')
    assert.equal(f.packets.length, 1)
    assert.doesNotMatch(JSON.stringify([history, b]), /testing-only/)
    if (reason === 'length') {
      assert.equal(history[1].calls?.[0].state, 'skipped')
      assert.equal(history[1].truncated, true)
      assert.equal(b.stopped, 'output_limit')
    } else if (reason === 'denied') {
      assert.equal(history.length, 1)
      assert.equal(b.stopped, 'unauthorized')
    } else assert.equal(history[1].text, '局部输出')
    await tree.close()
  }
})

test('同名分支的精确引用在摘要、转发、自动压缩和上下文询问中都与原文一致', async () => {
  const f = capture(() => frames('收到'))
  const provider = createPi({ connection: () => fixture, fetch: f.fetch })
  for (const purpose of ['summary', 'send', 'automatic', 'question'] as const) {
    for (const id of ['branch-A', 'branch-B']) {
      const mentions = [{ kind: 'branch' as const, id, span: [4, 7] as [number, number] }]
      await provider.generate(
        {
          purpose,
          model: 'm',
          branch: 'source',
          selection: ['r'],
          question: purpose === 'question' ? '引用了谁' : undefined,
          records: [
            {
              id: 'r',
              branch: 'source',
              kind: 'message',
              actor: 'user',
              created: 0,
              text: '请查看 @复查',
              mentions,
              node: 'private-node',
              source: 'private-path',
              segment: 'part',
            },
          ],
        },
        new AbortController().signal,
      )
      const packet = f.packets.at(-1)
      const data = JSON.parse(packet?.messages.at(-1)?.content ?? '{}')
      assert.deepEqual(data.records[0].mentions, mentions, purpose)
      assert.equal(data.records[0].text, '请查看 @复查')
      assert.doesNotMatch(JSON.stringify(packet), /private-node|private-path/)
    }
  }
})

test('独立摘要只发一次纯文本请求，不携带项目指令、工具或私有节点句柄', async () => {
  const f = capture(() => frames('概括原话'))
  const provider = createPi({
    connection: () => fixture,
    instructions: () => '顶层项目指令',
    fetch: f.fetch,
  })
  const text = await provider.generate(
    {
      purpose: 'summary',
      model: 'm',
      branch: 'a',
      selection: ['r1'],
      records: [
        {
          node: 'PRIVATE',
          source: 'source',
          segment: 'seg',
          id: 'r1',
          text: '原话',
          branch: 'a',
          created: 0,
          kind: 'message',
          actor: 'user',
        },
      ],
    },
    new AbortController().signal,
  )
  assert.equal(text, '概括原话')
  assert.equal(f.packets.length, 1)
  assert.equal(f.packets[0].tools, undefined)
  assert.doesNotMatch(JSON.stringify(f.packets), /顶层项目指令|PRIVATE/)
  assert.match(JSON.stringify(f.packets), /r1/)
  const summary = f.packets[0].messages[0].content
  assert.doesNotMatch(summary, /\p{Script=Han}/u)
  assert.match(summary, /repetitive logs/)
  assert.match(summary, /selection.*outside.*footnotes/)
  assert.match(summary, /language.*user/i)
  assert.match(summary, /language preferences/)
})

test('Trees 提供八个原生会话树工具，只接收经本次执行绑定的调用', async () => {
  const f = capture((_, i) =>
    i === 0
      ? frames('', [{ name: 'fork_trees_branch', args: { from: { response: 'this' }, name: '备选' } }])
      : frames('创建完成'),
  )
  const tree = await createTreesCore({
    model: 'm',
    ...createPi({ connection: () => fixture, fetch: f.fetch }),
  })
  await tree.send({ to: tree.initialBranchId, text: '创建备选' })
  await tree.idle()
  assert.deepEqual(
    f.packets[0].tools?.map((t) => t.function.name),
    [
      'list_trees_branches',
      'read_tree',
      'search_tree',
      'ask_context',
      'fork_trees_branch',
      'send_to_trees_branch',
      'check_delivery',
      'compress_context',
    ],
  )
  const [a, b] = (await tree.snapshot()).branches
  const descriptions = new Map(f.packets[0].tools?.map(({ function: f }) => [f.name, f.description]))
  assert.doesNotMatch(JSON.stringify(f.packets[0].tools), /\p{Script=Han}/u)
  assert.match(descriptions.get('list_trees_branches') ?? '', /\{\}.*all.*branch.*only/)
  assert.match(descriptions.get('read_tree') ?? '', /locations.*"range":\{"originalOf"/)
  assert.match(
    descriptions.get('read_tree') ?? '',
    /"position":\{"current":"branch ID","record":"record ID"\}/,
  )
  assert.match(descriptions.get('read_tree') ?? '', /source.*source ID.*result.*calls\[\]\.id/)
  assert.match(descriptions.get('ask_context') ?? '', /evidencePoints.*selection.*summary/)
  assert.match(descriptions.get('ask_context') ?? '', /"compression":\{"latest":"self"\},"full":true/)
  assert.match(descriptions.get('fork_trees_branch') ?? '', /current.*source/)
  assert.match(descriptions.get('fork_trees_branch') ?? '', /ambiguous.*ask/i)
  for (const name of ['list_trees_branches', 'fork_trees_branch', 'send_to_trees_branch'])
    assert.match(descriptions.get(name) ?? '', /conversation branch/)
  const system = f.packets[0].messages[0].content
  assert.match(system, /send_to_trees_branch/)
  assert.doesNotMatch(system, /\b(list_branches|fork_tree|send_branch)\b/)
  assert.equal(b.name, '备选')
  assert.equal(f.packets.length, 2)
  assert.match(f.packets[1].messages.at(-1)?.content ?? '', new RegExp(b.id))
  assert.equal((await tree.history({ current: a.id }))[1].calls?.[0].state, 'done')
  assert.equal((await tree.history({ current: b.id })).length, 2)
  await tree.close()
})

test('每轮公开真实窗口与预留量，UTF-8 字节硬上限单独计算，未知窗口不捏造 token 精度', async () => {
  const f = capture(() => frames('好'))
  const provider = createPi({
    connection: (id) => ({
      ...fixture,
      contextWindow: id === 'unreported' ? undefined : fixture.contextWindow,
      maxBatchBytes: 8,
    }),
    fetch: f.fetch,
  })
  const tree = await createTreesCore({ model: 'm', ...provider })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '你好' })
  await tree.idle()
  assert.match(f.packets[0].messages[0].content, /64000/)
  assert.match(f.packets[0].messages[0].content, /2048/)
  await tree.control({
    kind: 'model',
    branch: a,
    model: 'unreported',
    guard: await tree.guard(a, 'model'),
  })
  await tree.send({ to: a, text: '测试' })
  await tree.idle()
  assert.match(f.packets[1].messages[0].content, /window unknown/)
  await tree.send({ to: a, text: '测试📝' })
  await tree.idle()
  assert.equal(f.packets.length, 2)
  assert.equal((await tree.snapshot()).branches[0].overflow?.unit, 'bytes')
  await tree.close()
})

test('并发名额限制实际请求，父响应交给工具时释放名额供独立问答使用', async () => {
  const start = Promise.withResolvers<void>(),
    go = Promise.withResolvers<void>()
  const f = capture(async (packet, i) => {
    if (i === 0) {
      start.resolve()
      await go.promise
      const row = JSON.parse(packet.messages.at(-1)?.content ?? '{}')
      return frames('', [
        {
          name: 'ask_context',
          args: { question: '原话', range: { on: { current: row.branch }, through: row.record } },
        },
      ])
    }
    if (!packet.tools) return frames('{"answer":"材料不足","evidence":[]}')
    return frames('完成')
  })
  const tree = await createTreesCore({
    model: 'm',
    maxCalls: 5,
    ...createPi({ connection: () => fixture, fetch: f.fetch, parallelism: 1 }),
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '请问' })
  await start.promise
  await tree.fork({ from: { start: a }, task: '另一项' })
  await new Promise<void>((done) => setImmediate(done))
  const launched = f.packets.length
  go.resolve()
  await tree.idle()
  assert.equal(launched, 1)
  assert.equal(f.packets.length, 4)
  const question = f.packets.find((packet) => !packet.tools)
  const prompt = question?.messages[0].content ?? ''
  assert.doesNotMatch(prompt, /\p{Script=Han}/u)
  assert.match(prompt, /directly support.*uncertain.*"evidence":\[\]/)
  assert.match(prompt, /even if.*record.*gap/)
  assert.match(prompt, /language of the question/)
  assert.equal(JSON.parse(question?.messages[1].content ?? '{}').question, '原话')
  assert.equal((await tree.snapshot()).allowance?.used, 4)
  await tree.close()
})

test('空历史也超过本地输入字节预算时可按序恢复，不能把未知窗口当作超限', async () => {
  let to = ''
  const source = '约束'.repeat(4500)
  const f = capture((_, i) =>
    i === 0
      ? frames('', [{ name: 'send_to_trees_branch', args: { to, message: { text: source } } }])
      : frames('已处理'),
  )
  const pi = createPi({
    connection: (id) => ({ ...fixture, contextWindow: id === '小' ? 10000 : 100000, maxTokens: 1000 }),
    fetch: f.fetch,
  })
  const tree = await createTreesCore({ model: '大', ...pi })
  to = (await tree.fork({ from: { start: tree.initialBranchId }, model: '小' })).branchId
  await tree.send({ to: tree.initialBranchId, text: '分发' })
  await tree.idle()
  const branch = (await tree.snapshot()).branches[1]
  assert.equal(branch.overflow?.unit, 'bytes')
  const key = branch.queue[0]
  assert.equal(branch.overflow?.referenceId, key)
  await tree.control({
    branch: to,
    kind: 'acceptReference',
    confirmed: true,
    messageId: key,
    guard: await tree.guard(to, 'acceptReference', key),
  })
  await tree.idle()
  const task = JSON.stringify(f.packets.at(-1)?.messages)
  assert.ok(task.includes(key) && task.includes('attachment') && !task.includes(source))
  const received = JSON.parse(f.packets.at(-1)?.messages.at(-1)?.content ?? '{}')
  assert.notEqual(received.record, key)
  assert.deepEqual(received.attachment.read_tree, { target: { message: key } })
  assert.equal(received.text, 'Message body available by reference.')
  assert.equal((await tree.history({ current: to }))[0].text, '原文引用')
  assert.match(f.packets.at(-1)?.messages[0].content ?? '', /attachment.*messageId.*page.cursor/)
  assert.doesNotMatch(f.packets[0].messages[0].content, /attachment/)
  assert.equal((await tree.delivery(key)).receivedAs, 'reference')
  await tree.close()
  const unknown = createPi({ connection: () => ({ ...fixture, contextWindow: undefined }) })
  assert.equal(
    unknown.measure({ branch: to, model: '?', records: [], selection: [], purpose: 'task' }).window,
    undefined,
  )
})
test('历史答复保持原文，紧随其后的工具结果、来信和续接请求标明上一条助手记录', async () => {
  const f = capture((_, index) =>
    index === 0
      ? frames('开始检查', [{ name: 'list_trees_branches', args: {} }])
      : frames(index === 1 ? '查完了' : '收到'),
  )
  const tree = await createTreesCore({
    model: 'm',
    ...createPi({ connection: () => fixture, fetch: f.fetch }),
  })
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '查一下' })
  await tree.idle()
  await tree.send({ to: branch, text: '下一步' })
  await tree.idle()
  const rows = await tree.history({ current: branch })
  const messages = f.packets[2].messages
  const answers = messages.filter((m) => m.role === 'assistant')
  assert.deepEqual(
    answers.map((m) => m.content),
    ['开始检查', '查完了'],
  )
  const tool = messages.find((m) => m.role === 'tool')
  assert.ok(tool)
  const meta = (record: string) => ({ record, branch })
  assert.deepEqual(JSON.parse(tool.content).previousResponse, meta(rows[1].id))
  const next = JSON.parse(messages.at(-1)?.content ?? '{}')
  assert.deepEqual(next.previousResponse, meta(rows[2].id))
  assert.equal(next.text, '下一步')
  assert.equal(next.record, rows[3].id)
  assert.ok(messages[0].content.includes('previousResponse'))
  await tree.close()
})
test('截断后继续仍标明半条响应，重建下轮历史时保留续接位置', async () => {
  const f = capture((_, index) => (index === 0 ? frames('未完', [], 'length') : frames('补全')))
  const tree = await createTreesCore({
    model: 'm',
    ...createPi({ connection: () => fixture, fetch: f.fetch }),
  })
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '写一段' })
  await tree.idle()
  const [, part] = await tree.history({ current: branch })
  assert.equal(part.truncated, true)
  await tree.control({ branch, kind: 'continue', guard: await tree.guard(branch, 'continue') })
  await tree.idle()
  const request = f.packets[1].messages.at(-1)
  assert.ok(request)
  assert.equal(request.role, 'user')
  assert.match(request.content, /^\[Trees resume\].*language/)
  assert.match(request.content, /output limit and was cut off/)
  assert.doesNotMatch(request.content, /did not run/)
  assert.match(request.content, /append: true/)
  assert.deepEqual(JSON.parse(request.content.slice(request.content.indexOf('{'))), {
    previousResponse: { branch, record: part.id, interrupted: true },
  })
  await tree.send({ to: branch, text: '谢谢' })
  await tree.idle()
  assert.ok(f.packets[2].messages.some((m) => m.content === request.content))
  await tree.close()
})

test('非推理模型在工具参数被截断后继续时收到输出上限和分段写入提示', async () => {
  let ran = 0
  const f = capture((_, index) =>
    index === 0 ? frames('开始写', [{ name: 'write', args: {} }], 'length') : frames('继续完成'),
  )
  const tree = await createTreesCore({
    model: 'm',
    ...createPi({
      connection: () => fixture,
      fetch: f.fetch,
      tools: () => [
        {
          name: 'write',
          label: '写',
          description: '写',
          parameters: { type: 'object', properties: {} },
          async execute() {
            ran++
            return { content: [], details: {} }
          },
        },
      ],
    }),
  })
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '写大文件' })
  await tree.idle()
  const [, part] = await tree.history({ current: branch })
  assert.equal(part.truncated, true)
  assert.equal(part.calls?.[0].state, 'skipped')
  await tree.control({ branch, kind: 'continue', guard: await tree.guard(branch, 'continue') })
  await tree.idle()
  assert.equal(ran, 0)
  const messages = f.packets[1].messages
  assert.deepEqual(
    messages.map((m) => m.role),
    ['system', 'user', 'assistant', 'tool', 'user'],
  )
  const result = messages[3]
  assert.match(result.content, /"state":"skipped"/)
  assert.match(result.content, /"responseTruncated":true/)
  const request = messages[4]
  assert.match(request.content, /^\[Trees resume\].*output limit.*tool calls did not run/)
  assert.match(request.content, /append: true/)
  assert.deepEqual(JSON.parse(request.content.slice(request.content.indexOf('{'))), {
    previousResponse: { branch, record: part.id, interrupted: true },
  })
  await tree.close()
})
test('调用后才流出的文字不进入本次响应摘要，结束后原记录仍完整', async () => {
  const f = capture((packet, index) =>
    index === 0
      ? frames(
          '之前🧭',
          [{ name: 'compress_context', args: { selection: { response: 'this' } } }],
          'tool_calls',
          '之后的补充',
        )
      : frames(packet.tools?.length ? '继续' : '已压缩'),
  )
  const tree = await createTreesCore({
    model: 'm',
    ...createPi({ connection: () => fixture, fetch: f.fetch }),
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '只整理本轮文字' })
  await tree.idle()
  const before = f.packets.find((p) => !p.tools)
  assert.ok(before)
  const material = JSON.parse(before.messages.at(-1)?.content ?? '{}')
  assert.equal(material.records.length, 1)
  assert.equal(material.records[0].text, '之前🧭')
  assert.equal(material.records[0].calls, undefined)
  const note = (await tree.history({ current: a }))[1]
  assert.ok(note.reference)
  const [old] = await tree.history({ source: note.reference.source })
  assert.equal(old.text, '之前🧭之后的补充')
  assert.equal(old.calls?.[0].state, 'done')
  await tree.close()
})

test('模型流超出体积或等待限制，保留已经产生的正文，不自动尝试，用户继续后释放的名额可再次使用', async () => {
  for (const reason of ['provider_timeout', 'provider_too_large'] as const) {
    let cancelled = false
    const f = capture((_, i) => {
      if (i > 0) return frames('继续完成')
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(
            Buffer.from(
              'data: ' +
                JSON.stringify({
                  id: 'short',
                  object: 'chat.completion.chunk',
                  model: 'fixture',
                  created: 1,
                  choices: [{ index: 0, delta: { role: 'assistant', content: '保留这段' } }],
                }) +
                '\n\n',
            ),
          )
          if (reason === 'provider_too_large') c.enqueue(Buffer.alloc(4097))
          else
            setTimeout(() => {
              if (!cancelled) c.close()
            }, 360)
        },
        cancel() {
          cancelled = true
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    })
    const tree = await createTreesCore({
      model: 'm',
      ...createPi({
        parallelism: 1,
        connection: () => fixture,
        fetch: f.fetch,
        responseLimits: { maxBytes: 4096, idleMs: 50 },
      }),
    })
    const branch = tree.initialBranchId
    await tree.send({ to: branch, text: '核对' })
    await tree.idle()
    assert.equal((await tree.snapshot()).branches[0].stopped, reason)
    assert.ok(cancelled)
    const lines = await tree.history({ current: branch })
    assert.equal(lines[1].text, '保留这段')
    assert.ok(lines[1].interrupted)
    assert.equal(f.packets.length, 1)
    await tree.control({ branch, kind: 'continue', guard: await tree.guard(branch, 'continue') })
    await tree.idle()
    assert.equal((await tree.history({ current: branch })).at(-1)?.text, '继续完成')
    assert.equal(f.packets.length, 2)
    await tree.close()
  }
})

test('服务迟迟不返回响应头时关闭网络等待，不把服务异常正文给用户，也不创建空响应', async () => {
  let count = 0
  const adapter = createPi({
    connection: () => fixture,
    responseLimits: { idleMs: 30 },
    retry: () => ({ count: 0, interval: 1 }),
    fetch: async (_, init) =>
      new Promise<Response>((_ok, reject) => {
        count++
        init?.signal?.addEventListener('abort', () => reject(Error('private transport detail')), {
          once: true,
        })
      }),
  })
  await assert.rejects(adapter.probe('m', undefined, new AbortController().signal), /provider_timeout/)
  const tree = await createTreesCore({ model: 'm', ...adapter })
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '询问' })
  await tree.idle()
  const state = await tree.snapshot()
  assert.equal(state.branches[0].stopped, 'provider_timeout')
  assert.equal((await tree.history({ current: branch })).length, 1)
  assert.doesNotMatch(JSON.stringify(state), /private transport detail/)
  assert.equal(count, 2)
  await tree.close()
})
