import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { type TestContext, test } from 'node:test'
import { TreesError } from '../../src/core/ledger.ts'
import { connectMcp } from '../../src/sdk/mcp-client.ts'
import { SseTransport } from '../../src/sdk/mcp-transport-sse.ts'
import { type Request, reply, tool } from '../support/mcp-client-server.ts'

const session = 'synthetic-sse-session'
const token = 'synthetic-sse-token'
const secret = 'synthetic-other-credential'
const path = '/api/messages/?sessionId=' + session
const message = (id: number) => ({
  jsonrpc: '2.0' as const,
  id,
  method: 'tools/call',
  params: { name: 'write' },
})
async function legacy(
  t: TestContext,
  endpoint: string | ((origin: string) => string) = path,
  options: {
    redirect?: { status: number; location: string }
    postRedirect?: { status: number; from: string; to: string }
  } = {},
) {
  const log: { url: string; method: string; headers: IncomingHttpHeaders; rpc?: Request }[] = []
  let stream: ServerResponse
  let status = 202
  let response: string | undefined
  const closed = Promise.withResolvers<void>()
  const send = (data: unknown) => stream.write('event: message\ndata: ' + JSON.stringify(data) + '\n\n')
  const server = createServer(async (req, res) => {
    const { url = '', headers, method = '' } = req
    if (method === 'GET') {
      log.push({ url, headers, method })
      if (options.redirect && url === '/api/sse') {
        res.writeHead(options.redirect.status, { Location: options.redirect.location }).end()
        return
      }
      stream = res
      res.on('close', () => closed.resolve())
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      const origin = 'http://' + (req.headers.host ?? '')
      const resolved = typeof endpoint === 'function' ? endpoint(origin) : endpoint
      res.write('event: endpoint\ndata: ' + resolved + '\n\n')
      return
    }
    let body = ''
    for await (const chunk of req) body += chunk
    const rpc: Request = JSON.parse(body)
    log.push({ url, method, headers, rpc })
    if (options.postRedirect && url === options.postRedirect.from) {
      res.writeHead(options.postRedirect.status, { Location: options.postRedirect.to }).end()
      return
    }
    if (rpc.method === 'initialize')
      send(
        reply(
          rpc,
          {
            protocolVersion: '2024-11-05',
            serverInfo: { name: '示例', version: '1' },
            capabilities: { tools: {} },
          },
          true,
        ),
      )
    if (rpc.method === 'tools/list') send(reply(rpc, { tools: [tool] }, true))
    if (rpc.method === 'tools/call' && response)
      send(reply(rpc, { content: [{ type: 'text', text: response }] }, true))
    res.writeHead(status, { Location: '/api/other' }).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port + '/api/sse'
  const transport = new SseTransport(url, { token, headers: { 'x-service-key': secret } })
  t.after(() => transport.close())
  return {
    url,
    origin: new URL(url).origin,
    log,
    transport,
    send,
    closed: closed.promise,
    status(value: number) {
      status = value
    },
    respond(value: string) {
      response = value
    },
    replace() {
      stream.write('event: endpoint\ndata: /api/messages?sessionId=new\n\n')
    },
    disconnect() {
      stream.end()
    },
  }
}

test('旧式 SSE 在同一挂载路径完成双端点握手，携带授权，断开不重连', async (t) => {
  const api = await legacy(t)
  let disconnected = 0
  const client = await connectMcp(api.transport, {
    signal: AbortSignal.timeout(5000),
    onDisconnect() {
      disconnected++
    },
  })
  assert.deepEqual(
    client.tools.map((x) => x.name),
    ['readDoc'],
  )
  api.respond('合成结果')
  const result = await client.call('readDoc', { doc: 'example' }, AbortSignal.timeout(5000))
  assert.equal(result.text, '合成结果')
  assert.deepEqual(
    api.log.map((x) => x.rpc?.method ?? x.method),
    ['GET', 'initialize', 'notifications/initialized', 'tools/list', 'tools/call'],
  )
  for (const item of api.log) {
    assert.equal(item.url, item.method === 'GET' ? '/api/sse' : path)
    assert.equal(item.headers.authorization, 'Bearer ' + token)
    assert.equal(item.headers['x-service-key'], secret)
  }
  api.respond('')
  const started = client.call('readDoc', { doc: 'second' }, AbortSignal.timeout(5000))
  await t.waitFor(() => assert.equal(api.log.length, 6))
  api.disconnect()
  await assert.rejects(started, { code: 'mcp_disconnected' })
  await api.closed
  assert.equal(disconnected, 1)
  await assert.rejects(api.transport.send(message(10)), { code: 'mcp_disconnected' })
  assert.equal(api.log.length, 6)
})

test('旧式 SSE 接受同源任意路径和查询串，仍拒绝跨源、非 HTTP 与控制符端点', async (t) => {
  for (const endpoint of [
    'https://example.invalid/api/messages',
    '//example.invalid/api/messages',
    'ftp://127.0.0.1/api/messages',
    'javascript:alert(0)',
    '',
    '   ',
    '/api/messages\u200e',
    (origin: string) => origin.replace('http://', 'http://user:pass@') + '/api/messages',
  ]) {
    const api = await legacy(t, endpoint)
    await assert.rejects(api.transport.start(), (error) => {
      assert.ok(error instanceof TreesError)
      assert.equal(error.code, 'mcp_invalid_response')
      return true
    })
    assert.deepEqual(
      api.log.map((x) => x.method),
      ['GET'],
    )
  }
  for (const endpoint of [
    '/api/other',
    '/other/messages',
    '/api/session/messages?token=' + token,
    '/api/messages?sessionId=1&sessionId=2',
    '/api/messages#section',
    (origin: string) => `${origin}/api/v2/messages?token=${token}&mode=1`,
  ]) {
    const api = await legacy(t, endpoint)
    await api.transport.start()
    await api.transport.close()
    assert.deepEqual(
      api.log.map((x) => x.method),
      ['GET'],
    )
  }
  const api = await legacy(t)
  await api.transport.start()
  api.replace()
  await api.closed
  assert.equal(api.transport.failure?.code, 'mcp_invalid_response')
  assert.equal(api.log.length, 1)
})

test('旧式 SSE 使用服务提供的任意同源 POST 路径和查询串', async (t) => {
  const endpoint = '/api/session/messages?token=' + token + '&mode=1'
  const api = await legacy(t, endpoint)
  let disconnected = 0
  const client = await connectMcp(api.transport, {
    signal: AbortSignal.timeout(5000),
    onDisconnect() {
      disconnected++
    },
  })
  t.after(() => client.close())
  assert.deepEqual(
    client.tools.map((x) => x.name),
    ['readDoc'],
  )
  api.respond('完成')
  assert.equal((await client.call('readDoc', { doc: 'x' }, AbortSignal.timeout(5000))).text, '完成')
  for (const item of api.log) if (item.method !== 'GET') assert.equal(item.url, endpoint)
  await client.close()
  assert.equal(disconnected, 0)
})

test('旧式 SSE 跟随同源 GET 重定向，授权随同源请求转发', async (t) => {
  const endpoint = '/api/v2/messages?token=' + token
  const api = await legacy(t, endpoint, {
    redirect: { status: 308, location: '/api/v2/sse' },
  })
  const client = await connectMcp(api.transport, {
    signal: AbortSignal.timeout(5000),
    onDisconnect: () => assert.fail('unexpected disconnect'),
  })
  t.after(() => client.close())
  assert.deepEqual(
    client.tools.map((x) => x.name),
    ['readDoc'],
  )
  api.respond('重定向后')
  assert.equal((await client.call('readDoc', { doc: 'x' }, AbortSignal.timeout(5000))).text, '重定向后')
  const gets = api.log.filter((item) => item.method === 'GET')
  assert.deepEqual(
    gets.map((item) => item.url),
    ['/api/sse', '/api/v2/sse'],
  )
  for (const item of gets) assert.equal(item.headers.authorization, 'Bearer ' + token)
  for (const item of api.log) if (item.method !== 'GET') assert.equal(item.url, endpoint)
  await client.close()
})

test('旧式 SSE POST 跟随同源重定向并保留请求正文', async (t) => {
  const target = '/api/v2/messages?sessionId=' + session
  const api = await legacy(t, path, {
    postRedirect: { status: 307, from: path, to: target },
  })
  const client = await connectMcp(api.transport, {
    signal: AbortSignal.timeout(5000),
    onDisconnect: () => assert.fail('unexpected disconnect'),
  })
  t.after(() => client.close())
  assert.deepEqual(
    client.tools.map((x) => x.name),
    ['readDoc'],
  )
  api.respond('重定向后调用')
  assert.equal(
    (await client.call('readDoc', { doc: 'x' }, AbortSignal.timeout(5000))).text,
    '重定向后调用',
  )
  const posts = api.log.filter((item) => item.rpc)
  for (const method of ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']) {
    const calls = posts.filter((item) => item.rpc?.method === method)
    assert.deepEqual(
      calls.map((item) => item.url),
      [path, target],
      method,
    )
  }
  const init = posts.filter((item) => item.rpc?.method === 'initialize')
  assert.deepEqual(init[0].rpc, init[1].rpc)
  await client.close()
})

test('旧式 SSE 丢弃取消后的迟到回执，独立请求继续完成', async (t) => {
  const { transport, send, log } = await legacy(t)
  await transport.start()
  const received: unknown[] = []
  transport.onmessage = (m) => received.push(m)
  await transport.send(message(1))
  await transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })
  await transport.send(message(2))
  send(reply(message(1), { content: [] }, true))
  const next = reply(message(2), { content: [] }, true)
  send(next)
  await t.waitFor(() => assert.deepEqual(received, [next]))
  assert.deepEqual(
    log.map((x) => x.rpc?.method),
    [undefined, 'tools/call', 'notifications/cancelled', 'tools/call'],
  )
})

