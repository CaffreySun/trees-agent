import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type TestContext, test } from 'node:test'
import { createWorkspaceOpener } from '../../src/sdk/index.ts'
import { serve } from '../../src/server/http.ts'
import {
  managedProjects,
  projectPath,
  recentProjects,
  workbenchState,
} from '../../src/server/projects.ts'
import { fixture, frames } from '../support/completions.ts'

test('空工作台能先配置全局模型和外观，不能借此访问文件、会话或修改项目', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'trees-empty-')))
  const root = join(home, 'demo')
  mkdirSync(root)
  const projects = await managedProjects(
    createWorkspaceOpener({ home, trusted: true }),
    undefined,
    'read',
  )
  const server = await serve(undefined, { projects })
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const { origin } = server
  let token = ''
  async function call(path: string, grant?: string, body?: unknown, method = body ? 'POST' : 'GET') {
    return fetch(origin + '/v1/' + path, {
      method,
      headers: {
        origin,
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        ...(grant ? { 'x-trees-grant': grant } : {}),
      },
      body: JSON.stringify(body),
    })
  }
  assert.equal((await call('desktop')).status, 403)
  token = (
    await (await call('pair', undefined, { ticket: new URL(server.issue()).hash.slice(6) })).json()
  ).token
  const desktop = async () => (await call('desktop')).json()
  const empty = await desktop()
  assert.deepEqual(empty.spaces, [])
  assert.equal(empty.firstRun, true)
  const settings = empty.global
  assert.ok(settings?.grant)
  const grant = settings.grant
  assert.equal((await call('global/presets')).status, 409)
  assert.equal((await call('global/presets', grant)).status, 200)
  assert.equal((await call('global/sessions', grant, { name: '无项目' })).status, 404)
  assert.equal((await call('global/browse', grant)).status, 404)
  assert.equal((await call('sessions', grant, { name: '无项目' })).status, 404)
  assert.equal(
    (
      await call(
        'global/default',
        grant,
        { source: 'project', model: null, version: settings.version },
        'PUT',
      )
    ).status,
    404,
  )
  const save = { value: { ...settings.appearance.value, theme: 'dark' }, revision: 0 }
  assert.equal((await call('global/appearance', grant, save, 'PUT')).status, 200)
  assert.equal((await desktop()).firstRun, false)
  assert.equal((await call('global/appearance', grant, save, 'PUT')).status, 409)
  const add = {
    id: 'example',
    provider: 'example',
    model: 'sample',
    baseUrl: 'https://example.com/v1',
    maxTokens: 4000,
    apiKey: 'not-a-real-key-for-testing',
    confirmed: true,
  }
  const result = await call('global/connections', grant, add)
  assert.equal(result.status, 200)
  assert.ok(!(await result.text()).includes(add.apiKey))
  assert.ok(!existsSync(join(home, '.trees', 'sessions')))
  assert.ok(!existsSync(join(root, '.trees')))
  const current = (await desktop()).global
  assert.equal(current.appearance.value.theme, 'dark')
  assert.equal(current.connections[0].available, true)
  const project = await server.terminal(projectPath(root))
  assert.equal(project.connections[0].id, 'example')
  assert.equal(project.connections[0].available, true)
  assert.equal((await desktop()).global, undefined)
  assert.equal((await call('global/presets', grant)).status, 409)
  assert.equal((await call('global/presets', project.grant)).status, 409)
  const response = await fetch(origin + '/v1/workspaces/close', {
    method: 'POST',
    headers: {
      origin,
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      'x-trees-workspace': project.id,
      'x-trees-grant': project.grant ?? '',
    },
    body: JSON.stringify({ confirmed: true }),
  })
  assert.equal(response.status, 200)
  const again = (await desktop()).global
  assert.equal((await desktop()).firstRun, false)
  assert.notEqual(again.grant, grant)
  assert.equal(again.connections[0].available, true)
  assert.equal((await call('global/presets', grant)).status, 409)
  assert.equal((await call('global/presets', again.grant)).status, 200)
})

test('首次引导仅用于全新数据目录，重启、模型配置、最近记录或记录损坏均回工作台', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'trees-first-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  async function start(name: string, model = false) {
    const data = join(home, name)
    const opener = createWorkspaceOpener({
      home,
      dataDir: data,
      trusted: true,
      connections: model ? [{ id: 'test', ...fixture }] : [],
    })
    const projects = await managedProjects(opener, undefined, 'read', {
      recent: recentProjects(data, () => {}),
    })
    const server = await serve(undefined, { projects })
    try {
      const view = await server.desktop()
      assert.deepEqual(view.spaces, [])
      return view
    } finally {
      await server.close()
    }
  }
  assert.equal((await start('empty')).firstRun, true)
  assert.equal((await start('empty')).firstRun, false)
  assert.equal((await start('model', true)).firstRun, false)
  for (const [name, value] of [
    ['recent', JSON.stringify([join(home, 'missing')])],
    ['broken', '{'],
  ] as const) {
    mkdirSync(join(home, name), { mode: 0o700 })
    writeFileSync(join(home, name, 'recent.json'), value)
    const view = await start(name)
    assert.equal(view.firstRun, false)
    assert.equal(view.recentUnavailable, name === 'broken')
  }
})

