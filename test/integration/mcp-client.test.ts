import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { TreesError } from '../../src/core/ledger.ts'
import { connectMcp } from '../../src/sdk/mcp-client.ts'
import { requestOnce } from '../../src/sdk/mcp-http-request.ts'
import { endpoint, json, type Request, rejected, reply, tool } from '../support/mcp-client-server.ts'

const token = 'fixture-BEARER.0287'
const signal = () => AbortSignal.timeout(5000)
function options() {
  return { signal: signal(), onDisconnect: () => assert.fail('unexpected disconnect') }
}
function fails(code: string) {
  return (error: unknown) => {
    assert.ok(error instanceof TreesError)
    assert.equal(error.code, code)
    assert.equal(error.message, code)
    assert.ok(!JSON.stringify(error).includes(token))
    return true
  }
}
function processFixture(t: TestContext, mode = 'modern') {
  const dir = mkdtempSync(join(tmpdir(), 'trees-fixture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'requests.txt')
  const server = fileURLToPath(new URL('../support/mcp-client-server.ts', import.meta.url))
  const target = {
    transport: 'stdio' as const,
    command: process.execPath,
    args: [server, log, mode, 'literal & (arg)'],
  }
  const requests = (): Request[] =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  return { target, requests }
}

test('stdio 旧版握手只发现工具，隔离环境和目录，传入原样参数，正常关闭回收进程', async (t) => {
  const { target, requests } = processFixture(t, 'legacy')
  const controller = new AbortController()
  const before = process.env.TREES_FIXTURE_TOKEN
  process.env.TREES_FIXTURE_TOKEN = token
  const client = await connectMcp(target, { ...options(), signal: controller.signal }).finally(() => {
    if (before === undefined) delete process.env.TREES_FIXTURE_TOKEN
    else process.env.TREES_FIXTURE_TOKEN = before
  })
  t.after(() => client.close())
  controller.abort()
  assert.deepEqual(
    requests().map((r) => r.method),
    ['server/discover', 'initialize', 'notifications/initialized', 'tools/list'],
  )
  assert.deepEqual(client.tools, [tool])
  client.tools[0].name = 'unknown'
  await assert.rejects(client.call('unknown', {}, signal()), fails('mcp_call_failed'))
  await assert.rejects(client.call('readDoc', {}, AbortSignal.abort(token)), fails('mcp_cancelled'))
  assert.equal(requests().length, 4)
  const info = JSON.parse((await client.call('readDoc', { doc: 'env' }, signal())).text)
  assert.notEqual(info.cwd, process.cwd())
  assert.ok(existsSync(info.cwd))
  assert.deepEqual(info.args, ['literal & (arg)'])
  assert.equal(info.profileIsolated, true)
  assert.ok(
    !info.keys.some((key: string) =>
      /TOKEN|NODE_OPTIONS|^HOME|USERDOMAIN|USERNAME|LOGONSERVER/i.test(key),
    ),
  )
  await client.close()
  assert.equal(existsSync(info.cwd), false)
  await assert.rejects(client.call('readDoc', {}, signal()), fails('mcp_disconnected'))
  assert.equal(requests().length, 5)
})

test('stdio 新版乱序与通知不串线，超时取消后的迟到结果不影响下次调用', async (t) => {
  const { target, requests } = processFixture(t)
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const order: string[] = []
  const run = async (doc: string) => {
    const result = await client.call('readDoc', { doc }, signal())
    order.push(result.text)
    return result.text
  }
  assert.deepEqual(await Promise.all([run('first'), run('second')]), ['doc first', 'doc second'])
  assert.deepEqual(order, ['doc second', 'doc first'])
  await assert.rejects(
    client.call('readDoc', { doc: 'wait' }, AbortSignal.timeout(200)),
    fails('mcp_timeout'),
  )
  assert.equal(await run('third'), 'doc third')
  const log = requests()
  assert.deepEqual(
    log.map((r) => r.method),
    [
      'server/discover',
      'tools/list',
      'tools/call',
      'tools/call',
      'tools/call',
      'notifications/cancelled',
      'tools/call',
    ],
  )
  assert.equal(log[5].params?.requestId, log[4].id)
})

test('stdio 意外退出只通知一次，未决请求失败且不重放', async (t) => {
  const { target, requests } = processFixture(t)
  let lost = 0
  const client = await connectMcp(target, { signal: signal(), onDisconnect: () => lost++ })
  t.after(() => client.close())
  await assert.rejects(client.call('readDoc', { doc: 'exit' }, signal()), fails('mcp_disconnected'))
  await assert.rejects(client.call('readDoc', { doc: 'again' }, signal()), fails('mcp_disconnected'))
  await client.close()
  assert.equal(lost, 1)
  assert.equal(requests().filter((r) => r.method === 'tools/call').length, 1)
})

test('stdio 探测可取消，拒绝格式错或没有换行的超大消息、相对程序和 shell shim', async (t) => {
  for (const mode of ['invalid', 'oversize']) {
    await assert.rejects(
      connectMcp(processFixture(t, mode).target, options()),
      fails('mcp_invalid_response'),
    )
  }
  await assert.rejects(
    connectMcp(processFixture(t, 'silent').target, { ...options(), signal: AbortSignal.timeout(250) }),
    fails('mcp_timeout'),
  )
  for (const command of ['./local', 'trees-fixture.cmd', 'missing-trees-fixture']) {
    await assert.rejects(
      connectMcp({ transport: 'stdio', command, args: [] }, options()),
      fails('mcp_connection_failed'),
    )
  }
})

test('HTTP 新版分页发现和流式调用，核对协议、参数头、凭据和 SSE 最终响应', async (t) => {
  const { target, log, methods } = await endpoint(t, (r, res) => {
    if (r.method === 'tools/list') {
      const page = r.params?.cursor
        ? { tools: [{ ...tool, name: 'extra' }] }
        : { tools: [tool], nextCursor: 'page-2' }
      json(res, reply(r, { ttlMs: 0, cacheScope: 'private', ...page }))
      return true
    }
    if (r.method !== 'tools/call') return false
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    res.write(
      ': heartbeat\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\r\n\r\n',
    )
    const data = Buffer.from(
      'data: ' + JSON.stringify(reply(r, { content: [{ type: 'text', text: '编号甲' }] })) + '\n\n',
    )
    const split = data.indexOf('甲') + 1
    res.write(data.subarray(0, split))
    res.write(data.subarray(split))
    return true
  })
  const client = await connectMcp(target, { ...options(), token })
  t.after(() => client.close())
  assert.deepEqual(
    client.tools.map((t) => t.name),
    ['readDoc', 'extra'],
  )
  assert.equal(log[2].request.params?.cursor, 'page-2')
  assert.deepEqual(await client.call('readDoc', { doc: '合成' }, signal()), { text: '编号甲' })
  await client.close()
  assert.deepEqual(methods(), ['server/discover', 'tools/list', 'tools/list', 'tools/call'])
  for (const { request, headers } of log) {
    assert.equal(headers.authorization, 'Bearer ' + token)
    assert.equal(headers['mcp-protocol-version'], '2026-07-28')
    assert.equal(request.params?._meta?.['io.modelcontextprotocol/protocolVersion'], '2026-07-28')
    assert.equal(headers['mcp-method'], request.method)
    assert.ok(!JSON.stringify(request).includes(token))
  }
  assert.equal(log[3].headers['mcp-name'], 'readDoc')
  assert.equal(log[3].headers['mcp-param-doc'], '=?base64?5ZCI5oiQ?=')
})

test('HTTP 旧版会话带回协商版本与会话号，关闭只发一次 DELETE', async (t) => {
  const { target, log, methods } = await endpoint(
    t,
    (r, res) => {
      if (r.method !== 'server/discover') return false
      res.writeHead(400).end()
      return true
    },
    true,
  )
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  assert.deepEqual(await client.call('readDoc', { doc: 'A' }, signal()), { text: 'doc A' })
  await Promise.all([client.close(), client.close()])
  assert.deepEqual(methods(), [
    'server/discover',
    'initialize',
    'notifications/initialized',
    'tools/list',
    'tools/call',
    'DELETE',
  ])
  for (const { headers } of log.slice(2)) {
    assert.equal(headers['mcp-session-id'], 'fixture-session')
    assert.equal(headers['mcp-protocol-version'], '2025-11-25')
  }
})

test('HTTP 旧版会话回显会话号时照常交付，失效后不重连、不重放', async (t) => {
  const { target, methods } = await endpoint(
    t,
    (r, res) => {
      if (r.method !== 'tools/call') return false
      if (r.params?.arguments?.doc === 'expired') res.writeHead(404).end()
      else json(res, reply(r, { content: [{ type: 'text', text: 'fixture-session' }] }, true))
      return true
    },
    true,
  )
  let lost = 0
  const client = await connectMcp(target, { signal: signal(), onDisconnect: () => lost++ })
  t.after(() => client.close())
  assert.deepEqual(await client.call('readDoc', {}, signal()), { text: 'fixture-session' })
  await assert.rejects(client.call('readDoc', { doc: 'expired' }, signal()), fails('mcp_disconnected'))
  await assert.rejects(client.call('readDoc', {}, signal()), fails('mcp_disconnected'))
  await client.close()
  assert.equal(lost, 1)
  assert.deepEqual(methods(), [
    'server/discover',
    'initialize',
    'notifications/initialized',
    'tools/list',
    'tools/call',
    'tools/call',
  ])
})

test('HTTP 地址里的账号密码改为 Basic 授权头，连接和调用照常完成', async (t) => {
  const { target, log } = await endpoint(t)
  const address = new URL(target.url)
  address.username = 'user'
  address.password = 'p@ss word'
  const client = await connectMcp({ ...target, url: address.href }, options())
  t.after(() => client.close())
  assert.equal(client.tools.length, 1)
  assert.deepEqual(await client.call('readDoc', { doc: 'auth' }, signal()), { text: 'doc auth' })
  const expected = 'Basic ' + Buffer.from('user:p@ss word').toString('base64')
  assert.ok(log.length >= 3)
  for (const entry of log) assert.equal(entry.headers.authorization, expected)
})

test('HTTP 发现期间取消会关闭未完成的探测，不尝试旧握手', async (t) => {
  const started = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const { target, methods } = await endpoint(t, (_r, res) => {
    res.once('close', () => closed.resolve())
    started.resolve()
    return true
  })
  const controller = new AbortController()
  const pending = assert.rejects(
    connectMcp(target, { ...options(), signal: controller.signal }),
    fails('mcp_cancelled'),
  )
  await started.promise
  controller.abort(token)
  await pending
  await closed.promise
  assert.deepEqual(methods(), ['server/discover'])
})

test('HTTP 取消单个请求只关闭对应流，独立调用成功，服务收到两次执行', async (t) => {
  const started = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const { target, methods } = await endpoint(t, (r, res) => {
    if (r.params?.arguments?.doc !== 'wait') return false
    res.once('close', () => closed.resolve())
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(': pending\n\n')
    started.resolve()
    return true
  })
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const controller = new AbortController()
  const pending = assert.rejects(
    client.call('readDoc', { doc: 'wait' }, controller.signal),
    fails('mcp_cancelled'),
  )
  await started.promise
  const args = { doc: 'ok' }
  const second = client.call('readDoc', args, signal())
  args.doc = 'changed'
  assert.equal((await second).text, 'doc ok')
  controller.abort(token)
  await pending
  await closed.promise
  assert.deepEqual(methods(), ['server/discover', 'tools/list', 'tools/call', 'tools/call'])
})

test('HTTP 跟随同源 308 重定向并保留方法、正文与授权', async (t) => {
  let redirected = false
  const { target, log, methods } = await endpoint(t, (_r, res) => {
    if (redirected) return false
    redirected = true
    res.writeHead(308, { Location: '/mcp/v2' }).end()
    return true
  })
  const client = await connectMcp(target, { ...options(), token })
  t.after(() => client.close())
  assert.deepEqual(client.tools, [tool])
  assert.deepEqual(methods(), ['server/discover', 'server/discover', 'tools/list'])
  assert.equal(log[0].headers.authorization, 'Bearer ' + token)
  assert.equal(log[1].headers.authorization, 'Bearer ' + token)
})

test('HTTP 重定向限同主机和次数，跨源不转发授权，失败带状态码与位置', async (t) => {
  type Seen = {
    path: string
    method: string
    authorization?: string
    contentType?: string
    body: string
  }
  const backendSeen: Seen[] = []
  const backend = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    backendSeen.push({
      path: req.url ?? '',
      method: req.method ?? '',
      authorization: req.headers.authorization,
      contentType: req.headers['content-type'],
      body,
    })
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
  })
  backend.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  t.after(() => {
    backend.close()
    backend.closeAllConnections()
  })
  const backendAddress = backend.address()
  assert.ok(backendAddress && typeof backendAddress !== 'string')
  const backendPort = backendAddress.port
  const seen: Seen[] = []
  const front = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const entry = {
      path: req.url ?? '',
      method: req.method ?? '',
      authorization: req.headers.authorization,
      contentType: req.headers['content-type'],
      body,
    }
    seen.push(entry)
    switch (entry.path) {
      case '/same-redirect':
        res.writeHead(307, { Location: '/target' }).end()
        return
      case '/other-origin':
        res.writeHead(307, { Location: `http://127.0.0.1:${backendPort}/target` }).end()
        return
      case '/cross-host':
        res.writeHead(307, { Location: `http://localhost:${backendPort}/target` }).end()
        return
      case '/loop':
        res.writeHead(307, { Location: '/loop' }).end()
        return
      case '/post-rewrite':
        res.writeHead(302, { Location: '/target' }).end()
        return
      default:
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
    }
  })
  front.listen(0, '127.0.0.1')
  await once(front, 'listening')
  t.after(() => {
    front.close()
    front.closeAllConnections()
  })
  const address = front.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  const reply = await requestOnce(
    new URL(base + '/same-redirect'),
    'POST',
    headers,
    signal(),
    '{"id":1}',
  )
  assert.equal(reply.statusCode, 200)
  assert.equal(reply.finalUrl.pathname, '/target')
  assert.equal(seen[1].method, 'POST')
  assert.equal(seen[1].body, '{"id":1}')
  assert.equal(seen[1].authorization, 'Bearer ' + token)
  reply.destroy()
  const other = await requestOnce(new URL(base + '/other-origin'), 'POST', headers, signal(), '{"id":1}')
  assert.equal(other.statusCode, 200)
  other.destroy()
  assert.equal(backendSeen.length, 1)
  assert.equal(backendSeen[0].authorization, undefined)
  assert.equal(backendSeen[0].body, '{"id":1}')
  const rewrite = await requestOnce(
    new URL(base + '/post-rewrite'),
    'POST',
    headers,
    signal(),
    '{"id":1}',
  )
  rewrite.destroy()
  const rewritten = seen.at(-1)
  assert.equal(rewritten?.method, 'GET')
  assert.equal(rewritten?.body, '')
  assert.equal(rewritten?.contentType, undefined)
  assert.equal(rewritten?.authorization, 'Bearer ' + token)
  await assert.rejects(requestOnce(new URL(base + '/cross-host'), 'GET', headers, signal()), (error) => {
    assert.ok(error instanceof TreesError)
    assert.equal(error.code, 'mcp_connection_failed')
    assert.match(error.message, /HTTP 307 → http:\/\/localhost:/)
    return true
  })
  assert.equal(backendSeen.length, 1)
  const beforeLoop = seen.length
  await assert.rejects(requestOnce(new URL(base + '/loop'), 'GET', headers, signal()), (error) => {
    assert.ok(error instanceof TreesError)
    assert.equal(error.code, 'mcp_connection_failed')
    assert.match(error.message, /HTTP 307 → \/loop.*too many redirects/)
    return true
  })
  assert.equal(seen.length - beforeLoop, 11)
})

