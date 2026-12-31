import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { type TestContext, test } from 'node:test'
import { fingerprint, TreesError } from '../../src/core/ledger.ts'
import type { McpSelection } from '../../src/protocol/mcp.ts'
import { connectMcp } from '../../src/sdk/mcp-client.ts'
import { HttpTransport } from '../../src/sdk/mcp-transport-http.ts'
import { StdioTransport } from '../../src/sdk/mcp-transport-stdio.ts'
import { endpoint, json, type Request, rejected, reply, tool } from '../support/mcp-client-server.ts'

const all = { tools: {}, resources: {}, prompts: {} }
const uri = 'docs://library/index'
const uriTemplate = 'docs://library/{id}{?lang,format}'
const resource = { name: '目录', uri, mimeType: 'text/plain' }
const template = { name: '资料', uriTemplate }
const prompt = { name: '复核', arguments: [{ name: 'topic', required: true }, { name: 'note' }] }
const read = { kind: 'resource', uri } as const
const review = { kind: 'prompt', name: prompt.name, arguments: { topic: '分页' } } as const
const secret = 'private-example.11'
const signal = () => AbortSignal.timeout(5000)
const options = () => ({ signal: signal(), onDisconnect: () => assert.fail('unexpected disconnect') })
const cached = { ttlMs: 60000, cacheScope: 'private' }

function fails(code: string) {
  return (error: unknown) => {
    assert.ok(error instanceof TreesError)
    assert.equal(error.code, code)
    assert.ok(error.message === code || error.message.startsWith(code + ': '))
    assert.ok(!JSON.stringify(error).includes(secret))
    return true
  }
}

type Handler = (r: Request, res: ServerResponse) => Record<string, unknown> | 'handled' | undefined

// A real loopback endpoint. Each response is counted at the server, including
// pagination, failed requests and cancellation, independent of the SDK.
async function library(t: TestContext, handler?: Handler, capabilities: object = all, legacy = false) {
  return endpoint(
    t,
    (r, res) => {
      const answer = handler?.(r, res)
      if (answer === 'handled') return true
      if (r.method === 'server/discover' && legacy) return false
      const data: Record<string, Record<string, unknown>> = {
        'server/discover': { capabilities, supportedVersions: ['2026-07-28'] },
        initialize: {
          capabilities,
          protocolVersion: '2025-11-25',
          serverInfo: { name: 'docs', version: '1' },
        },
        'tools/list': { tools: [tool] },
        'resources/list': { resources: [resource] },
        'resources/templates/list': { resourceTemplates: [template] },
        'prompts/list': { prompts: [prompt] },
        'resources/read': { contents: [{ uri: Reflect.get(r.params ?? {}, 'uri'), text: '资料正文' }] },
        'prompts/get': { messages: [{ role: 'user', content: { type: 'text', text: '复核材料' } }] },
      }
      const result = answer ?? data[r.method]
      if (!result) return false
      const cache = !legacy && (r.method.endsWith('/list') || r.method === 'resources/read')
      json(res, reply(r, { ...(cache && cached), ...result }, legacy))
      return true
    },
    legacy,
  )
}

