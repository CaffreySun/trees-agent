import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore, type Thinking } from '../../src/core/index.ts'
import { type Connection, createPi } from '../../src/pi/index.ts'
import { frames } from '../support/completions.ts'

const deepseek: Connection = {
  apiKey: 'sk-unit-key',
  provider: 'DeepSeek',
  preset: 'deepseek',
  model: 'deepseek-flash',
  baseUrl: 'https://api.deepseek.com',
  contextWindow: 1000000,
  maxTokens: 8192,
}
async function run(
  connection: Connection,
  thinking: Thinking | undefined,
  fetch: typeof globalThis.fetch,
) {
  const tree = await createTreesCore({
    model: 'current',
    thinking,
    ...createPi({ connection: () => connection, fetch }),
  })
  const to = tree.initialBranchId
  try {
    await tree.send({ to, text: '确认' })
    await tree.idle()
    return { branch: (await tree.snapshot()).branches[0], lines: await tree.history({ current: to }) }
  } finally {
    await tree.close()
  }
}
test('DeepSeek 思考开关与力度按请求发送，不支持的等级在发送前拒绝', async () => {
  const sent: { thinking: { type: string }; reasoning_effort?: string }[] = []
  const capture: typeof fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.deepseek.com/chat/completions')
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer sk-unit-key')
    sent.push(JSON.parse(String(init?.body)))
    return frames('完成')
  }
  for (const level of ['off', 'low', 'max'] as const) {
    const { lines } = await run(deepseek, level, capture)
    assert.equal(lines.at(-1)?.text, '完成')
  }
  assert.deepEqual(
    sent.map((x) => [x.thinking?.type, x.reasoning_effort]),
    [
      ['disabled', undefined],
      ['enabled', 'low'],
      ['enabled', 'max'],
    ],
  )
  assert.equal((await run(deepseek, 'medium', capture)).branch.stopped, 'unsupported_thinking')
  assert.equal(sent.length, 3)
})

function sse(events: { type?: string; [key: string]: unknown }[]) {
  return new Response(
    events
      .map((e) => (e.type ? 'event: ' + e.type + '\n' : '') + 'data: ' + JSON.stringify(e) + '\n\n')
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  )
}
function responseAPI() {
  const item = {
    type: 'message',
    id: 'msg_123',
    role: 'assistant',
    content: [{ type: 'output_text', text: '完成' }],
  }
  return sse([
    { type: 'response.created', response: { id: 'resp_123', status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    {
      type: 'response.content_part.added',
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '' },
    },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: '完成' },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_123', status: 'completed', output: [item] } },
  ])
}
function anthropic() {
  return sse([
    {
      type: 'message_start',
      message: {
        id: 'msg_a',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [],
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '完成' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ])
}
function gemini() {
  return sse([
    {
      candidates: [
        { index: 0, content: { role: 'model', parts: [{ text: '完成' }] }, finishReason: 'STOP' },
      ],
    },
  ])
}
test('原生三种协议用匹配的端点、密钥头和思考等级。流结束后正文归入同一会话历史', async () => {
  for (const [preset, model, baseUrl, path, header, reply] of [
    ['openai', 'gpt-5.4', 'https://api.openai.com/v1', '/responses', 'authorization', responseAPI],
    [
      'anthropic',
      'claude-sonnet-4-6',
      'https://api.anthropic.com',
      '/v1/messages?beta=true',
      'x-api-key',
      anthropic,
    ],
    [
      'google',
      'gemini-3.5-flash',
      'https://generativelanguage.googleapis.com/v1beta',
      '/models/gemini-3.5-flash:streamGenerateContent?alt=sse',
      'x-goog-api-key',
      gemini,
    ],
  ] as const) {
    const sent: { url: string; init: RequestInit }[] = []
    const { branch, lines } = await run(
      { ...deepseek, preset, provider: preset, model, baseUrl, contextWindow: 128000 },
      'high',
      async (u, init) => {
        sent.push({ url: String(u), init: init ?? {} })
        return reply()
      },
    )
    assert.equal(sent.length, 1, preset + ' ' + branch.stopped)
    const { url, init } = sent[0]
    assert.equal(url, baseUrl + path)
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'POST')
    assert.ok(new Headers(init.headers).get(header)?.endsWith('sk-unit-key'))
    const body = JSON.parse(String(init.body))
    assert.ok(body.tools.length > 0)
    if (preset === 'openai') {
      assert.equal(body.store, false)
      assert.equal(body.reasoning.effort, 'high')
      assert.equal(body.max_output_tokens, 8192)
    } else if (preset === 'anthropic') {
      assert.equal(body.thinking.type, 'adaptive')
      assert.equal(body.output_config.effort, 'high')
      assert.equal(body.max_tokens, 8192)
    } else {
      assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'HIGH')
      assert.equal(body.generationConfig.maxOutputTokens, 8192)
    }
    assert.equal(branch.stopped, undefined, preset)
    assert.equal(lines.at(-1)?.text, '完成')
  }
})