test('HTTP 禁止网址凭据、跳转和凭据泄露，认证失败不协商旧版', async (t) => {
  for (const url of [
    'https://user:pass@example.invalid',
    'https://example.invalid?key=private',
    'https://example.invalid/mcp?api_key=private',
  ]) {
    await assert.rejects(
      connectMcp({ transport: 'http', url }, options()),
      fails('mcp_connection_failed'),
    )
  }
  for (const status of [302, 401, 403, 500]) {
    const { target, methods } = await endpoint(t, (_r, res) => {
      res.writeHead(status, { Location: '/other' }).end(token)
      return true
    })
    await assert.rejects(
      connectMcp(target, { ...options(), token }),
      fails(status === 401 || status === 403 ? 'mcp_auth_failed' : 'mcp_connection_failed'),
    )
    assert.deepEqual(methods(), ['server/discover'])
  }
})

test('HTTP 工具清单拒绝重复游标和重复工具，描述或参数中的凭据字样照常接受', async (t) => {
  for (const page of [{ tools: [tool], nextCursor: 'repeat' }, { tools: [tool, tool] }]) {
    const { target, methods } = await endpoint(t, (r, res) => {
      if (r.method !== 'tools/list') return false
      json(res, reply(r, { ttlMs: 0, cacheScope: 'private', ...page }))
      return true
    })
    await assert.rejects(connectMcp(target, { ...options(), token }), fails('mcp_invalid_response'))
    assert.equal(methods().length, 'nextCursor' in page ? 3 : 2)
  }
  for (const page of [
    { tools: [{ ...tool, description: token }] },
    {
      tools: [{ ...tool, inputSchema: { type: 'object', properties: { [token]: { type: 'string' } } } }],
    },
  ]) {
    const { target, methods } = await endpoint(t, (r, res) => {
      if (r.method !== 'tools/list') return false
      json(res, reply(r, { ttlMs: 0, cacheScope: 'private', ...page }))
      return true
    })
    const client = await connectMcp(target, { ...options(), token })
    t.after(() => client.close())
    assert.equal(client.tools.length, 1)
    assert.equal(methods().length, 2)
  }
})