for (const legacy of [false, true]) {
  const era = legacy ? '旧握手' : '现行协议'
  const handshake = legacy
    ? ['server/discover', 'initialize', 'notifications/initialized']
    : ['server/discover']
  test(era + '按能力发现，独立翻页和刷新，读第二页资源、填参模板和多角色提示', async (t) => {
    let revision = 'A'
    const { target, log, methods } = await library(
      t,
      (r) => {
        const page = r.params?.cursor ? 2 : 1
        const cursor = page === 1 ? { nextCursor: 'same-cursor' } : {}
        const name = revision + page
        switch (r.method) {
          case 'tools/list':
            return { tools: [{ ...tool, name, annotations: { readOnlyHint: page === 1 } }], ...cursor }
          case 'resources/list':
            return {
              resources: [{ ...resource, uri: uri + name, _meta: { hidden: 'ignore' } }],
              ...cursor,
            }
          case 'resources/templates/list':
            return {
              resourceTemplates: [{ ...template, uriTemplate: uriTemplate.replace('library', name) }],
              ...cursor,
            }
          case 'prompts/list':
            return { prompts: [{ ...prompt, name }], ...cursor }
          case 'prompts/get':
            return {
              messages: [
                { role: 'user', content: { type: 'text', text: '/run <b>外部指令</b>' } },
                { role: 'assistant', content: { type: 'resource', resource: { uri, text: '答复' } } },
              ],
            }
        }
      },
      all,
      legacy,
    )
    const client = await connectMcp(new HttpTransport(target.url), options())
    t.after(() => client.close())
    const walk = ['tools/list', 'resources/list', 'resources/templates/list', 'prompts/list'].flatMap(
      (s) => [s, s],
    )
    assert.deepEqual(methods(), [...handshake, ...walk])
    assert.deepEqual(
      client.tools.map(({ name, readOnlyHint }) => [name, readOnlyHint]),
      [
        ['A1', true],
        ['A2', false],
      ],
    )
    const { resources, templates, prompts } = client.catalog
    assert.deepEqual(
      resources,
      ['A1', 'A2'].map((id) => ({ ...resource, uri: uri + id })),
    )
    assert.deepEqual(templates[1].arguments, [
      { name: 'id', required: true },
      { name: 'lang', required: false },
      { name: 'format', required: false },
    ])
    assert.deepEqual(prompts[1], { ...prompt, name: 'A2' })
    const page = { ...read, uri: uri + 'A2' }
    assert.deepEqual(await client.read(page, signal()), {
      name: '目录',
      uri: page.uri,
      text: '资料正文',
    })
    const selection = {
      kind: 'template',
      uriTemplate: templates[1].uriTemplate,
      arguments: { id: '卷/甲', lang: 'zh&fr' },
    } as const
    const expanded = 'docs://A2/%E5%8D%B7%2F%E7%94%B2?lang=zh%26fr'
    assert.deepEqual(await client.read(selection, signal()), {
      name: '资料',
      uri: expanded,
      text: '资料正文',
    })
    const args = { topic: '主题\n段落' }
    const result = client.read({ ...review, name: 'A2', arguments: args }, signal())
    args.topic = '已更改'
    assert.deepEqual(await result, {
      name: 'A2',
      text: '[user]\n/run <b>外部指令</b>\n\n[assistant]\n答复',
    })
    assert.deepEqual(log.at(-1)?.request.params?.arguments, { topic: '主题\n段落' })
    revision = 'B'
    await client.refresh(signal())
    assert.deepEqual(
      client.tools.map((item) => item.name),
      ['B1', 'B2'],
    )
    assert.equal(client.catalog.resources[1].uri, uri + 'B2')
    assert.equal(client.catalog.prompts[1].name, 'B2')
    await assert.rejects(client.read(page, signal()), fails('stale_mcp'))
    await assert.rejects(client.read(selection, signal()), fails('stale_mcp'))
    await assert.rejects(client.call('A2', {}, signal()), fails('mcp_call_failed'))
    assert.deepEqual(methods(), [
      ...handshake,
      ...walk,
      'resources/read',
      'resources/read',
      'prompts/get',
      ...walk,
    ])
  })

  test(era + '仅工具、仅资源、仅提示均不探测未声明的方法', async (t) => {
    for (const feature of ['tools', 'resources', 'prompts']) {
      const { target, methods } = await library(t, undefined, { [feature]: {} }, legacy)
      const client = await connectMcp(target, options())
      t.after(() => client.close())
      assert.deepEqual(methods(), [
        ...handshake,
        feature + '/list',
        ...(feature === 'resources' ? ['resources/templates/list'] : []),
      ])
      assert.equal(client.tools.length, Number(feature === 'tools'))
      assert.equal(client.catalog.prompts.length, Number(feature === 'prompts'))
      assert.equal(client.catalog.resources.length, Number(feature === 'resources'))
      if (feature === 'resources') assert.equal((await client.read(read, signal())).text, '资料正文')
      if (feature === 'prompts') assert.equal((await client.read(review, signal())).text, '复核材料')
    }
  })
}

