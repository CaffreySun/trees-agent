import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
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
import { capture, fixture, frames } from '../support/completions.ts'
import { books } from '../support/mcp.ts'
import { endpoint, json, reply, tool } from '../support/mcp-client-server.ts'
import { credentials, provider } from '../support/mcp-oauth.ts'
import { allowOtherReaders } from '../support/private-file.ts'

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
  const opened = (await desktop()).global
  assert.ok(opened?.grant)
  assert.equal(opened.scope, 'global')
  assert.notEqual(opened.grant, grant)
  assert.notEqual(opened.grant, project.grant)
  assert.equal((await call('global/presets', opened.grant)).status, 200)
  assert.equal((await call('global/browse', opened.grant)).status, 404)
  assert.equal((await call('global/sessions', opened.grant)).status, 404)
  assert.equal((await call('browse', opened.grant)).status, 409)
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
  assert.notEqual(again.grant, opened.grant)
  assert.equal((await call('global/presets', opened.grant)).status, 409)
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
  const restore = allowOtherReaders(file)
  await assert.rejects(server.prepareUpgrade(), { code: 'workspace_busy' })
  assert.deepEqual(readFileSync(file), before)
  assert.equal((await server.desktop()).workbench?.unavailable, true)
  const updated = await server.terminal(projectPath(b), 'locked')
  assert.equal(updated.access, 'locked')
  restore()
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

test('项目自带的 MCP 配置不执行，服务管理要有当前授权，取消命令权限后本地目标不可启动', async (t) => {
  const { client, server, b, home } = await setup(t)
  const call = await client()
  const [locked] = (await server.desktop()).spaces
  const marker = join(home, 'unexpected.txt')
  const config = {
    name: 'library',
    transport: 'stdio',
    command: process.execPath,
    args: ['-e', "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ",'started')"],
  }
  mkdirSync(join(b, '.trees'))
  for (const file of [join(b, '.mcp.json'), join(b, '.trees', 'settings.json')]) {
    writeFileSync(file, JSON.stringify({ mcpServers: { library: config } }))
  }
  const space = await server.terminal(projectPath(b), 'trusted')
  const add = { kind: 'add', config, confirmed: true }
  assert.deepEqual(await (await call('mcp', undefined, space)).json(), { servers: [] })
  assert.deepEqual(await (await call('mcp', undefined, locked)).json(), { servers: [] })
  const lockedSaved = await (await call('mcp', add, locked)).json()
  const lockedLocal = lockedSaved.servers.find(
    (row: { name: string; status: string }) => row.name === 'library',
  )
  assert.ok(lockedLocal)
  assert.equal(lockedLocal.status, 'disabled')
  assert.equal(existsSync(marker), false)
  assert.deepEqual(
    await (await call('mcp', { kind: 'remove', id: lockedLocal.id, confirmed: true }, locked)).json(),
    { servers: [] },
  )
  assert.equal((await call('mcp', undefined, { id: space.id })).status, 409)
  assert.equal((await call('mcp', add, { ...space, grant: locked.grant })).status, 409)
  for (const invalid of [
    { ...add, confirmed: false },
    { ...add, token: 'do-not-store' },
    { ...add, config: { ...config, cwd: 'relative' } },
    ...[
      'http://example.invalid',
      'https://user:secret@example.invalid',
      'https://example.invalid?a=b',
      'file:///mcp',
    ].map((url) => ({
      ...add,
      config: { transport: 'http', name: 'books', url },
    })),
  ]) {
    assert.deepEqual(await (await call('mcp', invalid, space)).json(), { code: 'invalid_mcp_config' })
  }
  const {
    servers: [local],
  } = await (await call('mcp', add, space)).json()
  assert.equal(local.status, 'disabled')
  assert.equal(existsSync(marker), false)
  assert.deepEqual(
    await (await call('mcp', { ...add, config: { ...config, name: 'Library' } }, space)).json(),
    { code: 'duplicate_mcp_server' },
  )
  const write = await server.terminal(projectPath(b), 'write')
  const start = { kind: 'enable', id: local.id, confirmed: true }
  assert.equal((await call('mcp', start, space)).status, 409)
  for (const kind of ['test', 'enable'])
    assert.deepEqual(await (await call('mcp', { ...start, kind }, write)).json(), {
      code: 'shell_disabled',
    })
  assert.equal(existsSync(marker), false)
  assert.deepEqual(await (await call('mcp', { ...start, kind: 'remove' }, write)).json(), {
    servers: [],
  })
  assert.equal(existsSync(marker), false)
})

