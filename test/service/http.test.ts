import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { serve } from '../../src/server/http.ts'
import { capture, fixture, frames } from '../support/completions.ts'
import { type FileLink, linkFile } from '../support/links.ts'

test('回环 HTTP 核对一次性凭据、来源、实例、服务端事件、只读重连和重启', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-service-')),
    workspace = join(home, 'project')
  mkdirSync(workspace)
  const f = capture(() => frames('结果'))
  const boot = async () =>
    serve(
      await openTrees({
        workspace,
        home,
        trusted: true,
        connections: [{ id: 'test', ...fixture }],
        fetch: f.fetch,
      }),
    )
  let server = await boot(),
    secret = ''
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const client = async (path: string, body?: unknown, origin = server.origin) =>
    fetch(server.origin + '/v1' + path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { origin, Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  const pair = async () => {
    const ticket = new URLSearchParams(new URL(server.openUrl).hash.slice(1)).get('pair')
    const result = await client('/pair', { ticket })
    assert.equal(result.status, 200)
    secret = ((await result.json()) as { token: string }).token
    assert.equal((await client('/pair', { ticket })).status, 403)
  }
  assert.equal((await client('/workspaces')).status, 403)
  await pair()
  assert.equal(
    (await client('/sessions', { name: '不应创建', operationId: 'origin' }, 'https://other.invalid'))
      .status,
    403,
  )
  assert.equal((await client('/sessions', { name: '无来源', operationId: 'missing' }, '')).status, 403)
  const publicData = await (await client('/workspaces')).text()
  assert.doesNotMatch(publicData, /testing-only|apiKey|credentialRef/)
  const created = await client('/sessions', { name: '链接测试', operationId: 'new' })
  const first = (await created.json()) as {
    sessionId: string
    epoch: string
    initialBranchId: string
    version: number
  }
  assert.ok(first.sessionId)
  const base = '/sessions/' + first.sessionId
  const stream = await client(base + '/events?epoch=' + first.epoch + '&version=' + first.version)
  const reader = stream.body?.getReader()
  assert.ok(reader)
  assert.match(new TextDecoder().decode((await reader.read()).value), /ready/)
  const request = {
    sessionId: first.sessionId,
    epoch: first.epoch,
    body: { kind: 'send', to: first.initialBranchId, text: '一次' },
    operationId: 'submit',
  }
  const accepted = (await (await client(base + '/commands', request)).json()) as { messageId: string }
  assert.ok(accepted.messageId)
  assert.match(new TextDecoder().decode((await reader.read()).value), /change/)
  await reader.cancel()
  const session = await server.app.sessions.open(first.sessionId)
  await session.idle()
  const before = (await session.snapshot()).version
  const body = await client(base + '/read', {
    kind: 'history',
    selection: { current: first.initialBranchId },
  })
  assert.match(await body.text(), /结果/)
  assert.equal(
    (
      await client(base + '/commands', {
        ...request,
        body: { kind: 'fork', from: { start: first.initialBranchId } },
      })
    ).status,
    422,
  )
  assert.equal((await session.snapshot()).version, before)
  await server.close()
  server = await boot()
  await pair()
  const restarted = (await (await client(base + '/snapshot')).json()) as typeof first
  assert.notEqual(restarted.epoch, first.epoch)
  const duplicate = (await (await client(base + '/commands', request)).json()) as typeof accepted
  assert.equal(duplicate.messageId, accepted.messageId)
  assert.equal((await client(base + '/commands', { ...request, operationId: 'stale' })).status, 409)
  assert.equal(f.packets.length, 1)
})

test('明确确认后才打开另一工作区，目录、会话和命令相互隔离，偏好共享', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-directories-'))
  const a = join(home, '第一'),
    b = join(home, '第二')
  mkdirSync(a)
  mkdirSync(b)
  const open = (workspace: string) => openTrees({ home, workspace, trusted: true })
  const server = await serve(await open(a), { openWorkspace: open })
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  let auth = '',
    target = ''
  const call = async (path: string, body?: unknown, method = body ? 'POST' : 'GET') =>
    fetch(server.origin + '/v1/' + path, {
      method,
      headers: {
        origin: server.origin,
        Authorization: 'Bearer ' + auth,
        'Content-Type': 'application/json',
        'X-Trees-Workspace': target,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  const ticket = new URLSearchParams(new URL(server.openUrl).hash.slice(1)).get('pair')
  auth = ((await (await call('pair', { ticket })).json()) as { token: string }).token
  assert.equal((await call('workspaces', { directory: b })).status, 422)
  const first = (await (await call('sessions', { name: '只在一', operationId: 'new' })).json()) as {
    sessionId: string
  }
  const other = (await (await call('workspaces', { directory: b, confirmed: true })).json()) as {
    id: string
  }
  assert.ok(other.id)
  target = other.id
  assert.equal((await call('sessions/' + first.sessionId + '/snapshot')).status, 404)
  assert.doesNotMatch(await (await call('sessions')).text(), /只在一/)
  const added = await call('sessions', { name: '二', operationId: 'new' })
  assert.equal(added.status, 200)
  await call('appearance', { value: 'reset', revision: 0 }, 'PUT')
  target = ''
  assert.match(await (await call('appearance')).text(), /"revision":1/)
  assert.equal(((await (await call('workspaces')).json()) as unknown[]).length, 2)
  target = 'unknown'
  assert.equal((await call('sessions')).status, 404)
})

test('主动断开立即废止本令牌和事件流，其他配对独立，过期的令牌和链接均不可用', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-clients-'))
  const workspace = join(home, 'project')
  mkdirSync(workspace)
  const server = await serve(await openTrees({ home, workspace, trusted: true }))
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const { origin } = server
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  function call(path: string, token = '', body?: object) {
    return fetch(origin + '/v1/' + path, {
      headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + token },
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
    })
  }
  const issue = () => new URL(server.issue()).hash.slice(6)
  const pair = async () =>
    ((await (await call('pair', '', { ticket: issue() })).json()) as { token: string }).token
  const one = await pair(),
    two = await pair()
  const start = await call('events', one)
  assert.equal(start.status, 200)
  const reader = start.body?.getReader()
  assert.ok(reader)
  await reader.read()
  assert.equal((await call('logout', one, {})).status, 422)
  assert.equal((await call('logout', one, { confirmed: true })).status, 200)
  assert.equal((await reader.read()).done, true)
  assert.equal((await call('workspaces', one)).status, 403)
  assert.equal((await call('tickets', one, {})).status, 403)
  const response = await call('workspaces', two)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin')
  assert.doesNotMatch(response.headers.get('content-security-policy') ?? '', /unsafe-inline/)
  const ticket = issue()
  clock += 5 * 60000
  assert.equal((await call('pair', '', { ticket })).status, 403)
  clock += 12 * 3600000
  assert.equal((await call('workspaces', two)).status, 403)
})

test('每个服务只返回启动时读入的工作台文件，拒绝链接和额外构建产物', (t) => checkWebLinks(t, 'hard'))
test('工作台静态样式与图标拒绝文件符号链接', (t) => checkWebLinks(t, 'symbolic'))

async function checkWebLinks(t: TestContext, kind: FileLink) {
  const home = mkdtempSync(join(tmpdir(), 'trees-web-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const workspace = join(home, 'project')
  const webRoot = join(workspace, 'web')
  mkdirSync(webRoot, { recursive: true })
  writeFileSync(join(webRoot, 'index.html'), 'public')
  writeFileSync(join(webRoot, 'app.js'), 'initial')
  for (const name of ['app.css', 'icon.svg']) {
    const other = join(home, 'private-' + name)
    writeFileSync(other, 'private')
    if (!linkFile(t, kind, other, join(webRoot, name))) return
  }
  writeFileSync(join(webRoot, 'app.js.map'), 'internal')
  const server = await serve(await openTrees({ home, workspace, trusted: true }), { webRoot })
  try {
    const get = (path: string) => fetch(server.origin + path)
    writeFileSync(join(webRoot, 'app.js'), 'changed')
    assert.equal(await (await get('/')).text(), 'public')
    const script = await get('/app.js')
    assert.match(script.headers.get('content-type') ?? '', /javascript/)
    assert.equal(await script.text(), 'initial')
    for (const file of ['app.css', 'icon.svg', 'app.js.map', 'App.js']) {
      assert.equal((await get('/' + file)).status, 404)
    }
  } finally {
    await server.close()
  }
}