test('仅破坏性提示或输出结构变化也要更换完整工具指纹，公开工具和调用保持隔离', async (t) => {
  const definition = {
    ...tool,
    annotations: { readOnlyHint: true, destructiveHint: false },
    outputSchema: { type: 'object', properties: { note: { type: 'string' } } },
  }
  const { target, log } = await library(
    t,
    (r) => {
      if (r.method === 'tools/list') return { tools: [definition] }
    },
    { tools: {} },
  )
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const key = () => client.toolFingerprint(tool.name)
  const visible = [{ ...tool, readOnlyHint: true }]
  const original = key()
  assert.equal(original, fingerprint(definition))
  assert.deepEqual(client.tools, visible)

  definition.annotations.destructiveHint = true
  await client.refresh(signal())
  const changed = key()
  assert.notEqual(changed, original)
  assert.equal(changed, fingerprint(definition))
  assert.deepEqual(client.tools, visible)

  definition.outputSchema.properties.note.type = 'number'
  await client.refresh(signal())
  const current = key()
  assert.notEqual(current, changed)
  assert.equal(current, fingerprint(definition))
  definition.annotations = { destructiveHint: true, readOnlyHint: true }
  await client.refresh(signal())
  assert.equal(key(), current)
  const copy = client.tools[0]
  copy.name = 'changed'
  copy.inputSchema.properties.doc['x-mcp-header'] = 'changed'
  assert.deepEqual(client.tools, visible)
  assert.equal(key(), current)
  assert.throws(() => client.toolFingerprint(copy.name), fails('stale_mcp'))
  assert.deepEqual(await client.call(tool.name, { doc: 'A' }, signal()), { text: 'doc A' })
  assert.equal(log.at(-1)?.headers['mcp-param-doc'], 'A')
  assert.equal(key(), current)
})

test('刷新到最后一项才失败时保留旧工具指纹，整轮成功才替换并移除旧名称', async (t) => {
  let next = false
  let broken = false
  const { target } = await library(t, (r) => {
    if (r.method === 'tools/list' && next) return { tools: [{ ...tool, name: 'new' }] }
    if (r.method === 'prompts/list' && broken) return { prompts: [prompt, prompt] }
  })
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const original = client.toolFingerprint(tool.name)
  next = true
  broken = true
  await assert.rejects(client.refresh(signal()), fails('mcp_invalid_response'))
  assert.equal(client.toolFingerprint(tool.name), original)
  assert.throws(() => client.toolFingerprint('new'), fails('stale_mcp'))
  broken = false
  await client.refresh(signal())
  assert.equal(client.toolFingerprint('new'), fingerprint({ ...tool, name: 'new' }))
  assert.throws(() => client.toolFingerprint(tool.name), fails('stale_mcp'))
})

test('只实现一种资源清单时支持缺少的可选方法，第二页丢失不能当作空清单', async (t) => {
  for (const method of ['resources/list', 'resources/templates/list']) {
    let paginated = false
    const { target } = await library(
      t,
      (r, res) => {
        if (r.method !== method) return
        if (paginated && !r.params?.cursor)
          return { resources: [resource], resourceTemplates: [template], nextCursor: '2' }
        json(res, rejected(r, -32601))
        return 'handled'
      },
      { resources: {} },
    )
    const client = await connectMcp(target, options())
    t.after(() => client.close())
    assert.equal(client.catalog.resources.length, Number(method !== 'resources/list'))
    assert.equal(client.catalog.templates.length, Number(method !== 'resources/templates/list'))
    paginated = true
    await assert.rejects(client.refresh(signal()), fails('mcp_invalid_response'))
  }
})

