import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { type TestContext, test } from 'node:test'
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
async function legacy(t: TestContext, endpoint = path) {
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
      stream = res
      res.on('close', () => closed.resolve())
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      res.write('event: endpoint\ndata: ' + endpoint + '\n\n')
      return
    }
    let body = ''
    for await (const chunk of req) body += chunk
    const rpc: Request = JSON.parse(body)
    log.push({ url, method, headers, rpc })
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

test('旧式 SSE 拒绝跨源、其他服务路径、替换端点及凭据查询串', async (t) => {
  for (const endpoint of [
    'https://example.invalid/api/messages',
    '//example.invalid/api/messages',
    '/api/other',
    '/other/messages',
    '/api/messages?token=secret',
    '/api/messages#secret',
    '/api/messages?sessionId=1&sessionId=2',
  ]) {
    const api = await legacy(t, endpoint)
    await assert.rejects(api.transport.start(), { code: 'mcp_invalid_response' })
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

test('旧式 SSE 即使先收到流式回执也要核对 POST，401、跳转、421 都只送达一次', async (t) => {
  for (const status of [401, 307, 421]) {
    const api = await legacy(t)
    let delivered = 0
    api.transport.onmessage = () => {
      delivered++
    }
    await api.transport.start()
    api.respond('done')
    api.status(status)
    await assert.rejects(api.transport.send(message(1)), {
      code: status === 401 ? 'mcp_auth_failed' : 'mcp_call_failed',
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
