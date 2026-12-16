import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { createWorkspaceOpener } from '../../src/sdk/index.ts'
import { serve } from '../../src/server/http.ts'
import { managedProjects, projectPath } from '../../src/server/projects.ts'

async function setup(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'trees-managed-')))
  const a = join(home, 'alpha'),
    b = join(home, 'beta')
  mkdirSync(a)
  mkdirSync(b)
  const host = await managedProjects(
    createWorkspaceOpener({ home, trusted: true }),
    projectPath(a),
    'locked',
  )
  const server = await serve(host.initial.app, { projects: host })
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const { origin } = server
  async function client() {
    let token = ''
    const request = async (path: string, body?: unknown, space?: { id: string; grant?: string }) => {
      return fetch(origin + '/v1/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          origin,
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          ...(space ? { 'x-trees-workspace': space.id, 'x-trees-grant': space.grant ?? '' } : {}),
        },
        body: JSON.stringify(body),
      })
    }
    token = (await (await request('pair', { ticket: new URL(server.issue()).hash.slice(6) })).json())
      .token
    return request
  }
  return { a, b, server, client }
}
test('服务端拒绝遗漏、串用和过期的授权，关闭最后一个项目后可从空工作台重开', async (t) => {
  const { b, client } = await setup(t)
  const call = await client()
  const [a] = await (await call('workspaces')).json()
  const create = { name: '示例', operationId: 'create' }
  assert.equal((await call('sessions', create)).status, 409)
  assert.equal((await call('sessions', create, { id: a.id })).status, 409)
  assert.equal((await call('sessions', create, a)).status, 200)
  assert.equal((await call('workspaces', { directory: b, confirmed: true })).status, 422)
  const preview = await (await call('workspaces/inspect', { directory: b })).json()
  const other = await (await call('workspaces', { ...preview, confirmed: true })).json()
  assert.equal(other.readOnly, true)
  assert.equal((await call('sessions', create, { ...other, grant: a.grant })).status, 409)
  assert.equal((await call('workspaces/access', { access: 'write', confirmed: true }, a)).status, 403)
  assert.equal(
    (await call('workspaces/access', { access: 'shell', confirmed: true }, other)).status,
    422,
  )
  const reply = await call('workspaces/access', { access: 'write', confirmed: true }, other)
  const changed = await reply.json()
  assert.equal(changed.readOnly, false)
  assert.equal(changed.allowShell, false)
  assert.equal((await call('sessions', create, other)).status, 409)
  assert.equal((await call('sessions', create, changed)).status, 200)
  assert.equal((await call('workspaces/close', { confirmed: true }, a)).status, 200)
  assert.equal((await call('workspaces/close', { confirmed: true }, changed)).status, 200)
  assert.deepEqual((await (await call('desktop')).json()).spaces, [])
  assert.equal((await call('workspaces', { ...preview, confirmed: true })).status, 200)
  assert.equal((await call('sessions', create, changed)).status, 409)
})
test('仅最后聚焦的配对窗口收到切换请求，其他窗口代答无效', async (t) => {
  const { client, server } = await setup(t)
  const first = await client(),
    other = await client()
  const connect = async (call: typeof first) => {
    const stream = await call('events')
    const reader = stream.body?.getReader()
    assert.ok(reader)
    const next = async () =>
      JSON.parse(
        new TextDecoder()
          .decode((await reader.read()).value)
          .trim()
          .slice(6),
      )
    const window = (await next()).window
    return { window, next, reader }
  }
  const a = await connect(first),
    b = await connect(other)
  const [space] = await (await first('workspaces')).json()
  assert.equal((await first('windows/focus', { window: a.window })).status, 200)
  const switched = server.activate(space.id)
  const event = await a.next()
  assert.equal(event.type, 'activate')
  assert.equal(event.workspace, space.id)
  const answer = { window: a.window, request: event.request, accept: true }
  assert.equal((await other('windows/ack', answer)).status, 409)
  assert.equal((await first('windows/ack', answer)).status, 200)
  assert.equal(await switched, 'switched')
  assert.equal((await first('windows/ack', answer)).status, 409)
  await a.reader.cancel()
  await b.reader.cancel()
})