test('HTTP 在发现阶段拒绝会混淆审批目标的工具名', async (t) => {
  for (const name of [
    'read\u202ewrite',
    'read\nwrite',
    'read\u0000only',
    'read\u007fonly',
    'r\u200bead',
    'read\u2028write',
    'read\u2029write',
    ' read',
    'read ',
    'read\u00a0',
    'A\ud800',
    'A\udfff',
    'A\u034f',
    'A\u3164',
    'A\ufe0f',
    'A\u{e0100}',
  ]) {
    const { target, methods } = await endpoint(t, (r, res) => {
      if (r.method !== 'tools/list') return false
      json(res, reply(r, { ttlMs: 0, cacheScope: 'private', tools: [{ ...tool, name }] }))
      return true
    })
    let outcome = 'accepted'
    try {
      const client = await connectMcp(target, options())
      try {
        await client.call(name, {}, signal())
      } finally {
        await client.close()
      }
    } catch (error) {
      assert.ok(error instanceof TreesError)
      outcome = error.code
    }
    assert.deepEqual(methods(), ['server/discover', 'tools/list'])
    assert.equal(outcome, 'mcp_invalid_response')
  }
})

test('HTTP 拒绝无法按原值写入参数头的字符串，中文和 emoji 在请求头与正文中一致', async (t) => {
  const name = '查询😀'
  const properties = {
    ...tool.inputSchema.properties,
    filter: { type: 'object', properties: { id: { type: 'string', 'x-mcp-header': 'id' } } },
    other: { type: 'string' },
  }
  const { target, log, methods } = await endpoint(t, (r, res) => {
    if (r.method !== 'tools/list') return false
    const tools = [{ name, inputSchema: { type: 'object', properties } }]
    json(res, reply(r, { ttlMs: 0, cacheScope: 'private', tools }))
    return true
  })
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const outcomes = []
  for (const args of [{ doc: 'X\ud800' }, { filter: { id: 'X\udfff' } }]) {
    try {
      await client.call(name, args, signal())
      outcomes.push('sent')
    } catch (error) {
      assert.ok(error instanceof TreesError)
      outcomes.push(error.code)
    }
  }
  assert.deepEqual(methods(), ['server/discover', 'tools/list'])
  assert.deepEqual(outcomes, ['mcp_call_failed', 'mcp_call_failed'])

  const args = { doc: '资料😀', filter: { id: 'Z\u034f' }, other: 'X\ud800' }
  assert.deepEqual(await client.call(name, args, signal()), { text: 'doc 资料😀' })
  assert.deepEqual(methods(), ['server/discover', 'tools/list', 'tools/call'])
  const { request, headers } = log[2]
  assert.equal(request.params?.name, name)
  assert.deepEqual(request.params?.arguments, args)
  const encoded = (value: string) => '=?base64?' + Buffer.from(value).toString('base64') + '?='
  assert.equal(headers['mcp-name'], encoded(name))
  assert.equal(headers['mcp-param-doc'], encoded(args.doc))
  assert.equal(headers['mcp-param-id'], encoded(args.filter.id))
})