test('预设模型可覆盖自定义思考协议、代理地址和更大的容量', async () => {
  const { providerCatalog, resolveModel } = await import('../../src/pi/providers.ts')
  const known = providerCatalog()
    .find((p) => p.id === 'openai')
    ?.models.find((m) => m.model === 'gpt-5.4')
  assert.ok(known)
  const proxy = 'http://proxy.invalid:8080/v1'
  const connection: Connection = {
    ...deepseek,
    preset: 'openai',
    provider: 'openai',
    model: 'gpt-5.4',
    baseUrl: proxy,
    reasoning: 'effort-5',
    contextWindow: 600000,
    maxTokens: 200000,
  }
  const resolved = resolveModel(connection)
  assert.deepEqual(resolved.levels, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(resolved.protocol, 'effort-5')
  assert.equal(resolved.model.baseUrl, proxy)
  assert.equal(resolved.model.contextWindow, 600000)
  assert.equal(resolved.model.maxTokens, 200000)
  let url = ''
  let body: { reasoning?: { effort?: string }; max_output_tokens?: number } = {}
  const { branch, lines } = await run(connection, 'max', async (u, init) => {
    url = String(u)
    body = JSON.parse(String(init?.body))
    return responseAPI()
  })
  assert.equal(branch.stopped, undefined)
  assert.equal(lines.at(-1)?.text, '完成')
  assert.equal(url, proxy + '/responses')
  assert.equal(body.reasoning?.effort, 'max')
  assert.equal(body.max_output_tokens, 200000)
  const off = resolveModel({ ...connection, reasoning: 'default' })
  assert.deepEqual(off.levels, [])
  assert.equal(off.protocol, undefined)
  assert.equal(off.reasoning, undefined)
  let defaultBody: Record<string, unknown> = {}
  const plain = await run({ ...connection, reasoning: 'default' }, undefined, async (_u, init) => {
    defaultBody = JSON.parse(String(init?.body))
    return responseAPI()
  })
  assert.equal(plain.branch.stopped, undefined)
  assert.equal('reasoning' in defaultBody, false)
})

test('预设目录逐模型逐等级经 pi-ai 生成不同参数，非推理模型没有虚假的开关', async () => {
  const { providerCatalog } = await import('../../src/pi/providers.ts')
  const providers = providerCatalog()
  assert.deepEqual(
    providers.find((p) => p.id === 'moonshotai-cn')?.models.find((m) => m.model === 'kimi-k2.6')?.levels,
    ['off', 'on'],
  )
  assert.deepEqual(
    providers.find((p) => p.id === 'openai')?.models.find((m) => m.model === 'gpt-4.1')?.levels,
    [],
  )
  assert.deepEqual(
    providers.find((p) => p.id === 'deepseek')?.models.find((m) => m.model === 'deepseek-v4-pro')
      ?.levels,
    ['off', 'high', 'max'],
  )
  assert.ok(providers.length >= 9)
  for (const p of providers) {
    assert.ok(p.baseUrl.startsWith('https://') && p.models.length)
    for (const m of p.models) {
      const wire = new Set<string>()
      assert.ok(m.levels.length === 0 || (m.recommended && m.levels.includes(m.recommended)))
      for (const level of m.levels.length ? m.levels : [undefined]) {
        const label = [p.id, m.model, level].join('/')
        let packet = ''
        const result = await run(
          {
            ...deepseek,
            preset: p.id,
            provider: p.name,
            baseUrl: p.baseUrl,
            model: m.model,
            contextWindow: m.contextWindow,
            maxTokens: m.maxTokens,
          },
          level,
          async (url, init) => {
            const body = JSON.parse(String(init?.body))
            const g = body.generationConfig
            packet = JSON.stringify([
              body.reasoning?.effort,
              body.thinking,
              body.output_config?.effort,
              body.reasoning_effort,
              body.enable_thinking,
              body.thinking_budget,
              g?.thinkingConfig,
            ])
            if (String(url).endsWith('/responses')) return responseAPI()
            if (String(url).includes('/messages?')) return anthropic()
            if (String(url).includes(':streamGenerateContent')) return gemini()
            return frames('完成')
          },
        )
        assert.equal(result.branch.stopped, undefined, label + ' ' + result.branch.stopped)
        assert.equal(result.lines.at(-1)?.text, '完成', label)
        assert.ok(packet && !wire.has(packet), label + ' ' + packet)
        wire.add(packet)
      }
    }
  }
})

test('网关按完整的末级模型名自动匹配，保留原路由、手动覆盖和明确的服务默认', async () => {
  const base = {
    ...deepseek,
    preset: undefined,
    provider: 'DemoGW',
    baseUrl: 'http://127.0.0.1:1234/v1',
  }
  const sent: unknown[] = []
  const capture: typeof fetch = async (_, init) => {
    const m = JSON.parse(String(init?.body))
    sent.push([m.model, m.thinking?.type, m.reasoning_effort])
    return frames('ok')
  }
  const flash = 'demo-lab/deepseek-v4.1-flash'
  for (const model of [flash, 'x/deepseek-v4-pro', 'codex/gpt-6.3-astra', 'codex/gpt-6-luna'])
    await run({ ...base, model }, 'max', capture)
  await run({ ...base, model: flash, reasoning: 'default' }, undefined, capture)
  await run({ ...base, model: flash, reasoning: 'effort' }, 'medium', capture)
  await run({ ...base, model: flash + '-test' }, undefined, capture)
  assert.deepEqual(sent, [
    [flash, 'enabled', 'max'],
    ['x/deepseek-v4-pro', 'enabled', 'max'],
    ['codex/gpt-6.3-astra', undefined, 'max'],
    ['codex/gpt-6-luna', undefined, 'max'],
    [flash, undefined, undefined],
    [flash, undefined, 'medium'],
    [flash + '-test', undefined, undefined],
  ])
})

test('兼容服务不根据供应商名称猜测未知模型的思考方式', async () => {
  const base = {
    ...deepseek,
    preset: undefined,
    provider: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'org/example',
  }
  const sent: { reasoning_effort?: string; thinking?: { type: string }; enable_thinking?: boolean }[] =
    []
  const capture: typeof fetch = async (_u, i) => {
    sent.push(JSON.parse(String(i?.body)))
    return frames('ok')
  }
  await run(base, undefined, capture)
  await run({ ...base, reasoning: 'effort' }, 'low', capture)
  await run({ ...base, reasoning: 'deepseek' }, 'max', capture)
  await run({ ...base, reasoning: 'qwen' }, 'on', capture)
  await run({ ...base, reasoning: 'toggle' }, 'off', capture)
  assert.deepEqual(
    sent.map((x) => [x.reasoning_effort, x.thinking?.type, x.enable_thinking]),
    [
      [undefined, undefined, undefined],
      ['low', undefined, undefined],
      ['max', 'enabled', undefined],
      [undefined, undefined, true],
      [undefined, 'disabled', undefined],
    ],
  )
  assert.equal((await run(base, 'low', capture)).branch.stopped, 'unsupported_thinking')
  assert.equal(sent.length, 5)
})

test('自定义兼容服务保留地址里的查询参数，局域网 HTTP 也可直接请求', async () => {
  const gateway = {
    ...deepseek,
    preset: undefined,
    provider: 'openai',
    model: 'org/example',
    baseUrl: 'http://192.168.1.20:11434/v1?tenant=demo',
  }
  const urls: string[] = []
  const result = await run(gateway, undefined, async (url, init) => {
    urls.push(String(url))
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer sk-unit-key')
    return frames('完成')
  })
  assert.equal(result.lines.at(-1)?.text, '完成')
  assert.deepEqual(urls, ['http://192.168.1.20:11434/v1/chat/completions?tenant=demo'])
})

test('自定义兼容地址里的账号密码改为 Basic 授权头，查询参数保留在请求地址中', async () => {
  const connection = {
    ...deepseek,
    preset: undefined,
    provider: '内网网关',
    baseUrl: 'http://user:p%40ss@192.168.1.20:11434/v1?tenant=demo',
    model: 'org/example',
  }
  const sent: { url: string; auth: string | null }[] = []
  const result = await run(connection, undefined, async (url, init) => {
    sent.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') })
    return frames('完成')
  })
  assert.equal(result.branch.stopped, undefined)
  assert.equal(result.lines.at(-1)?.text, '完成')
  assert.deepEqual(sent, [
    {
      url: 'http://192.168.1.20:11434/v1/chat/completions?tenant=demo',
      auth: 'Basic ' + Buffer.from('user:p@ss').toString('base64'),
    },
  ])
})

test('同一网关的五档模型原样发送每档力度，三档模型拒绝越界且不发请求', async () => {
  const gateway = {
    ...deepseek,
    preset: undefined,
    provider: 'DemoGW',
    baseUrl: 'http://127.0.0.1:1234/v1',
  }
  const five: Connection = { ...gateway, model: 'demogw', reasoning: 'effort-5' }
  const three: Connection = { ...gateway, model: 'other', reasoning: 'effort' }
  const sent: unknown[] = []
  const capture: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body))
    assert.equal(String(url), gateway.baseUrl + '/chat/completions')
    assert.ok(body.tools.length)
    for (const key of ['thinking', 'enable_thinking', 'reasoning']) assert.ok(!(key in body))
    sent.push([body.model, body.reasoning_effort])
    return frames('完成')
  }
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'] as const
  for (const level of levels) {
    const result = await run(five, level, capture)
    assert.equal(result.lines.at(-1)?.text, '完成', level)
  }
  await run(five, undefined, capture)
  await run(three, 'high', capture)
  for (const level of ['xhigh', 'max'] as const)
    assert.equal((await run(three, level, capture)).branch.stopped, 'unsupported_thinking')
  for (const level of ['off', 'minimal', 'on'] as const)
    assert.equal((await run(five, level, capture)).branch.stopped, 'unsupported_thinking')
  assert.deepEqual(sent, [
    ...levels.map((level) => ['demogw', level]),
    ['demogw', 'medium'],
    ['other', 'high'],
  ])
})