test('直接请求 MCP 接口不能保存凭据参数，普通参数仍可原样重开', async (t) => {
  const { client, server, b } = await setup(t)
  const call = await client()
  const target = projectPath(b)
  const space = await server.terminal(target, 'trusted')
  const save = async (args: string[], command = process.execPath) =>
    (
      await call(
        'mcp',
        {
          kind: 'add',
          confirmed: true,
          config: { name: 'local', transport: 'stdio', command, args },
        },
        space,
      )
    ).json()
  for (const args of [
    ['--token', 'synthetic'],
    ['--password=synthetic'],
    ['--API-KEY:synthetic'],
    ['--access_token', 'synthetic'],
    ['--header', 'Authorization: Bearer synthetic'],
    ['--header', 'Authorization', 'Basic synthetic'],
    ['--header=X-Api-Key: synthetic'],
    ['--url=https://user:synthetic@localhost'],
    ['https://localhost/?token=synthetic'],
    ['MCP_CLIENT_SECRET=synthetic'],
    ['Bearer synthetic'],
  ])
    assert.deepEqual(await save(args), { code: 'invalid_mcp_config' }, args[0])
  assert.deepEqual(await save([], process.execPath + ' --token=synthetic'), {
    code: 'invalid_mcp_config',
  })
  assert.deepEqual(await (await call('mcp', undefined, space)).json(), { servers: [] })
  const args = [
    '--max-tokens',
    '400',
    '--tokenizer',
    'token',
    'docs/password.txt',
    '--secret-file',
    'local.cfg',
  ]
  const saved = await save(args)
  assert.deepEqual(saved.servers[0].args, args)
  const reopened = await server.terminal(target, 'write')
  assert.deepEqual(await (await call('mcp', undefined, reopened)).json(), saved)
})

test('MCP 服务端与工作台共用地址和名称边界，按 Unicode 字符计数，同名只保存一个', async (t) => {
  const { client, b, server } = await setup(t)
  const call = await client()
  const space = await server.terminal(projectPath(b), 'write')
  const save = async (name: string, url = 'http://[::1]:3000/mcp') =>
    (
      await call(
        'mcp',
        {
          kind: 'add',
          confirmed: true,
          config: { transport: 'http', name, url },
        },
        space,
      )
    ).json()
  for (const url of [
    'https://@localhost',
    'https://:@localhost',
    'https:///localhost',
    'https://localhost?',
    'https://localhost#',
    'http://127.0.0.2',
    'https://localhost/\u202e',
  ]) {
    assert.deepEqual(await save('docs', url), { code: 'invalid_mcp_config' }, url)
  }
  const wide = '𠮷'.repeat(48)
  for (const name of ['', ' A', ' A ', 'A/B', 'a\u202e', wide + 'A']) {
    assert.deepEqual(await save(name), { code: 'invalid_mcp_config' })
  }
  assert.equal((await save(wide)).servers[0].name, wide)
  assert.equal((await save('CAFÉ')).servers.length, 2)
  assert.deepEqual(await save('cafe\u0301'), { code: 'duplicate_mcp_server' })
})