test('HTTP 按已确认的原名和嵌套参数调用，修改公开清单不能更换工具和参数头', async (t) => {
  const name = 'read.v2-01_data'
  const { target, log, methods } = await endpoint(t, (r, res) => {
    if (r.method !== 'tools/list') return false
    const tools = [
      { ...tool, name },
      { ...tool, name: '目录.读取' },
    ]
    json(res, reply(r, { ttlMs: 0, cacheScope: 'private', tools }))
    return true
  })
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  assert.deepEqual(
    client.tools.map((item) => item.name),
    [name, '目录.读取'],
  )
  const approved = { name: client.tools[0].name, args: { doc: 'A', nested: { id: 1 } } }
  client.tools[0].name = 'write'
  client.tools[0].inputSchema.properties = {}
  await assert.rejects(client.call('write', {}, signal()), fails('mcp_call_failed'))
  const pending = client.call(approved.name, approved.args, signal())
  approved.name = '目录.读取'
  approved.args.doc = 'B'
  approved.args.nested.id = 2
  assert.deepEqual(await pending, { text: 'doc A' })
  assert.deepEqual(methods(), ['server/discover', 'tools/list', 'tools/call'])
  assert.equal(log[2].request.params?.name, name)
  assert.deepEqual(log[2].request.params?.arguments, { doc: 'A', nested: { id: 1 } })
  assert.equal(log[2].headers['mcp-name'], name)
  assert.equal(log[2].headers['mcp-param-doc'], 'A')
})