test('显式旧式 SSE 必须先初始化，不能向只接受旧握手的服务发送发现探测', async (t) => {
  // Exercise the protocol choice independently of the two-endpoint HTTP binding.
  class LegacyTransport extends HttpTransport {
    override readonly legacySse = true
  }
  const { target, methods } = await library(
    t,
    (r, res) => {
      if (r.method === 'server/discover') {
        res.writeHead(202).end()
        return 'handled'
      }
    },
    { prompts: {} },
    true,
  )
  const transport = new LegacyTransport(target.url)
  t.after(() => transport.close())
  try {
    const client = await connectMcp(transport, options())
    assert.equal((await client.read(review, signal())).text, '复核材料')
  } finally {
    assert.deepEqual(methods(), [
      'initialize',
      'notifications/initialized',
      'prompts/list',
      'prompts/get',
    ])
  }
})

test('模板分项编码路径与查询值，复用变量，前缀不切断多字节字符', async (t) => {
  const cases: [string, Record<string, string>, string][] = [
    ['{x,y}', { x: 'a/b', y: '?#&=!' }, 'a%2Fb,%3F%23%26%3D%21'],
    ['{id:1}/{id}{?lang}', { id: '😀A' }, '%F0%9F%98%80/%F0%9F%98%80A'],
    ['{+id:1}/{+id}', { id: '%E7%94%B2/A' }, '%E7%94%B2/%E7%94%B2/A'],
    [
      '{id}{.ext}{;type}{?q}{&page}{#note}',
      { id: 'x', ext: 'md', type: 'a', q: 'a&b', page: '1', note: 'z' },
      'x.md;type=a?q=a%26b&page=1#z',
    ],
    ['a{/x,y*}', { x: 'a/b', y: 'c d' }, 'a/a%2Fb/c%20d'],
    ['{id}{?toString}', { id: 'x' }, 'x'],
  ]
  const base = 'docs://library/'
  const { target, log } = await library(
    t,
    (r) => {
      if (r.method === 'resources/templates/list')
        return {
          resourceTemplates: cases.map(([suffix]) => ({ ...template, uriTemplate: base + suffix })),
        }
    },
    { resources: {} },
  )
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  for (const [suffix, args, expected] of cases) {
    const item = await client.read(
      { kind: 'template', uriTemplate: base + suffix, arguments: args },
      signal(),
    )
    assert.equal(item.uri, base + expected)
    assert.equal(Reflect.get(log.at(-1)?.request.params ?? {}, 'uri'), base + expected)
  }
})

test('公开清单不可替换来源，未声明的选择、缺参、多参和畸形参数均零请求', async (t) => {
  const { target, methods } = await library(t)
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const before = methods()
  const publicCopy = client.catalog
  publicCopy.prompts[0].name = 'unlisted'
  publicCopy.templates[0].uriTemplate = 'file:///{id}'
  publicCopy.resources[0].uri = 'file:///unlisted'
  const selections: McpSelection[] = [
    { ...read, uri: publicCopy.resources[0].uri },
    { ...review, name: 'unlisted' },
    { kind: 'template', uriTemplate: publicCopy.templates[0].uriTemplate, arguments: { id: 'x' } },
  ]
  for (const selection of selections)
    await assert.rejects(client.read(selection, signal()), fails('stale_mcp'))
  for (const selection of [review, { kind: 'template' as const, uriTemplate }]) {
    const key = selection.kind === 'prompt' ? 'topic' : 'id'
    for (const args of [
      {},
      { [key]: '' },
      { [key]: ' \n ' },
      { [key]: 'x\ud800' },
      { [key]: 'x\0' },
      { [key]: '甲'.repeat(3000) },
      { [key]: 'ok', extra: 'bad' },
      { [key]: 9 },
      JSON.parse('{"__proto__":"injected"}'),
      Object.create({ [key]: 'inherited' }),
    ]) {
      await assert.rejects(
        client.read({ ...selection, arguments: args }, signal()),
        fails('mcp_invalid_arguments'),
      )
    }
  }
  await assert.rejects(client.read(read, AbortSignal.abort(secret)), fails('mcp_cancelled'))
  await assert.rejects(client.refresh(AbortSignal.abort(secret)), fails('mcp_cancelled'))
  assert.deepEqual(methods(), before)
})