async function setup(
  t: TestContext,
  chooseDirectory?: (signal: AbortSignal) => Promise<string | undefined>,
  fetcher?: typeof fetch,
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'trees-managed-')))
  const a = join(home, 'alpha'),
    b = join(home, 'beta')
  mkdirSync(a)
  mkdirSync(b)
  const host = await managedProjects(
    createWorkspaceOpener({
      home,
      trusted: true,
      fetch: fetcher,
      connections: fetcher ? [{ id: 'test', ...fixture }] : [],
    }),
    projectPath(a),
    'locked',
    { workbench: workbenchState(join(home, '.trees'), () => {}) },
  )
  assert.ok(host.initial)
  const server = await serve(host.initial.app, { projects: host, chooseDirectory })
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const { origin } = server
  async function client() {
    let token = ''
    const request = async (path: string, body?: unknown, space?: { id?: string; grant?: string }) => {
      return fetch(origin + '/v1/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          origin,
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          ...(space?.id ? { 'x-trees-workspace': space.id } : {}),
          ...(space?.grant ? { 'x-trees-grant': space.grant } : {}),
        },
        body: JSON.stringify(body),
      })
    }
    token = (await (await request('pair', { ticket: new URL(server.issue()).hash.slice(6) })).json())
      .token
    return request
  }
  return { home, a, b, server, client, approvals: host.initial.approvals }
}
test('升级前保存工作台失败会保留原后台，重试时写入最后的项目、顺序和浏览位置', async (t) => {
  const { home, a, b, client, server } = await setup(t)
  const call = await client()
  const project = await server.terminal(projectPath(b), 'write')
  const position = { session: '', branch: '' }
  assert.equal((await call('workspaces/location', position, project)).status, 200)
  const data = join(home, '.trees')
  const file = join(data, 'workbench.json')
  const before = readFileSync(file)
  chmodSync(file, 0o644)
  await assert.rejects(server.prepareUpgrade(), { code: 'workspace_busy' })
  assert.deepEqual(readFileSync(file), before)
  assert.equal((await server.desktop()).workbench?.unavailable, true)
  const updated = await server.terminal(projectPath(b), 'locked')
  assert.equal(updated.access, 'locked')
  rmSync(file)
  await server.prepareUpgrade()
  assert.deepEqual(workbenchState(data, () => {}).read(), {
    projects: [
      { ...projectPath(a), access: 'locked' },
      { ...projectPath(b), access: 'locked' },
    ],
    location: { workspace: project.id, ...position },
  })
})

test('后台升级与项目变更互斥，确认空闲后不再接受终端或网页写入', async (t) => {
  const { b, client, server } = await setup(t)
  const call = await client()
  const path = projectPath(b)
  const opening = server.terminal(path)
  await assert.rejects(server.prepareUpgrade(), { code: 'workspace_busy' })
  const space = await opening
  const create = { name: '可继续使用', operationId: 'before' }
  assert.equal((await call('sessions', create, space)).status, 200)
  const ready = server.prepareUpgrade()
  await assert.rejects(server.terminal(path, 'write'), { code: 'workspace_busy' })
  await ready
  await assert.rejects(server.prepareUpgrade(), { code: 'workspace_busy' })
  for (const [route, body] of [
    ['sessions', { ...create, operationId: 'after' }],
    ['workspaces/close', { confirmed: true }],
    ['workspaces/access', { access: 'write', confirmed: true }],
  ] as const) {
    const result = await call(route, body, space)
    assert.deepEqual(await result.json(), { code: 'workspace_busy' })
  }
  assert.equal((await server.desktop()).spaces.length, 2)
  await server.close()
})

test('后台升级守护项目和空工作台中的在途设置请求，冻结后全局写入也被拒绝', async (t) => {
  const checks = [0, 1].map(() => ({
    started: Promise.withResolvers<void>(),
    reply: Promise.withResolvers<Response>(),
  }))
  let count = 0
  const { server, client } = await setup(t, undefined, async () => {
    const { started, reply } = checks[count++]
    started.resolve()
    return reply.promise
  })
  const call = await client()
  const [space] = (await server.desktop()).spaces
  const lookup = { baseUrl: 'https://gateway.example', confirmed: true }
  for (const [i, check] of checks.entries()) {
    if (i) assert.equal((await call('workspaces/close', { confirmed: true }, space)).status, 200)
    const scope = i ? (await server.desktop()).global : space
    assert.ok(scope)
    const pending = call((i ? 'global/' : '') + 'connections/models', lookup, scope)
    await check.started.promise
    await assert.rejects(server.prepareUpgrade(), { code: 'workspace_busy' })
    check.reply.resolve(Response.json({ data: [{ id: 'valid' }] }))
    assert.deepEqual(await (await pending).json(), ['valid'])
  }
  await server.prepareUpgrade()
  const global = (await server.desktop()).global
  const denied = await call('global/connections/models', lookup, global)
  assert.deepEqual(await denied.json(), { code: 'workspace_busy' })
  assert.equal(count, 2)
})