test('MCP 审批绑定项目、会话和分支，项目降权撤销正在等待的审批且执行请求为零', async (t) => {
  const api = await books(t, () => 'unexpected')
  const args = { server: 'books', tool: 'read', arguments: { id: 'private-query' } }
  const f = capture(({ messages }) =>
    messages.at(-1)?.role === 'tool' ? frames('结束') : frames('', [{ name: 'mcp_call_tool', args }]),
  )
  const { client, server, b } = await setup(t, undefined, f.fetch)
  const call = await client()
  const [other] = (await server.desktop()).spaces
  const target = await server.terminal(projectPath(b), 'write')
  const config = { name: 'books', transport: 'http', url: api.url }
  const {
    servers: [item],
  } = await (await call('mcp', { kind: 'add', config, confirmed: true }, target)).json()
  const enable = { kind: 'enable', id: item.id, confirmed: true }
  const connected = await (await call('mcp', enable, target)).json()
  assert.equal(connected.servers[0].status, 'enabled')
  const session = await (await call('sessions', { name: '审批', operationId: 'create' }, target)).json()
  const { sessionId, initialBranchId, epoch } = session
  const sent = await call(
    'sessions/' + sessionId + '/commands',
    {
      sessionId,
      epoch,
      operationId: 'send',
      body: { kind: 'send', to: initialBranchId, text: '查书' },
    },
    target,
  )
  assert.ok((await sent.json()).messageId)
  const ref = await t.waitFor(
    async () => {
      const spaces = (await server.desktop()).spaces
      const current = spaces.find((s) => s.id === target.id)
      assert.equal(current?.approvals?.length, 1)
      assert.ok(!JSON.stringify(spaces).includes('private-query'))
      return current.approvals[0]
    },
    { timeout: 5000 },
  )
  const path = 'approvals/' + ref
  assert.equal((await call(path, undefined, other)).status, 409)
  const approval = await (await call(path, undefined, target)).json()
  assert.equal(approval.sessionId, sessionId)
  assert.equal(approval.branch, initialBranchId)
  assert.deepEqual(approval.mcp, { server: 'books', tool: 'read' })
  assert.deepEqual(JSON.parse(approval.command), args.arguments)
  const allow = { id: approval.id, allow: true, confirmed: true }
  assert.equal((await call('approvals', allow, other)).status, 409)
  await assert.rejects(server.prepareUpgrade(), { code: 'workspace_busy' })
  assert.deepEqual(api.calls, [])
  const revoked = await server.terminal(projectPath(b), 'read')
  assert.equal((await call('approvals', allow, target)).status, 409)
  assert.equal((await call('approvals', allow, revoked)).status, 409)
  const readOnlyView = await (await call('mcp', undefined, revoked)).json()
  assert.equal(readOnlyView.servers[0].status, 'disabled')
  const restored = await server.terminal(projectPath(b), 'write')
  assert.equal((await (await call('mcp', undefined, restored)).json()).servers[0].status, 'disabled')
  assert.deepEqual(api.calls, [])
})