test('带工具的思考续接只给原分支原连接，不进入历史，也不会随分叉、换密钥带走', async () => {
  const privateValue = 'synthetic-private-field'
  let secret = 'sk-unit-key'
  const sent: string[] = []
  const adapter = createPi({
    connection: () => ({ ...deepseek, apiKey: secret }),
    fetch: async (_url, init) => {
      sent.push(String(init?.body))
      if (sent.length > 1) return frames('完成')
      const res = frames('', [{ name: 'check', args: {} }])
      return new Response(
        (await res.text()).replace(
          '"role":"assistant"',
          '"role":"assistant","reasoning_content":"' + privateValue + '"',
        ),
        { headers: res.headers },
      )
    },
    tools: () => [
      {
        name: 'check',
        label: '校验',
        description: '校验',
        parameters: { type: 'object', properties: {} },
        async execute() {
          return { content: [{ type: 'text', text: 'checked' }], details: {} }
        },
      },
    ],
  })
  const tree = await createTreesCore({ model: 'm', thinking: 'high', ...adapter })
  const to = tree.initialBranchId
  await tree.send({ to, text: '检查' })
  await tree.idle()
  const lines = await tree.history({ current: to })
  assert.equal(lines.at(-1)?.text, '完成')
  assert.equal(
    JSON.parse(sent[1]).messages.find((x: { role: string }) => x.role === 'assistant').reasoning_content,
    privateValue,
  )
  for (const data of [lines, await tree.snapshot(), await tree.turn(lines[1].id)])
    assert.ok(!JSON.stringify(data).includes(privateValue))
  await tree.fork({ from: { current: to, record: lines[lines.length - 1].id }, task: '复核' })
  await tree.idle()
  secret = 'sk-rotated-test'
  await tree.send({ to, text: '新任务' })
  await tree.idle()
  assert.equal(sent.length, 4)
  assert.ok(!sent.slice(2).join('').includes(privateValue))
  await tree.close()
})