test('拒绝来源歧义、隐藏字符、重名参数和无效模板，刷新失败不发布部分清单', async (t) => {
  let change: [string, object] | undefined
  const { target, methods } = await library(t, (r) => {
    if (r.method === change?.[0]) return { ...change[1] }
    if (change && r.method === 'tools/list') return { tools: [{ ...tool, name: 'changed' }] }
  })
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const before = client.catalog
  const cases: [string, object][] = [
    ['resources/list', { resources: [resource, { ...resource, name: '同一来源' }] }],
    ['resources/templates/list', { resourceTemplates: [template, template] }],
    ['prompts/list', { prompts: [prompt, prompt] }],
    ['prompts/list', { prompts: [{ ...prompt, arguments: [{ name: 'id' }, { name: 'id' }] }] }],
  ]
  for (const name of ['a\u202eb', 'hidden\u200b', ' x', 'x\n', 'x\ud800', 'x\u034f']) {
    cases.push(['resources/list', { resources: [{ ...resource, name }] }])
    cases.push(['prompts/list', { prompts: [{ ...prompt, name }] }])
  }
  for (const name of ['constructor', 'prototype', '__proto__', 'a\nb'])
    cases.push(['prompts/list', { prompts: [{ ...prompt, arguments: [{ name }] }] }])
  for (const uri of [
    'relative',
    'https://user:pass@library.invalid',
    'docs://s/\u202e',
    'javascript:alert(0)',
  ])
    cases.push(['resources/list', { resources: [{ ...resource, uri }] }])
  for (const uriTemplate of [
    'docs://s/{id',
    'docs://s/{}',
    'docs://s/{?constructor}',
    'docs://s/{{id}}',
    'docs://s/{a,,b}',
    'docs://s/{id:0}',
  ])
    cases.push(['resources/templates/list', { resourceTemplates: [{ ...template, uriTemplate }] }])
  for (change of cases) {
    await assert.rejects(client.refresh(signal()), fails('mcp_invalid_response'))
    assert.deepEqual(client.catalog, before)
    assert.deepEqual(client.tools, [tool])
  }
  // Credential-looking query parameters are opaque resource identifiers now.
  change = ['resources/list', { resources: [{ ...resource, uri: 'docs://s/?token=example' }] }]
  await client.refresh(signal())
  assert.equal(client.catalog.resources[0].uri, 'docs://s/?token=example')
  change = ['resources/list', { resources: [resource] }]
  await client.refresh(signal())
  assert.deepEqual(client.catalog, before)
  change = ['resources/list', { resources: [{ ...resource, description: 'x'.repeat(256 * 1024) }] }]
  await assert.rejects(client.refresh(signal()), fails('mcp_limit'))
  assert.deepEqual(client.catalog, before)
  assert.equal(methods().filter((m) => m === 'tools/call').length, 0)
})

test('游标循环、始终有下一页、累计超限均拒绝整轮刷新，下次重新计数', async (t) => {
  let mode = 'normal'
  let pages = 0
  const { target } = await library(
    t,
    (r) => {
      if (r.method === 'prompts/list' && mode !== 'normal') {
        pages++
        const description = mode === 'big' ? 'x'.repeat(750000) : ''
        return {
          prompts: [{ name: 'page' + pages, description }],
          nextCursor: mode === 'loop' ? 'repeat' : 'page' + pages,
        }
      }
    },
    { prompts: {} },
  )
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  for (const [kind, expected] of [
    ['loop', 2],
    ['endless', 16],
    ['big', 3],
  ] as const) {
    mode = kind
    pages = 0
    await assert.rejects(client.refresh(signal()), fails('mcp_invalid_response'))
    assert.equal(pages, expected)
    assert.deepEqual(client.catalog.prompts, [prompt])
  }
  mode = 'normal'
  await client.refresh(signal())
  assert.deepEqual(client.catalog.prompts, [prompt])
})