test('MCP 资源按项目、分支和请求返回，逆序、取消、刷新与降权不接受迟到内容', async (t) => {
  const uri = 'docs://library/index'
  const uriTemplate = 'docs://library/{id}'
  const held: (() => void)[] = []
  const api = await endpoint(t, (r, res) => {
    const cache = { ttlMs: 0, cacheScope: 'private' }
    const respond = (value: object) => json(res, reply(r, { ...cache, ...value }))
    switch (r.method) {
      case 'server/discover':
        json(
          res,
          reply(r, { capabilities: { resources: {}, prompts: {} }, supportedVersions: ['2026-07-28'] }),
        )
        return true
      case 'resources/list':
        respond({ resources: [{ name: '目录', uri }] })
        return true
      case 'resources/templates/list':
        respond({ resourceTemplates: [{ name: '资料', uriTemplate }] })
        return true
      case 'prompts/list':
        respond({ prompts: [{ name: '摘要', arguments: [{ name: 'topic', required: true }] }] })
        return true
      case 'resources/read': {
        const actual = Reflect.get(r.params ?? {}, 'uri')
        held.push(() => respond({ contents: [{ uri: actual, text: '正文 ' + actual }] }))
        return true
      }
      case 'prompts/get': {
        const topic = Reflect.get(r.params?.arguments ?? {}, 'topic')
        json(
          res,
          reply(r, { messages: [{ role: 'user', content: { type: 'text', text: '整理 ' + topic } }] }),
        )
        return true
      }
    }
    return false
  })
  const { client, server, b } = await setup(t)
  const call = await client()
  const [locked] = (await server.desktop()).spaces
  const project = await server.terminal(projectPath(b), 'write')
  const session = await (await call('sessions', { name: '收集', operationId: 'new' }, project)).json()
  const { sessionId, initialBranchId, epoch } = session
  const guard = session.branches[0].actions.find(
    (action: { kind: string }) => action.kind === 'forkSegment',
  )?.guard
  const command = await call(
    'sessions/' + sessionId + '/commands',
    {
      sessionId,
      epoch,
      operationId: 'branch',
      body: { kind: 'forkSegment', branch: initialBranchId, at: 'root', guard, name: '对照' },
    },
    project,
  )
  const second = (await command.json()).branchId
  assert.ok(second)
  const {
    servers: [{ id }],
  } = await (
    await call(
      'mcp',
      { kind: 'add', config: { name: '资料库', ...api.target }, confirmed: true },
      project,
    )
  ).json()
  const {
    servers: [entry],
  } = await (await call('mcp', { kind: 'enable', id, confirmed: true }, project)).json()
  assert.equal(entry.status, 'enabled')
  assert.equal(entry.tools.length, 0)
  assert.equal(entry.catalog.templates[0].uriTemplate, uriTemplate)
  const request = (branch: string, selection: object = { kind: 'resource', uri }) => ({
    id,
    sessionId,
    branch,
    selection,
    requestId: randomUUID(),
    revision: entry.revision,
    confirmed: true,
  })
  const read = (body: object) => call('mcp/content', body, project)
  const first = request(initialBranchId)
  assert.equal((await call('mcp/content', first, { ...project, grant: locked.grant })).status, 409)
  assert.deepEqual(await (await call('mcp/content', first, locked)).json(), { code: 'read_only' })
  assert.equal((await read(request(randomUUID()))).status, 409)
  const a = read(first)
  await t.waitFor(() => assert.equal(held.length, 1))
  const next = request(second, { kind: 'template', uriTemplate, arguments: { id: 'B' } })
  const other = read(next)
  await t.waitFor(() => assert.equal(held.length, 2))
  held[1]()
  const preview = await (await other).json()
  assert.deepEqual(
    [preview.requestId, preview.branch, preview.text],
    [next.requestId, second, '正文 docs://library/B'],
  )
  held[0]()
  const original = await (await a).json()
  assert.deepEqual(
    [original.requestId, original.branch, original.text],
    [first.requestId, initialBranchId, '正文 ' + uri],
  )
  const prompt = await (
    await read(request(second, { kind: 'prompt', name: '摘要', arguments: { topic: '甲' } }))
  ).json()
  assert.equal(prompt.text, '整理 甲')
  for (const branch of [initialBranchId, second]) {
    const history = await (
      await call(
        'sessions/' + sessionId + '/read',
        { kind: 'history', selection: { current: branch } },
        project,
      )
    ).json()
    assert.deepEqual(history.lines, [])
  }
  const cancel = request(second)
  const cancelled = read(cancel)
  await t.waitFor(() => assert.equal(held.length, 3))
  const abort = { id, requestId: cancel.requestId }
  assert.equal((await call('mcp/cancel', abort, project)).status, 200)
  assert.deepEqual(await (await cancelled).json(), { code: 'mcp_cancelled' })
  held[2]()
  const old = read(request(initialBranchId))
  await t.waitFor(() => assert.equal(held.length, 4))
  const {
    servers: [fresh],
  } = await (
    await call('mcp', { kind: 'refresh', id, revision: entry.revision, confirmed: true }, project)
  ).json()
  assert.notEqual(fresh.revision, entry.revision)
  assert.equal(fresh.status, 'enabled')
  assert.deepEqual(await (await old).json(), { code: 'mcp_cancelled' })
  assert.equal((await read(first)).status, 409)
  held[3]()
  const revoked = read({ ...request(second), revision: fresh.revision })
  await t.waitFor(() => assert.equal(held.length, 5))
  await server.terminal(projectPath(b), 'read')
  assert.deepEqual(await (await revoked).json(), { code: 'mcp_cancelled' })
  held[4]()
  assert.equal(api.methods().filter((x) => x === 'resources/read').length, 5)
  assert.equal(api.methods().includes('tools/call'), false)
})