test('旧式 SSE 照常交付包含会话号、令牌和敏感头的回执', async (t) => {
  for (const value of [session, token, secret]) {
    const api = await legacy(t)
    const received: unknown[] = []
    api.transport.onmessage = (m) => received.push(m)
    await api.transport.start()
    await api.transport.send(message(1))
    const response = reply(message(1), { contents: [{ [value]: 'echo' }] }, true)
    api.send(response)
    await t.waitFor(() => assert.deepEqual(received, [response]))
    await api.transport.close()
  }
})

test('旧式 SSE 地址里的账号密码改为 Basic 授权头', async (t) => {
  const api = await legacy(t)
  const url = new URL(api.url)
  url.username = 'sse-user'
  url.password = 'sse-pass'
  const transport = new SseTransport(url.href)
  t.after(() => transport.close())
  await transport.start()
  await transport.send(message(1))
  const expected = 'Basic ' + Buffer.from('sse-user:sse-pass').toString('base64')
  const requests = api.log.filter(
    (entry) => entry.method === 'GET' || entry.rpc?.method === 'tools/call',
  )
  assert.ok(requests.length >= 2)
  for (const entry of requests) assert.equal(entry.headers.authorization, expected)
})

test('旧式 SSE 即使先收到流式回执也要核对 POST，401、421 都只送达一次', async (t) => {
  for (const status of [401, 421]) {
    const api = await legacy(t)
    let delivered = 0
    api.transport.onmessage = () => {
      delivered++
    }
    await api.transport.start()
    api.respond('done')
    api.status(status)
    await assert.rejects(api.transport.send(message(1)), (error) => {
      assert.ok(error instanceof TreesError)
      assert.equal(error.code, status === 401 ? 'mcp_auth_failed' : 'mcp_call_failed')
      assert.match(error.message, new RegExp(`HTTP ${status}`))
      return true
    })
    await api.transport.close()
    await api.closed
    assert.equal(delivered, 0)
    assert.deepEqual(
      api.log.map((x) => x.method),
      ['GET', 'POST'],
    )
  }
})