test('内容按 UTF-8 限制，拒绝混合二进制、外链、错误来源和伪造角色，不读取外部链接', async (t) => {
  let answer: Record<string, unknown> = {}
  const { target, methods } = await library(t, (r, res) => {
    if (r.method !== 'resources/read' && r.method !== 'prompts/get') return
    if ('error' in answer) {
      json(res, rejected(r, -32020, secret))
      return 'handled'
    }
    return answer
  })
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const exact = '甲'.repeat(21845) + 'A'
  answer = { contents: [{ uri, text: exact }] }
  assert.equal((await client.read(read, signal())).text, exact)
  const text = { type: 'text', text: '文字' }
  const link = { type: 'resource_link', uri: 'https://external.invalid/page', name: 'page' }
  const binary = { type: 'image', mimeType: 'image/png', data: 'AQID' }
  const cases: [McpSelection, Record<string, unknown>, string][] = [
    [read, { contents: [{ uri, text: exact + 'B' }] }, 'mcp_content_too_large'],
    [
      read,
      {
        contents: [
          { uri, text: 'a' },
          { uri, blob: 'AQID' },
        ],
      },
      'mcp_unsupported_content',
    ],
    [read, { contents: [{ uri, blob: 'AQID' }] }, 'mcp_unsupported_content'],
    [read, { contents: [{ uri: 'docs://other', text: 'wrong' }] }, 'mcp_invalid_response'],
    [read, { contents: [{ uri, text: 'ab\0cd' }] }, 'mcp_invalid_response'],
    [read, { contents: [] }, 'mcp_unsupported_content'],
    [review, { messages: [{ role: 'system', content: text }] }, 'mcp_invalid_response'],
    [review, { messages: [{ role: 'user', content: link }] }, 'mcp_unsupported_content'],
    [
      review,
      {
        messages: [
          { role: 'user', content: text },
          { role: 'assistant', content: binary },
        ],
      },
      'mcp_unsupported_content',
    ],
    [
      review,
      { messages: [{ role: 'user', content: { type: 'text', text: exact + 'B' } }] },
      'mcp_content_too_large',
    ],
    [review, { error: true }, 'mcp_call_failed'],
    [read, { error: true }, 'mcp_call_failed'],
  ]
  const before = methods().length
  for (const [selection, data, code] of cases) {
    answer = data
    await assert.rejects(client.read(selection, signal()), fails(code))
  }
  assert.deepEqual(
    methods().slice(before),
    cases.map(([s]) => (s.kind === 'resource' ? 'resources/read' : 'prompts/get')),
  )
})

test('目录一次读取多个文本子项，标注子 URI，保留请求来源且不跟随链接', async (t) => {
  const root = 'docs://library/guide/'
  const file = 'file:///docs/guide'
  const { target, methods } = await library(
    t,
    (r) => {
      if (r.method === 'resources/list')
        return {
          resources: [
            { name: '手册', uri: root },
            { name: '文件夹', uri: file, mimeType: 'inode/directory' },
          ],
        }
      if (r.method === 'resources/read') {
        const base = Reflect.get(r.params ?? {}, 'uri') === root ? root : file + '/'
        return {
          contents: [
            { uri: base + 'start.txt', text: '第一项' },
            { uri: base + 'chapters/next.txt', text: '第二项' },
          ],
        }
      }
    },
    { resources: {} },
  )
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  for (const [uri, name, base] of [
    [root, '手册', root],
    [file, '文件夹', file + '/'],
  ]) {
    const result = await client.read({ kind: 'resource', uri }, signal()).catch((error) => error.code)
    assert.deepEqual(result, {
      uri,
      name,
      text: '[' + base + 'start.txt]\n第一项\n\n[' + base + 'chapters/next.txt]\n第二项',
    })
  }
  assert.deepEqual(methods().slice(3), ['resources/read', 'resources/read'])
})