test('MCP 刷新期间撤销待批准调用，同名工具换定义后丢弃原免询许可', async (t) => {
  let description = 'before'
  const api = await endpoint(t, (r, res) => {
    if (r.method !== 'tools/list') return false
    json(
      res,
      reply(r, {
        ttlMs: 0,
        cacheScope: 'private',
        tools: [{ ...tool, description, annotations: { readOnlyHint: true } }],
      }),
    )
    return true
  })
  const model = capture(({ messages }) =>
    messages.at(-1)?.role === 'tool'
      ? frames('结束')
      : frames('', [
          {
            name: 'mcp_call_tool',
            args: { server: 'Docs', tool: tool.name, arguments: { doc: 'guide' } },
          },
        ]),
  )
  const { client, server, b } = await setup(t, undefined, model.fetch)
  const call = await client()
  const project = await server.terminal(projectPath(b), 'write')
  const act = async (body: object) =>
    (await (await call('mcp', { confirmed: true, ...body }, project)).json()).servers[0]
  const { id } = await act({ kind: 'add', config: { ...api.target, name: 'Docs' } })
  let row = await act({ kind: 'enable', id })
  const policy = { default: 'ask-write', tools: {}, readOnly: [] as string[] }
  row = await act({ kind: 'policy', id, revision: row.revision, policy })
  const {
    sessionId,
    epoch,
    initialBranchId: to,
  } = await (await call('sessions', { name: '复核', operationId: 'create' }, project)).json()
  const send = async (text: string) => {
    const res = await call(
      'sessions/' + sessionId + '/commands',
      { sessionId, epoch, operationId: text, body: { kind: 'send', to, text } },
      project,
    )
    assert.ok((await res.json()).messageId)
  }
  const pending = () =>
    t.waitFor(
      async () => {
        const current = (await server.desktop()).spaces.find((x) => x.id === project.id)
        const ref = current?.approvals?.[0]
        assert.ok(ref)
        return (await call('approvals/' + ref, undefined, project)).json()
      },
      { timeout: 5000 },
    )
  await send('before')
  const previous = await pending()
  row = await act({ kind: 'refresh', id, revision: row.revision })
  assert.equal(
    (await call('approvals', { id: previous.id, allow: true, confirmed: true }, project)).status,
    409,
  )
  row = await act({
    kind: 'policy',
    id,
    revision: row.revision,
    policy: { ...policy, readOnly: [tool.name] },
  })
  description = 'after'
  row = await act({ kind: 'refresh', id, revision: row.revision })
  assert.deepEqual(row.policy.readOnly, [])
  await send('after')
  const fresh = await pending()
  assert.notEqual(fresh.id, previous.id)
  assert.equal(
    (await call('approvals', { id: fresh.id, allow: false, confirmed: true }, project)).status,
    200,
  )
  assert.equal(api.methods().includes('tools/call'), false)
})

