import { appendFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { createInterface } from 'node:readline'
import type { TestContext } from 'node:test'

export type Request = {
  id?: string | number
  method: string
  params?: {
    cursor?: string
    name?: string
    arguments?: { doc?: string }
    _meta?: Record<string, unknown>
    requestId?: number
  }
}
export const tool = {
  name: 'readDoc',
  description: '合成文档',
  inputSchema: { type: 'object', properties: { doc: { type: 'string', 'x-mcp-header': 'doc' } } },
}

export function reply(request: Request, result: Record<string, unknown>, legacy = false) {
  return {
    jsonrpc: '2.0',
    id: request.id,
    result: legacy ? result : { resultType: 'complete', ...result },
  }
}

export function rejected(request: Request, code: number, message = 'fixture failure') {
  return { jsonrpc: '2.0', id: request.id, error: { code, message } }
}

function answer(request: Request, legacy: boolean) {
  const { method, params } = request
  if (method === 'server/discover')
    return legacy
      ? rejected(request, -32601)
      : reply(request, {
          supportedVersions: ['2026-07-28'],
          capabilities: { tools: {} },
        })
  if (method === 'initialize')
    return reply(
      request,
      {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1' },
      },
      true,
    )
  if (method === 'tools/list')
    return reply(
      request,
      {
        ...(!legacy && { ttlMs: 0, cacheScope: 'private' }),
        tools: [tool],
      },
      legacy,
    )
  if (method === 'tools/call')
    return reply(request, { content: [{ type: 'text', text: 'doc ' + params?.arguments?.doc }] }, legacy)
}

export function json(res: ServerResponse, value: unknown) {
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
}

export async function endpoint(
  t: TestContext,
  override?: (request: Request, res: ServerResponse) => boolean,
  legacy = false,
) {
  const log: { request: Request; headers: IncomingHttpHeaders }[] = []
  const server = createServer(async (req, res) => {
    let data = ''
    req.setEncoding('utf8')
    for await (const chunk of req) data += chunk
    const request: Request = data ? JSON.parse(data) : { method: req.method }
    log.push({ request, headers: req.headers })
    if (override?.(request, res)) return
    if (request.method === 'DELETE') return res.writeHead(204).end()
    if (request.method === 'initialize') res.setHeader('Mcp-Session-Id', 'fixture-session')
    const response = answer(request, legacy)
    if (response) json(res, response)
    else res.writeHead(202).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('expected TCP')
  const url = 'http://127.0.0.1:' + address.port + '/mcp'
  return {
    target: { transport: 'http' as const, url },
    log,
    methods: () => log.map(({ request }) => request.method),
  }
}

// The client launches this file as an independent Node process with real pipes.
if (import.meta.main) {
  const [log, mode] = process.argv.slice(2)
  const legacy = mode === 'legacy'
  let first: Request | undefined
  const send = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\r\n')
  createInterface({ input: process.stdin }).on('line', (line) => {
    const request: Request = JSON.parse(line)
    appendFileSync(log, line + '\n')
    if (mode === 'silent') return
    if (mode === 'invalid') return process.stdout.write('malformed\n')
    if (mode === 'oversize') return process.stdout.write('x'.repeat(1024 * 1024 + 1))
    if (request.method === 'tools/call') {
      switch (request.params?.arguments?.doc) {
        case 'env':
          return send(
            reply(
              request,
              {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      cwd: process.cwd(),
                      keys: Object.keys(process.env).filter((key) => process.env[key]),
                      profileIsolated:
                        !process.env.USERPROFILE || process.env.USERPROFILE === process.cwd(),
                      args: process.argv.slice(4),
                    }),
                  },
                ],
              },
              legacy,
            ),
          )
        case 'exit':
          return process.exit(1)
        case 'first':
        case 'wait':
          first = request
          return
        case 'second':
          send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
          send(answer(request, legacy))
          if (first) send(answer(first, legacy))
          return
      }
    }
    if (request.method === 'notifications/cancelled' && first) return send(answer(first, legacy))
    const response = answer(request, legacy)
    if (response) send(response)
  })
}