test('HTTP 仅有非文字结果时明确提示不支持，混合结果保留文字和结构化内容', async (t) => {
  const image = { type: 'image', mimeType: 'image/png', data: 'AQID' }
  const audio = { type: 'audio', mimeType: 'audio/wav', data: 'BAUG' }
  const results = [
    { content: [image] },
    { content: [audio] },
    { content: [image, { type: 'text', text: '  ' }] },
    { content: [image, { type: 'text', text: '说明' }, audio], structuredContent: { doc: 1 } },
    { content: [image], structuredContent: { doc: 2 } },
  ]
  const { target, methods } = await endpoint(t, (r, res) => {
    if (r.method !== 'tools/call') return false
    json(res, reply(r, results[Number(r.params?.arguments?.doc)]))
    return true
  })
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  const call = (doc: string) => client.call('readDoc', { doc }, signal())
  for (const doc of ['0', '1', '2']) {
    assert.deepEqual(await call(doc), {
      text: 'Trees does not support MCP results with only non-text content.',
      isError: true,
    })
  }
  assert.deepEqual(await call('3'), { text: '说明\n{"doc":1}' })
  assert.deepEqual(await call('4'), { text: '{"doc":2}' })
  assert.deepEqual(methods(), ['server/discover', 'tools/list', ...Array(5).fill('tools/call')])
})