test('后台升级不打断在途任务和待审批命令，拒绝后能继续操作', async (t) => {
  const started = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<Response>()
  const { server, b, approvals } = await setup(t, undefined, async () => {
    started.resolve()
    return reply.promise
  })
  const session = await server.app.sessions.create({ name: '在途任务' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: '等待回复' })
  await started.promise
  await assert.rejects(server.prepareUpgrade(), { code: 'workspace_busy' })
  await server.terminal(projectPath(b))
  reply.resolve(frames('完成'))
  await session.idle()
  assert.equal((await session.history({ current: branch })).at(-1)?.text, '完成')
  const waiting = approvals.ask({ branch, command: 'example' })
  await assert.rejects(server.prepareUpgrade(), { code: 'workspace_busy' })
  approvals.decide(approvals.list()[0].id, false)
  assert.equal(await waiting, false)
  await server.prepareUpgrade()
})

test('后台升级不能越过待核对的保存结果，即使模型调用已经结束', async (t) => {
  const started = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<Response>()
  const { server, home } = await setup(t, undefined, async () => {
    started.resolve()
    return reply.promise
  })
  const session = await server.app.sessions.create({ name: '写入受阻' })
  await session.send({ to: session.initialBranchId, text: '等待回复' })
  await started.promise
  const lock = new DatabaseSync(join(home, '.trees', 'sessions', session.id, 'state.db'))
  try {
    lock.exec('BEGIN IMMEDIATE')
    reply.resolve(frames('保存时数据库被占用'))
    await assert.rejects(session.idle(), /storage_rejected/)
  } finally {
    lock.close()
  }
  assert.equal((await session.snapshot()).storagePending, true)
  assert.equal(await server.app.busy(), false)
  try {
    await assert.rejects(server.prepareUpgrade(), { code: 'workspace_busy' })
  } finally {
    await session.reconcile()
  }
  await server.prepareUpgrade()
})

test('系统选目录只提供预览，需配对且明确请求，取消或并发都不会打开项目', async (t) => {
  const started = Promise.withResolvers<void>()
  const picked = Promise.withResolvers<string | undefined>()
  let calls = 0
  const { server, b, client } = await setup(t, async () => {
    calls++
    if (calls === 1) {
      started.resolve()
      return picked.promise
    }
    return undefined
  })
  const route = 'workspaces/choose'
  const forbidden = await fetch(server.origin + '/v1/' + route, {
    method: 'POST',
    headers: { origin: server.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ confirmed: true }),
  })
  assert.equal(forbidden.status, 403)
  const call = await client()
  assert.equal((await (await call('desktop')).json()).canChooseDirectory, true)
  assert.equal((await call(route, {})).status, 422)
  assert.equal((await call(route, { confirmed: true, directory: b })).status, 422)
  assert.equal(calls, 0)
  const pending = call(route, { confirmed: true })
  await started.promise
  assert.equal((await (await call(route, { confirmed: true })).json()).code, 'picker_busy')
  picked.resolve(b)
  assert.deepEqual((await (await pending).json()).target, projectPath(b))
  assert.deepEqual(await (await call(route, { confirmed: true })).json(), { target: null })
  assert.equal(calls, 2)
  assert.equal((await server.desktop()).spaces.length, 1)
})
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
  assert.equal((await call('workspaces', { ...preview, confirmed: true })).status, 409)
  for (const trust of [false, true])
    assert.equal((await call('workspaces', { ...preview, confirmed: true, trust })).status, 422)
  const other = await (
    await call('workspaces', { ...preview, confirmed: true, trust: 'remember' })
  ).json()
  assert.equal(other.readOnly, false)
  assert.equal(other.allowShell, true)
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
  assert.equal(
    (await call('workspaces', { ...preview, confirmed: true, trust: 'remember' })).status,
    200,
  )
  assert.equal((await call('sessions', create, changed)).status, 409)
})
test('添加期间另一窗口打开或变更权限，旧确认不能切换项目或提升权限', async (t) => {
  const { b, client, server } = await setup(t)
  const call = await client()
  const preview = await (await call('workspaces/inspect', { directory: b })).json()
  const confirm = { ...preview, confirmed: true }
  const trust = { ...confirm, trust: 'remember' }
  const other = await server.terminal(projectPath(b), 'write')
  assert.equal((await call('workspaces', trust)).status, 409)
  assert.equal((await call('workspaces', trust, other)).status, 409)
  assert.equal((await call('workspaces', confirm)).status, 409)
  assert.equal((await call('workspaces', confirm, other)).status, 200)
  const fresh = await server.terminal(projectPath(b), 'shell')
  assert.equal((await call('workspaces', confirm, other)).status, 409)
  assert.equal((await call('workspaces', confirm, fresh)).status, 200)
  assert.equal((await call('workspaces/close', { confirmed: true }, fresh)).status, 200)
  assert.equal((await call('workspaces', confirm, fresh)).status, 409)
  const opened = await (await call('workspaces', trust)).json()
  assert.equal(opened.access, 'trusted')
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