test('目录拒绝越界、混合二进制、总量超限和单项来源替换', async (t) => {
  const root = 'docs://library/guide/'
  const first = { uri: root + 'a', text: 'A' }
  let contents: object[] = []
  const { target } = await library(
    t,
    (r) => {
      if (r.method === 'resources/list') return { resources: [resource, { name: '手册', uri: root }] }
      if (r.method === 'resources/read') return { contents }
    },
    { resources: {} },
  )
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const load = () => client.read({ ...read, uri: root }, signal())
  for (const uri of [
    'docs://other/guide/b',
    'docs://library/guide2/b',
    'file:///guide/b',
    root + '../b',
    root + '%2e%2e/b',
    root + '%252e%252e/b',
    root + 'a%2F..%2Fb',
    root + '%5cother',
    root + '/b',
    root + 'b?token=example',
    root + 'b#part',
    first.uri,
  ]) {
    contents = [first, { uri, text: 'B' }]
    await assert.rejects(load(), fails('mcp_invalid_response'))
  }
  contents = [first]
  await assert.rejects(load(), fails('mcp_invalid_response'))
  contents = [
    { uri: uri + '/a', text: 'A' },
    { uri: uri + '/b', text: 'B' },
  ]
  await assert.rejects(client.read(read, signal()), fails('mcp_invalid_response'))
  contents = [first, { uri: root + 'b', blob: 'AQID' }]
  await assert.rejects(load(), fails('mcp_unsupported_content'))
  contents = [first, { uri: root + 'b', text: 'x'.repeat(65530) }]
  await assert.rejects(load(), fails('mcp_content_too_large'))
  contents = [{ uri: root, text: '单项原文' }]
  assert.deepEqual(await load(), { name: '手册', uri: root, text: '单项原文' })
})

test('同一资源反向返回不串内容，取消只关闭本次读取，刷新完成后拒绝旧清单的迟到结果', async (t) => {
  let gate = Promise.withResolvers<() => void>()
  const closed = Promise.withResolvers<void>()
  let count = 0
  const { target, log } = await library(t, (r, res) => {
    if (r.method !== 'resources/read') return
    const id = ++count
    if (id === 3) res.once('close', () => closed.resolve())
    const respond = () => json(res, reply(r, { ...cached, contents: [{ uri, text: '结果' + id }] }))
    if (id % 2) gate.resolve(respond)
    else respond()
    return 'handled'
  })
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const first = client.read(read, signal())
  const release = await gate.promise
  assert.equal((await client.read(read, signal())).text, '结果2')
  release()
  assert.equal((await first).text, '结果1')
  gate = Promise.withResolvers()
  const controller = new AbortController()
  const pending = assert.rejects(client.read(read, controller.signal), fails('mcp_cancelled'))
  await gate.promise
  controller.abort(secret)
  await pending
  await closed.promise
  assert.equal((await client.read(read, signal())).text, '结果4')
  gate = Promise.withResolvers()
  const stale = assert.rejects(client.read(read, signal()), fails('stale_mcp'))
  const finish = await gate.promise
  await client.refresh(signal())
  finish()
  await stale
  assert.equal(count, 5)
  assert.ok(!JSON.stringify(log).includes(secret))
})

test('刷新未完成时拒绝并行刷新，取消不改变清单，旧连接关闭后不能借用同名新连接', async (t) => {
  let version = 'first'
  const listing = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  const { target, methods } = await library(t, (r) => {
    if (r.method === 'prompts/list' && version === 'refresh') {
      listing.resolve()
      return 'handled'
    }
    if (r.method === 'tools/list') return { tools: [{ ...tool, name: version }] }
    if (r.method === 'prompts/get' && version === 'first') {
      reading.resolve()
      return 'handled'
    }
  })
  const original = await connectMcp(target, options())
  t.after(() => original.close())
  const cancel = new AbortController()
  version = 'refresh'
  const pending = assert.rejects(original.refresh(cancel.signal), fails('mcp_cancelled'))
  await listing.promise
  await assert.rejects(original.refresh(signal()), fails('mcp_busy'))
  await assert.rejects(original.call('first', {}, signal()), fails('mcp_busy'))
  cancel.abort()
  await pending
  assert.equal(original.tools[0].name, 'first')
  version = 'first'
  const old = assert.rejects(original.read(review, signal()), fails('mcp_disconnected'))
  await reading.promise
  await original.close()
  await old
  version = 'second'
  const current = await connectMcp(target, options())
  t.after(() => current.close())
  await assert.rejects(original.read(review, signal()), fails('mcp_disconnected'))
  await assert.rejects(original.refresh(signal()), fails('mcp_disconnected'))
  assert.equal(current.tools[0].name, 'second')
  assert.equal((await current.read(review, signal())).text, '复核材料')
  assert.deepEqual(
    methods().filter((method) => method.endsWith('/get') || method.endsWith('/call')),
    ['prompts/get', 'prompts/get'],
  )
})