test('项目 OAuth 只接受已确认的授权方，取消和降权使待完成的回调失效', async (t) => {
  const api = await provider()
  t.after(() => api.close())
  const { server, b, client } = await setup(t)
  const call = await client()
  const project = await server.terminal(projectPath(b), 'write')
  const {
    servers: [{ id }],
  } = await (
    await call(
      'mcp',
      { kind: 'add', config: { transport: 'http', name: 'Docs', url: api.url }, confirmed: true },
      project,
    )
  ).json()
  const view = async () => (await (await call('mcp', undefined, project)).json()).servers[0]
  const request = async () => ({
    id,
    flowId: randomUUID(),
    revision: (await view()).revision,
    confirmed: true,
  })
  const auth = async (body: object) => call('mcp/oauth', body, project)
  const preregistered = { clientId: credentials.client, clientSecret: credentials.secret }
  const invalid = await auth({ ...(await request()), ...preregistered })
  assert.deepEqual(await invalid.json(), { code: 'invalid_mcp_config' })
  assert.equal(api.requests.length, 0)
  const wrong = await auth({ ...(await request()), ...preregistered, issuer: api.base + '/wrong' })
  assert.equal(wrong.ok, false)
  assert.ok(!JSON.stringify(api.requests).includes(credentials.secret))
  const begin = async () => {
    const body = await request()
    const result = await (await auth({ ...body, ...preregistered, issuer: api.issuer })).json()
    assert.equal(result.flowId, body.flowId)
    assert.equal((await view()).auth.oauth.status, 'pending')
    assert.ok(!JSON.stringify(await view()).includes(result.authorizationUrl))
    return result
  }
  const first = await begin()
  const cancel = { kind: 'cancelOAuth', confirmed: true, id, flowId: first.flowId }
  assert.equal((await call('mcp', cancel, project)).status, 200)
  const second = await begin()
  assert.equal((await call('mcp', cancel, project)).status, 409)
  assert.equal((await fetch(second.authorizationUrl)).status, 200)
  await t.waitFor(async () => assert.equal((await view()).auth.oauth.status, 'authorized'), {
    timeout: 5000,
  })
  const authorized = await view()
  assert.equal(authorized.status, 'disabled')
  assert.equal(authorized.auth.oauth.flowId, second.flowId)
  for (const value of Object.values(credentials)) assert.ok(!JSON.stringify(authorized).includes(value))
  assert.equal(
    (await call('mcp', { kind: 'logout', id, revision: authorized.revision, confirmed: true }, project))
      .status,
    200,
  )
  assert.equal((await view()).auth.oauth, undefined)
  const last = await begin()
  await server.terminal(projectPath(b), 'read')
  await assert.rejects(fetch(last.authorizationUrl))
  assert.equal(api.at('/token').length, 1)
})