test('兼容代理只收到显式配置的密钥和协议头，不继承本机供应商账号、组织或调试信息', async (t) => {
  const old = process.env.OPENAI_ORG_ID
  process.env.OPENAI_ORG_ID = 'synthetic-local-org'
  t.after(() => {
    if (old === undefined) delete process.env.OPENAI_ORG_ID
    else process.env.OPENAI_ORG_ID = old
  })
  let headers = new Headers()
  const out = await run(
    { ...deepseek, preset: undefined, baseUrl: 'https://proxy.invalid/v1' },
    undefined,
    async (_, init) => {
      headers = new Headers(init?.headers)
      return frames('ok')
    },
  )
  assert.equal(out.lines.at(-1)?.text, 'ok')
  assert.equal(headers.get('authorization'), 'Bearer sk-unit-key')
  assert.deepEqual(
    [...headers.keys()].filter((k) => !['accept', 'authorization', 'content-type'].includes(k)),
    [],
  )
})

function claudeTool(secret: string) {
  return sse([
    {
      type: 'message_start',
      message: {
        id: 'msg_t',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [],
        usage: { input_tokens: 12, output_tokens: 0 },
      },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: '', signature: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'thinking_delta', thinking: 'private-test-content' },
    },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: secret } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'content_block_start',
      index: 1,
      content_block: { type: 'tool_use', id: 'toolu_test', name: 'list_trees_branches', input: {} },
    },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 12 } },
    { type: 'message_stop' },
  ])
}
function googleTool(secret: string) {
  return sse([
    {
      candidates: [
        {
          index: 0,
          content: {
            role: 'model',
            parts: [
              { functionCall: { name: 'list_trees_branches', args: {} }, thoughtSignature: secret },
            ],
          },
          finishReason: 'STOP',
        },
      ],
    },
  ])
}
function responsesTool(secret: string) {
  const first = { type: 'reasoning', id: 'rs_123', summary: [], encrypted_content: secret }
  const second = {
    type: 'function_call',
    id: 'fc_4321',
    call_id: 'call_4321',
    name: 'list_trees_branches',
    arguments: '{}',
    status: 'completed',
  }
  return sse([
    { type: 'response.created', response: { id: 'resp_123', status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...first, encrypted_content: null } },
    { type: 'response.output_item.done', output_index: 0, item: first },
    {
      type: 'response.output_item.added',
      output_index: 1,
      item: { ...second, arguments: '', status: 'in_progress' },
    },
    { type: 'response.function_call_arguments.delta', output_index: 1, delta: '{}' },
    { type: 'response.output_item.done', output_index: 1, item: second },
    {
      type: 'response.completed',
      response: { id: 'resp_123', status: 'completed', output: [first, second] },
    },
  ])
}
test('原生工具续接携带对应签名或加密块，工具之后的分叉、切换模型与历史读出没有私有块', async () => {
  for (const [preset, model, baseUrl, start, end, field] of [
    [
      'openai',
      'gpt-5.4',
      'https://api.openai.com/v1',
      responsesTool,
      responseAPI,
      'function_call_output',
    ],
    [
      'anthropic',
      'claude-sonnet-4-6',
      'https://api.anthropic.com',
      claudeTool,
      anthropic,
      'tool_result',
    ],
    [
      'google',
      'gemini-3.5-flash',
      'https://generativelanguage.googleapis.com/v1beta',
      googleTool,
      gemini,
      'functionResponse',
    ],
  ] as const) {
    const secret = Buffer.from('synthetic-signature-' + preset).toString('base64')
    const sent: string[] = []
    const adapter = createPi({
      instructions: () => 'local-project-guidance',
      connection: (id) =>
        id === 'native' ? { ...deepseek, preset, model, baseUrl, contextWindow: 128000 } : deepseek,
      fetch: async (url, init) => {
        sent.push(String(init?.body))
        if (String(url).startsWith(deepseek.baseUrl)) return frames('完成')
        return sent.length === 1 ? start(secret) : end()
      },
    })
    const tree = await createTreesCore({ model: 'native', thinking: 'high', ...adapter })
    const to = tree.initialBranchId
    try {
      await tree.send({ to, text: '检查' })
      await tree.idle()
      const lines = await tree.history({ current: to })
      assert.equal(
        lines.at(-1)?.text,
        '完成',
        preset + ' ' + (await tree.snapshot()).branches[0].stopped,
      )
      assert.equal(lines[1].calls?.[0].state, 'done', preset)
      assert.equal(sent.length, 2, preset)
      for (const packet of sent) {
        const body = JSON.parse(packet)
        if (preset === 'openai') assert.equal(body.input[0].role, 'developer')
        const prompt = body.input?.[0]?.content ?? body.system ?? body.systemInstruction
        assert.match(JSON.stringify(prompt), /local-project-guidance/, preset)
        assert.match(JSON.stringify(body.tools), /list_trees_branches/, preset)
      }
      assert.ok(sent[1].includes(secret), preset + ' continuation')
      assert.ok(sent[1].includes(field), preset + ' results')
      for (const output of [lines, await tree.snapshot(), await tree.turn(lines[1].id)]) {
        assert.ok(!JSON.stringify(output).includes(secret))
        assert.doesNotMatch(JSON.stringify(output), /private-test-content/)
      }
      await tree.fork({ from: { current: to, record: lines[1].id }, task: '复核' })
      await tree.control({
        kind: 'model',
        model: 'other',
        branch: to,
        guard: await tree.guard(to, 'model'),
      })
      await tree.send({ to, text: '换模型再看' })
      await tree.idle()
      assert.equal(sent.length, 4, preset)
      assert.ok(!sent.slice(2).join('').includes(secret))
      assert.doesNotMatch(sent.slice(2).join(''), /private-test-content/)
      const native = sent.slice(2).find((body) => !body.includes('deepseek-flash'))
      assert.ok(native)
      assert.ok(
        native.includes(JSON.stringify('"kind":"historical_tools"').slice(1, -1)),
        preset + ' archival representation',
      )
      assert.ok(native.includes(lines[1].id) && native.includes(lines[1].calls?.[0].name ?? 'missing'))
      assert.ok(!native.includes(field), preset + ' no orphaned tool results')
    } finally {
      await tree.close()
    }
  }
})