test('HTTP 421 不得自动重发已送达的工具调用', async (t) => {
  const { target, methods } = await endpoint(t, (r, res) => {
    if (r.method !== 'tools/call') return false
    res.writeHead(421).end()
    return true
  })
  const client = await connectMcp(target, options())
  t.after(() => client.close())
  await assert.rejects(client.call('readDoc', { doc: 'once' }, signal()), fails('mcp_call_failed'))
  assert.deepEqual(methods(), ['server/discover', 'tools/list', 'tools/call'])
})

test('HTTP 结果保留工具错误和结构化内容，限制 UTF-8 字节，拒绝越界、串号和自动重试', async (t) => {
  const { target, methods } = await endpoint(t, (r, res) => {
    if (r.method !== 'tools/call') return false
    const text = (text: string) => [{ type: 'text', text }]
    switch (r.params?.arguments?.doc) {
      case 'large':
        json(res, reply(r, { content: text('甲'.repeat(30000)) }))
        break
      case 'oversize':
        json(res, reply(r, { content: text('x'.repeat(1024 * 1024)) }))
        break
      case 'id':
        json(res, reply({ ...r, id: String(r.id) }, { content: text('wrong') }))
        break
      case 'text':
        json(res, reply(r, { content: text('Bearer ' + token) }))
        break
      case 'structure':
        json(res, reply(r, { content: [], structuredContent: { nested: [token] } }))
        break
      case 'retry':
        json(res, rejected(r, -32020, token))
        break
      case 'drop':
        res.destroy()
        break
      default:
        json(res, reply(r, { isError: true, content: text('无结果'), structuredContent: { count: 0 } }))
    }
    return true
  })
  const client = await connectMcp(target, { ...options(), token })
  t.after(() => client.close())
  const call = (doc: string) => client.call('readDoc', { doc }, signal())
  for (const doc of ['oversize', 'id']) await assert.rejects(call(doc), fails('mcp_invalid_response'))
  assert.deepEqual(await call('text'), { text: 'Bearer ' + token })
  assert.ok(JSON.stringify(await call('structure')).includes(token))
  await assert.rejects(call('retry'), fails('mcp_call_failed'))
  await assert.rejects(call('drop'), fails('mcp_disconnected'))
  assert.deepEqual(await call('large'), { text: '甲'.repeat(21845), truncated: true })
  assert.deepEqual(await call('error'), { text: '无结果\n{"count":0}', isError: true })
  assert.deepEqual(methods(), ['server/discover', 'tools/list', ...Array(8).fill('tools/call')])
})