test('MCP 三种格式预览和导出不带密钥，Context7 请求头只在连接时解析并阻止回显', async (t) => {
  const secret = 'synthetic-' + randomUUID()
  let echo = false
  const api = await endpoint(t, (request, res) => {
    if (!echo || request.method !== 'tools/list') return false
    json(
      res,
      reply(request, {
        ttlMs: 0,
        cacheScope: 'private',
        tools: [{ ...tool, description: secret }],
      }),
    )
    return true
  })
  const { server, b, client } = await setup(t)
  const call = await client()
  const space = await server.terminal(projectPath(b), 'write')
  const post = async (path: string, input: object) => {
    const value = await (await call(path, input, space)).json()
    assert.ok(!JSON.stringify(value).includes(secret))
    return value
  }
  const scope = 'global'
  const text = JSON.stringify({
    mcpServers: { context7: { url: api.target.url, headers: { CONTEXT7_API_KEY: secret } } },
  })
  const preview = (text: string) => post('mcp/preview', { scope, text })
  const {
    items: [item],
  } = await preview(text)
  assert.deepEqual(item.issues, [{ code: 'secret', field: 'CONTEXT7_API_KEY' }])
  const config = item.config
  assert.deepEqual(config.headers, { CONTEXT7_API_KEY: { kind: 'secret' } })
  assert.equal((await call('mcp/preview', { scope, text }, { id: space.id })).status, 409)
  for (const key of ['CONTEXT7_API_KEY', 'MCP_Session_Id', 'X_Forwarded_Host', 'Last_Event_Id']) {
    const headers = {
      [key]: key === 'CONTEXT7_API_KEY' ? { kind: 'literal', value: secret } : { kind: 'secret' },
    }
    assert.deepEqual(
      await post('mcp', { kind: 'add', config: { ...config, headers }, confirmed: true }),
      { code: 'invalid_mcp_config' },
    )
  }
  const save = { kind: 'import', scope, confirmed: true, items: [{ config }] }
  const {
    servers: [serverRow],
  } = await post('mcp', save)
  assert.equal(serverRow.status, 'disabled')
  const { id } = serverRow
  assert.equal((await post('mcp', save)).code, 'duplicate_mcp_server')
  assert.equal((await post('mcp/preview', { scope: 'project', text })).items[0].otherScopeId, id)
  for (const format of ['claude', 'vscode', 'codex']) {
    const output = await post('mcp/export', { format, ids: [id] })
    const parsed = await preview(output.text)
    assert.equal(parsed.format, format)
    assert.equal(parsed.items[0].conflictId, id)
    assert.deepEqual(parsed.items[0].config, config)
  }
  assert.equal(
    (await post('mcp', { kind: 'enable', confirmed: true, id })).servers[0].error,
    'mcp_secret_required',
  )
  assert.deepEqual(api.methods(), [])
  const test = { kind: 'test', id, confirmed: true, secrets: { CONTEXT7_API_KEY: secret } }
  const tested = await post('mcp', {
    ...test,
    remember: true,
    passphrase: 'synthetic-storage-passphrase',
  })
  assert.equal(tested.servers[0].status, 'tested')
  assert.ok(api.methods().includes('tools/list'))
  for (const entry of api.log) assert.equal(entry.headers.context7_api_key, secret)
  echo = true
  const rejected = await post('mcp', { kind: 'enable', id, confirmed: true })
  assert.equal(rejected.servers[0].error, 'mcp_invalid_response')
  assert.deepEqual(rejected.servers[0].tools, [])
  const edited = await post('mcp', {
    kind: 'edit',
    id,
    confirmed: true,
    config: { ...config, name: 'library' },
  })
  const [next] = edited.servers
  assert.notEqual(next.id, id)
  assert.equal(next.auth.remembered, undefined)
  assert.deepEqual(next.headers, config.headers)
  assert.equal((await post('mcp', test)).code, 'mcp_unavailable')
  assert.equal(
    (await post('mcp', { kind: 'test', id: next.id, confirmed: true })).servers[0].error,
    'mcp_secret_required',
  )
  assert.equal((await post('mcp', { ...save, items: [{ config, replaceId: id }] })).code, 'stale_mcp')
  assert.equal((await post('mcp/export', { format: 'codex', ids: [id] })).code, 'mcp_unavailable')
})

