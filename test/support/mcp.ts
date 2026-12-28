import { createServer } from 'node:http'
import type { TestContext } from 'node:test'

interface Query {
  path: string
  tool: string
  args: Record<string, unknown>
}

type Answer = string | { error: string } | undefined

// A loopback MCP endpoint. Count actual tools/call requests independently from
// discovery and model requests. Returning undefined simulates a lost reply.
export async function books(
  t: TestContext,
  reply: (query: Query) => Answer | Promise<Answer>,
  token?: string,
) {
  const calls: Query[] = []
  const replies: Query[] = []
  const methods: string[] = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(405).end()
    let body = ''
    for await (const chunk of req) body += chunk
    const { id, method, params } = JSON.parse(body)
    methods.push(method)
    if (token && req.headers.authorization !== 'Bearer ' + token)
      return res.writeHead(401).end('Authorization required')
    const path = req.url ?? ''
    const result = (data: object) =>
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...data } }))
    if (method === 'server/discover')
      return result({
        capabilities: { tools: {} },
        supportedVersions: ['2026-07-28'],
        serverInfo: { name: 'books', version: '1.0.0' },
      })
    if (method === 'tools/list')
      return result({
        ttlMs: 0,
        cacheScope: 'private',
        tools: [
          {
            name: 'read',
            description: 'Find a book by identifier',
            inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
          },
        ],
      })
    if (method !== 'tools/call') return res.writeHead(400).end()
    const query = { path, tool: params.name, args: params.arguments }
    calls.push(query)
    const answer = await reply(query)
    if (answer === undefined) return res.destroy()
    const isError = typeof answer !== 'string'
    result({ isError, content: [{ type: 'text', text: isError ? answer.error : answer }] })
    replies.push(query)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  t.after(async () => {
    server.closeAllConnections()
    await new Promise<void>((done) => server.close(() => done()))
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No test port')
  return { url: 'http://127.0.0.1:' + address.port + '/mcp', calls, replies, methods }
}
