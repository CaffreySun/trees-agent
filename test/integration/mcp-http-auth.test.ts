import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/client'
import { TreesError } from '../../src/core/ledger.ts'
import { HttpTransport } from '../../src/sdk/mcp-transport-http.ts'
import { endpoint, json, rejected, reply } from '../support/mcp-client-server.ts'

const token = 'synthetic-http-secret'
const request = (method: string, id = 1) => ({
  jsonrpc: '2.0' as const,
  id,
  method,
  params: {
    _meta: { [PROTOCOL_VERSION_META_KEY]: '2026-07-28' },
    ...(method === 'resources/read' ? { uri: 'docs://示例' } : { name: '样例' }),
  },
})
test('HTTP 临时 Bearer 拦截资源正文、提示、模板键和错误中的凭据回显', async (t) => {
  const { target } = await endpoint(t, (r, res) => {
    const message =
      r.method === 'resources/read'
        ? reply(r, { contents: [{ uri: 'docs://示例', text: token }] })
        : r.method === 'prompts/get'
          ? reply(r, { messages: [{ role: 'user', content: { type: 'text', text: token } }] })
          : r.method === 'resources/templates/list'
            ? reply(r, {
                resourceTemplates: [{ name: 'a', uriTemplate: 'docs://{id}', _meta: { [token]: true } }],
              })
            : rejected(r, -32603, token)
    json(res, message)
    return true
  })
  const client = new HttpTransport(target.url, token)
  t.after(() => client.close())
  let delivered = 0
  client.onmessage = () => {
    delivered++
  }
  for (const method of ['resources/read', 'prompts/get', 'resources/templates/list', 'tools/call']) {
    const outcome = await client.send(request(method)).then(
      () => 'delivered',
      (error) => (error instanceof TreesError ? error.code : 'unknown'),
    )
    assert.equal(outcome, method === 'tools/call' ? 'mcp_call_failed' : 'mcp_invalid_response')
  }
  assert.equal(delivered, 0)
})

test('HTTP 按资源和提示原值编码名称头', async (t) => {
  const { target, log } = await endpoint(t, (r, res) => {
    json(res, reply(r, {}))
    return true
  })
  const client = new HttpTransport(target.url)
  t.after(() => client.close())
  await client.send(request('resources/read'))
  await client.send(request('prompts/get', 2))
  const encoded = (value: string) => '=?base64?' + Buffer.from(value).toString('base64') + '?='
  assert.deepEqual(
    log.map((x) => x.headers['mcp-name']),
    [encoded('docs://示例'), encoded('样例')],
  )
})