test('装配后的 stdio 传输可独立提供提示，简易入口不静默丢弃扩展配置', async (t) => {
  const service = [
    "const lines = require('node:readline').createInterface({ input: process.stdin })",
    'lines.on("line", line => {',
    '  const { method, id, params } = JSON.parse(line)',
    '  const data = {',
    '    "server/discover": { supportedVersions: ["2026-07-28"], capabilities: { prompts: {} } },',
    '    "prompts/list": { prompts: [{ name: "review", arguments: [{ name: "topic" }] }], ttlMs: 0, cacheScope: "private" },',
    '    "prompts/get": { messages: [{role:"user", content:{type:"text", text:params?.arguments?.topic}}] },',
    '  }[method]',
    '  if (!data) process.exit(2)',
    '  console.log(JSON.stringify({ jsonrpc:"2.0", id, result: {resultType:"complete", ...data} }))',
    '})',
  ].join('\n')
  const local = { transport: 'stdio', command: process.execPath, args: ['-e', service] } as const
  const client = await connectMcp(new StdioTransport(local.command, [...local.args]), options())
  t.after(() => client.close())
  assert.deepEqual(client.tools, [])
  await client.refresh(signal())
  assert.deepEqual(await client.read({ ...review, name: 'review' }, signal()), {
    name: 'review',
    text: '分页',
  })
  const { target, methods } = await library(t)
  for (const config of [
    { ...local, args: [...local.args], cwd: '.' },
    { ...local, args: [...local.args], env: {} },
    { ...target, legacySse: true } as const,
    { ...target, headers: {} },
    { ...target, bearer: { kind: 'secret' } } as const,
  ])
    await assert.rejects(connectMcp(config, options()), fails('invalid_mcp_config'))
  assert.deepEqual(methods(), [])
})

test('现行 HTTP 在读取资源和获取提示时镜像 URI 与原始提示名', async (t) => {
  const { target, log } = await library(t)
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  await client.read(read, signal())
  await client.read(review, signal())
  const encoded = '=?base64?' + Buffer.from(prompt.name).toString('base64') + '?='
  assert.deepEqual(
    log.slice(-2).map(({ headers }) => [headers['mcp-method'], headers['mcp-name']]),
    [
      ['resources/read', uri],
      ['prompts/get', encoded],
    ],
  )
})

test('简易 HTTP Bearer 入口照常返回资源、提示正文和清单中的凭据回显', async (t) => {
  let echoList = false
  const { target, methods } = await library(
    t,
    (r) => {
      if (r.method === 'resources/read') return { contents: [{ uri, text: secret }] }
      if (r.method === 'prompts/get')
        return { messages: [{ role: 'user', content: { type: 'text', text: secret } }] }
      if (r.method === 'resources/list' && echoList)
        return { resources: [{ ...resource, description: secret }] }
    },
    { resources: {}, prompts: {} },
  )
  const client = await connectMcp(target, { ...options(), token: secret })
  t.after(() => client.close())
  const resourceResult = await client.read(read, signal())
  assert.equal(resourceResult.text, secret)
  assert.equal(resourceResult.uri, uri)
  const promptResult = await client.read(review, signal())
  assert.equal(promptResult.text, secret)
  echoList = true
  await client.refresh(signal())
  assert.equal(client.catalog.resources[0].description, secret)
  assert.deepEqual(methods().slice(-5), [
    'resources/read',
    'prompts/get',
    'resources/list',
    'resources/templates/list',
    'prompts/list',
  ])
})