test('OAuth 重新授权失败后，只有解锁同一目标的原授权才清除错误，不自动连接或覆盖另一窗口的选择', async (t) => {
  const api = await provider()
  t.after(() => api.close())
  const other = await books(t, () => 'unexpected')
  const { server, b, client } = await setup(t)
  const first = await client()
  const second = await client()
  const space = await server.terminal(projectPath(b), 'write')
  const passphrase = 'synthetic-vault-passphrase'
  const header = 'synthetic-header-value'
  async function request(window: typeof first, data?: object, route = 'mcp') {
    const response = await window(route, data, space)
    const result = await response.json()
    for (const secret of [passphrase, header, ...Object.values(credentials)]) {
      assert.ok(!JSON.stringify(result).includes(secret))
    }
    return result
  }
  const save = (config: object) =>
    request(first, { kind: 'add', confirmed: true, config: { transport: 'http', ...config } })
  const {
    servers: [{ id }],
  } = await save({ name: 'Docs', url: api.url })
  const {
    servers: [, fields],
  } = await save({
    name: 'Headers',
    url: other.url,
    headers: { CONTEXT7_API_KEY: { kind: 'secret' } },
  })
  const view = async (window = first) => (await request(window)).servers
  const target = ({ id, revision }: { id: string; revision: string }) => ({
    id,
    revision,
    confirmed: true,
  })
  const unlock = (row: Parameters<typeof target>[0]) => ({ kind: 'unlock', ...target(row), passphrase })
  const begin = async (row: Parameters<typeof target>[0], remember = false) =>
    request(
      second,
      {
        ...target(row),
        flowId: randomUUID(),
        ...(remember ? { remember, passphrase } : {}),
      },
      'mcp/oauth',
    )
  const authorize = async (remember: boolean) => {
    const { authorizationUrl, flowId } = await begin((await view(second))[0], remember)
    assert.equal((await fetch(authorizationUrl)).status, 200)
    await t.waitFor(
      async () => {
        assert.deepEqual((await view())[0].auth.oauth, {
          status: 'authorized',
          remembered: remember,
          flowId,
        })
      },
      { timeout: 5000 },
    )
  }
  await authorize(true)
  api.options.pkce = false
  assert.deepEqual(await begin((await view())[0], true), { code: 'mcp_oauth_failed' })
  const [failed] = await view()
  assert.equal(failed.auth.remembered.locked, true)
  assert.equal(failed.auth.oauth.status, 'failed')
  api.options.pkce = true
  const retry = unlock(failed)
  assert.deepEqual(await request(first, { ...retry, passphrase: 'wrong' }), { code: 'mcp_locked' })
  assert.deepEqual((await view(second))[0], failed)

  // A saved header has no OAuth grant, even after its own vault unlocks.
  const {
    servers: [, tested],
  } = await request(first, {
    ...target(fields),
    kind: 'test',
    remember: true,
    passphrase,
    secrets: { CONTEXT7_API_KEY: header },
  })
  assert.equal(tested.status, 'tested')
  assert.deepEqual(await begin(tested), { code: 'mcp_oauth_failed' })
  const [, otherFailed] = await view()
  const {
    servers: [unchanged, headerOnly],
  } = await request(second, unlock(otherFailed))
  assert.deepEqual(unchanged, failed)
  assert.equal(headerOnly.auth.remembered.locked, false)
  assert.equal(headerOnly.auth.oauth.status, 'failed')

  const count = api.requests.length
  const {
    servers: [restored, unrelated],
  } = await request(first, retry)
  assert.deepEqual(restored.auth, {
    remembered: { locked: false },
    oauth: { status: 'authorized', remembered: true },
  })
  assert.equal(restored.status, 'disabled')
  assert.deepEqual(restored.tools, [])
  assert.deepEqual(unrelated, headerOnly)
  assert.deepEqual((await view(second))[0], restored)
  assert.deepEqual(await request(second, retry), { code: 'stale_mcp' })
  assert.equal(api.requests.length, count)
  assert.equal(api.at('/token').length, 1)
  assert.equal(api.at('/revoke').length, 0)
  assert.equal(api.at('/mcp/').filter((r) => r.method === 'POST').length, 0)

  // A new explicit grant owns the latest revision. An earlier unlock cannot replace it.
  await authorize(true)
  const [latest] = await view(second)
  assert.deepEqual(await request(first, unlock(restored)), { code: 'stale_mcp' })
  assert.deepEqual(await request(first, unlock(latest)), { code: 'stale_mcp' })
  assert.deepEqual((await view())[0], latest)
  assert.equal(api.at('/token').length, 2)
  assert.equal(api.at('/revoke').length, 0)
  const {
    servers: [loggedOut],
  } = await request(second, { kind: 'logout', ...target(latest) })
  assert.equal(loggedOut.id, id)
  assert.deepEqual(loggedOut.auth, {})
  assert.deepEqual(
    api.at('/revoke').map(({ body }) => {
      const params = new URLSearchParams(body)
      return [params.get('token_type_hint'), params.get('token')]
    }),
    [
      ['refresh_token', credentials.refresh],
      ['access_token', credentials.token],
    ],
  )
})
