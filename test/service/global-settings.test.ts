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
import { type TestContext, test } from 'node:test'
import { createWorkspaceOpener, openTrees } from '../../src/sdk/index.ts'
import { serve } from '../../src/server/http.ts'
import { managedProjects, projectPath } from '../../src/server/projects.ts'
import { fixture } from '../support/completions.ts'
import { books } from '../support/mcp.ts'

type Target = { grant?: string; id?: string }
async function setup(
  t: TestContext,
  mode: 'empty' | 'single' | 'sdk' | 'restricted',
  trusted = true,
  plugins: false | 'workbench' = false,
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'trees-global-')))
  const root = join(home, 'demo')
  mkdirSync(root)
  const options = {
    home,
    trusted,
    plugins,
    allowEffect: mode === 'restricted' ? () => false : undefined,
  }
  if (mode !== 'empty') {
    mkdirSync(join(root, '.trees'))
    writeFileSync(join(root, '.trees', 'settings.json'), JSON.stringify({ model: 'override' }))
    writeFileSync(join(root, 'AGENTS.md'), 'Private instructions')
  }
  const connections = (mode === 'empty' ? [] : ['fallback', 'override']).map((id) => ({
    ...fixture,
    id,
    model: id,
  }))
  const open = createWorkspaceOpener({ ...options, connections })
  const projects =
    mode === 'empty' || mode === 'single'
      ? await managedProjects(open, mode === 'empty' ? undefined : projectPath(root), 'write', {
          single: mode === 'single',
        })
      : undefined
  const server = projects
    ? await serve(projects.initial?.app, { projects })
    : await serve(await openTrees({ ...options, workspace: root, connections }))
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const { origin } = server
  async function client() {
    let token = ''
    const call = (path: string, body?: object, target?: Target, method = body ? 'POST' : 'GET') =>
      fetch(origin + '/v1/' + path, {
        method,
        headers: {
          origin,
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          ...(target?.grant !== undefined ? { 'x-trees-grant': target.grant } : {}),
          ...(target?.id !== undefined ? { 'x-trees-workspace': target.id } : {}),
        },
        body: JSON.stringify(body),
      })
    token = (await (await call('pair', { ticket: new URL(server.issue()).hash.slice(6) })).json()).token
    assert.ok(token)
    return call
  }
  return { home, root, server, client }
}

test('全局 MCP 在空工作台只能维护定义，打开项目后仍不读取项目配置或发起连接', async (t) => {
  const api = await books(t, () => 'unused')
  const { home, root, server, client } = await setup(t, 'empty')
  const call = await client()
  const empty = (await server.desktop()).global
  assert.ok(empty)
  assert.equal((await server.desktop()).firstRun, true)
  const initial = await call('global/mcp', undefined, empty)
  assert.equal(initial.status, 200)
  assert.deepEqual(await initial.json(), { servers: [] })
  assert.equal((await call('global/mcp')).status, 409)
  const scope = 'global'
  const config = { name: '共享', transport: 'http', url: api.url }
  const text = JSON.stringify({ mcpServers: { [config.name]: { type: 'http', url: api.url } } })
  const preview = await (await call('global/mcp/preview', { scope, text }, empty)).json()
  assert.deepEqual(preview.items[0].config, config)
  const save = { kind: 'import', scope, confirmed: true, items: [{ config }] }
  const saved = await (await call('global/mcp', save, empty)).json()
  const [{ id, revision }] = saved.servers
  assert.ok(id && revision)
  assert.deepEqual(saved.servers, [{ ...config, scope, id, revision, status: 'disabled', tools: [] }])
  assert.equal((await server.desktop()).firstRun, false)
  assert.ok(!existsSync(join(home, '.trees', 'sessions')))
  const project = await server.terminal(projectPath(root), 'write')
  const current = (await server.desktop()).global
  assert.ok(current)
  assert.equal((await call('global/mcp', undefined, empty)).status, 409)
  assert.equal((await call('global/mcp', undefined, project)).status, 409)
  assert.equal((await call('global/mcp', undefined, { ...current, id: project.id })).status, 409)
  assert.equal((await call('mcp', undefined, current)).status, 409)
  const add = { kind: 'add', config, confirmed: true }
  const local = await (await call('mcp', { ...add, otherScopeId: id }, project)).json()
  const privateId = local.servers[0].id
  assert.equal(local.servers[1].shadowedBy, privateId)
  assert.deepEqual(await (await call('global/mcp', undefined, current)).json(), saved)
  const again = await (await call('global/mcp/preview', { scope, text }, current)).json()
  assert.deepEqual(again.items[0], { ...preview.items[0], conflictId: id })
  const output = (ids: string[]) => call('global/mcp/export', { format: 'claude', ids }, current)
  assert.equal((await output([id, privateId])).status, 422)
  assert.deepEqual(JSON.parse((await (await output([id])).json()).text), JSON.parse(text))
  const change = (input: object) => call('global/mcp', input, current)
  const remove = { scope, id, revision, confirmed: true, kind: 'remove' }
  for (const invalid of [
    add,
    { ...add, scope: 'project' },
    { ...save, scope: 'project' },
    { ...add, scope, token: 'synthetic' },
    { ...remove, revision: undefined },
    { ...remove, scope: undefined },
    { ...remove, kind: 'edit', config, revision: undefined },
    { ...remove, kind: 'enable' },
    { ...remove, kind: 'test', token: 'synthetic' },
    { ...remove, kind: 'policy', policy: { default: 'allow', tools: {}, readOnly: [] } },
  ])
    assert.deepEqual(await (await change(invalid)).json(), { code: 'invalid_mcp_config' })
  assert.equal((await call('global/mcp/preview', { scope: 'project', text }, current)).status, 422)
  for (const route of ['oauth', 'content', 'cancel'])
    assert.equal(
      (await call('global/mcp/' + route, { id, revision, confirmed: true }, current)).status,
      404,
    )
  assert.equal((await change({ ...remove, id: privateId })).status, 422)
  assert.equal((await change({ ...remove, revision: 'stale' })).status, 409)
  assert.deepEqual(await (await call('global/mcp', undefined, current)).json(), saved)
  const next = await (await change({ ...remove, kind: 'edit', config })).json()
  const [edited] = next.servers
  assert.notEqual(edited.id, id)
  assert.notEqual(edited.revision, revision)
  assert.equal((await change(remove)).status, 422)
  assert.equal((await change({ ...save, items: [{ config, replaceId: id }] })).status, 409)
  assert.deepEqual(
    await (await change({ ...remove, id: edited.id, revision: edited.revision })).json(),
    { servers: [] },
  )
  const retained = await (await call('mcp', undefined, project)).json()
  assert.deepEqual(
    retained.servers.map((row: { id: string }) => row.id),
    [privateId],
  )
  assert.deepEqual(api.methods, [])
})

test('独立前台与 SDK 服务的全局模型忽略项目覆盖，设置变更在原项目和其他窗口立即可见', async (t) => {
  for (const mode of ['single', 'sdk'] as const) {
    const { root, server, client } = await setup(t, mode)
    const call = await client()
    const other = await client()
    const {
      spaces: [project],
      global,
    } = await server.desktop()
    assert.ok(global?.grant)
    assert.notEqual(project.grant, global.grant)
    assert.equal(global.scope, 'global')
    assert.deepEqual([global.model, global.source, global.explicitGlobal], ['fallback', 'global', false])
    assert.deepEqual([project.model, project.source], ['override', 'project'])
    assert.notEqual(project.version, global.version)
    for (const key of [
      'id',
      'root',
      'directory',
      'skills',
      'instructions',
      'access',
      'readOnly',
      'allowShell',
    ])
      assert.equal(Object.hasOwn(global, key), false)
    const version = global.version
    const invalid = { model: null, source: 'project', version }
    assert.equal((await call('global/default', invalid, global, 'PUT')).status, 404)
    for (const route of ['sessions', 'mcp', 'browse', 'workspaces', 'desktop']) {
      assert.equal(
        (await call('global/' + route, undefined, global)).status,
        route === 'mcp' ? 200 : 404,
      )
      assert.equal((await call(route, undefined, global)).status, 409)
    }
    const add = {
      kind: 'add',
      scope: 'global',
      confirmed: true,
      config: {
        name: 'shared',
        transport: 'http',
        url: 'https://example.org/mcp',
      },
    }
    assert.equal((await call('mcp', add, { ...global, id: project.id })).status, 409)
    assert.equal((await call('global/mcp', add, global)).status, 200)
    assert.equal((await (await other('mcp', undefined, project)).json()).servers[0].scope, 'global')
    const save = { model: 'fallback', source: 'global', version }
    const changed = await (await call('global/default', save, global, 'PUT')).json()
    assert.equal(changed.explicitGlobal, true)
    assert.equal(changed.source, 'global')
    assert.equal((await other('global/default', save, global, 'PUT')).status, 409)
    const language = { value: 'en', revision: 0 }
    assert.equal((await call('global/language', language, global, 'PUT')).status, 200)
    const current = await (await other('desktop')).json()
    assert.deepEqual(current.global.language, { value: 'en', revision: 1 })
    const [space] = current.spaces
    assert.deepEqual([space.source, space.model, space.globalModel], ['project', 'override', 'fallback'])
    assert.deepEqual(JSON.parse(readFileSync(join(root, '.trees', 'settings.json'), 'utf8')), {
      model: 'override',
    })
    const follow = { model: null, source: 'project', version: space.version }
    const result = await (await other('default', follow, space, 'PUT')).json()
    assert.deepEqual([result.model, result.source], ['fallback', 'global'])
    assert.equal((await server.desktop()).global?.version, current.global.version)
    const connection = { ...fixture, id: 'new', model: 'extra', confirmed: true }
    assert.equal((await call('global/connections', connection, global)).status, 200)
    assert.ok((await server.desktop()).spaces[0].connections.some((c) => c.id === 'new' && c.available))
  }
})

test('全局只读取本数据目录的既有定义，隔离旧明文凭据，修复前不改写文件', async (t) => {
  const { home, server, client } = await setup(t, 'empty')
  const isolated = await setup(t, 'empty')
  const call = await client()
  const other = await isolated.client()
  const file = join(home, '.trees', 'mcp-global.json')
  const id = randomUUID()
  const unsafe = {
    name: 'legacy',
    transport: 'stdio',
    command: 'private',
    args: ['--token', 'synthetic'],
  }
  const original = JSON.stringify([{ id, config: unsafe }])
  writeFileSync(file, original)
  const { global } = await server.desktop()
  const separate = (await isolated.server.desktop()).global
  assert.ok(global && separate)
  const view = await (await call('global/mcp', undefined, global)).json()
  const [row] = view.servers
  assert.ok(row.revision)
  assert.deepEqual(row, {
    id,
    revision: row.revision,
    name: 'legacy',
    scope: 'global',
    transport: 'stdio',
    command: '',
    args: [],
    invalidDefinition: true,
    status: 'disabled',
    tools: [],
  })
  assert.equal((await other('global/mcp', undefined, global)).status, 409)
  assert.deepEqual(await (await other('global/mcp', undefined, separate)).json(), { servers: [] })
  const attemptedExport = await call('global/mcp/export', { ids: [id], format: 'codex' }, global)
  assert.deepEqual(await attemptedExport.json(), { code: 'invalid_mcp_config' })
  assert.equal(readFileSync(file, 'utf8'), original)
  const config = { name: 'legacy', transport: 'http', url: 'https://example.org/mcp' }
  const edit = { kind: 'edit', scope: 'global', id, revision: row.revision, confirmed: true, config }
  const changed = await (await call('global/mcp', edit, global)).json()
  const [fixed] = changed.servers
  assert.notEqual(fixed.id, id)
  assert.equal(fixed.status, 'disabled')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), [{ id: fixed.id, config }])
  assert.deepEqual(await (await other('global/mcp', undefined, separate)).json(), { servers: [] })
  assert.equal(existsSync(join(isolated.home, '.trees', 'mcp-global.json')), false)
})

test('受限 SDK 不获得 MCP 权限，未信任项目不签发全局授权', async (t) => {
  for (const mode of ['sdk', 'single', 'restricted'] as const) {
    const trusted = mode === 'restricted'
    const { home, server, client } = await setup(t, mode, trusted)
    const call = await client()
    const {
      global,
      spaces: [project],
    } = await server.desktop()
    const desktop = await (await call('desktop')).json()
    assert.equal(desktop.spaces[0].id, project.id)
    assert.equal(Object.hasOwn(desktop, 'global'), trusted)
    if (trusted) assert.ok(global)
    else {
      assert.equal(global, undefined)
      assert.equal(server.app?.openSettings, undefined)
      assert.equal((await call('global/presets', undefined, project)).status, 409)
      for (const path of ['language', 'appearance'])
        assert.equal((await call(path, undefined, project)).status, 403)
    }
    assert.deepEqual(await (await call('mcp', undefined, project)).json(), {
      code: trusted ? 'read_only' : 'untrusted_workspace',
    })
    const add = {
      kind: 'add',
      confirmed: true,
      scope: 'global',
      config: {
        transport: 'http',
        name: 'example',
        url: 'https://example.org/mcp',
      },
    }
    assert.deepEqual(await (await call('global/mcp', add, global)).json(), {
      code: trusted ? 'read_only' : 'stale_grant',
    })
    assert.equal(existsSync(join(home, '.trees', 'mcp-global.json')), false)
  }
})

test('保存全局本地命令需要确认且不执行，项目侧只读和命令权限分别校验，重开拒绝旧授权', async (t) => {
  const { home, root, server, client } = await setup(t, 'empty')
  const call = await client()
  const other = await client()
  const marker = join(home, 'unexpected.txt')
  const config = {
    name: 'local',
    transport: 'stdio',
    command: process.execPath,
    args: ['-e', "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ",'started')"],
  }
  const add = { kind: 'add', scope: 'global', config, confirmed: true }
  const { global } = await server.desktop()
  assert.ok(global)
  for (const invalid of [
    { ...add, confirmed: false },
    { ...add, config: { ...config, args: ['--token', 'synthetic'] } },
    { ...add, config: { ...config, env: { API_KEY: { kind: 'literal', value: 'synthetic' } } } },
  ])
    assert.deepEqual(await (await call('global/mcp', invalid, global)).json(), {
      code: 'invalid_mcp_config',
    })
  const saved = await (await call('global/mcp', add, global)).json()
  const [local] = saved.servers
  assert.equal(local.status, 'disabled')
  assert.deepEqual(JSON.parse(readFileSync(join(home, '.trees', 'mcp-global.json'), 'utf8')), [
    { id: local.id, config },
  ])
  const locked = await server.terminal(projectPath(root), 'locked')
  const start = { kind: 'enable', id: local.id, confirmed: true }
  assert.deepEqual(await (await call('mcp', start, locked)).json(), { code: 'read_only' })
  const write = await server.terminal(projectPath(root), 'write')
  const written = await (
    await call('mcp', { kind: 'add', config, otherScopeId: local.id, confirmed: true }, write)
  ).json()
  const projectLocal = written.servers?.find(
    (row: { scope?: string; name: string }) => row.scope === 'project' && row.name === 'local',
  )
  assert.ok(projectLocal)
  assert.equal(projectLocal.status, 'disabled')
  for (const kind of ['enable', 'test'])
    assert.deepEqual(
      await (await call('mcp', { kind, id: projectLocal.id, confirmed: true }, write)).json(),
      { code: 'shell_disabled' },
    )
  assert.equal((await other('workspaces/close', { confirmed: true }, write)).status, 200)
  const reopened = await server.terminal(projectPath(root), 'trusted')
  assert.equal(reopened.id, write.id)
  assert.notEqual(reopened.grant, write.grant)
  assert.equal((await call('mcp', start, write)).status, 409)
  const old = { kind: 'add', config: { ...config, name: 'late' }, confirmed: true }
  assert.equal((await call('mcp', old, write)).status, 409)
  const now = await (await other('mcp', undefined, reopened)).json()
  assert.equal(now.servers.length, 2)
  assert.equal(
    now.servers.find((row: { scope?: string }) => row.scope === 'project')?.status,
    'disabled',
  )
  assert.equal(
    now.servers.find((row: { scope?: string }) => row.scope === 'global')?.shadowedBy,
    projectLocal.id,
  )
  assert.equal(existsSync(marker), false)
})

test('旧客户端配对后可用成对空请求头枚举目录，不能借此读写默认项目或修改全局设置', async (t) => {
  const { root, server, client } = await setup(t, 'single')
  const project = await server.terminal(projectPath(root), 'locked')
  const empty = { id: '', grant: '' }
  const unpaired = await fetch(server.origin + '/v1/workspaces', {
    headers: { 'x-trees-workspace': '', 'x-trees-grant': '' },
  })
  assert.equal(unpaired.status, 403)
  const call = await client()
  const listing = await call('workspaces', undefined, empty)
  assert.equal(listing.status, 200)
  const rows = await listing.json()
  assert.equal(rows.length, 1)
  const [space] = rows
  assert.equal(space.id, project.id)
  assert.equal(space.grant, project.grant)
  assert.equal(space.root, realpathSync.native(root))
  assert.equal(space.readOnly, true)
  assert.equal(space.allowShell, false)
  assert.equal(space.canOpen, false)
  for (const invalid of [
    { grant: '' },
    { id: space.id, grant: '' },
    { id: '', grant: space.grant },
    { id: space.id, grant: randomUUID() },
  ])
    assert.equal((await call('workspaces', undefined, invalid)).status, 409)
  const create = { name: '本机试用', operationId: 'new' }
  for (const target of [empty, { id: space.id, grant: '' }]) {
    for (const path of ['browse', 'sessions', 'mcp', 'global/mcp'])
      assert.equal((await call(path, undefined, target)).status, 409)
    assert.equal((await call('sessions', create, target)).status, 409)
    assert.equal(
      (await call('global/language', { value: 'en', revision: 0 }, target, 'PUT')).status,
      409,
    )
  }
  assert.equal((await server.desktop()).global?.language.revision, 0)
  assert.deepEqual((await (await call('sessions', undefined, space)).json()).items, [])
  const saved = await (await call('sessions', create, space)).json()
  assert.ok(saved.sessionId)
  assert.equal((await (await call('sessions', undefined, space)).json()).items[0].id, saved.sessionId)

  // Opening a new project is checked separately from writes to an existing one.
  const desktop = await setup(t, 'empty')
  const open = await desktop.client()
  const add = { ...projectPath(desktop.root), trust: 'remember', confirmed: true }
  assert.equal((await open('workspaces', add, empty)).status, 409)
  assert.deepEqual((await desktop.server.desktop()).spaces, [])
  assert.equal((await open('workspaces', add)).status, 200)
})

test('插件共享库不执行入口，项目授权和旧动作随实际目录及权限隔离', async (t) => {
  const { home, root, server, client } = await setup(t, 'empty', true, 'workbench')
  const call = await client()
  const other = join(home, 'other', 'demo')
  mkdirSync(other, { recursive: true })
  const events = join(home, 'events')
  const source = join(home, 'example.mjs')
  writeFileSync(
    source,
    `import {appendFileSync} from 'node:fs'
export default function(trees) {
  const log = line => appendFileSync(${JSON.stringify(events)}, line+'\\n')
  log('start')
  trees.registerView({id:'page',slot:'project',title:'Page',card:{text:'one project'},
    actions:{check:async (_,ctx)=>await ctx.confirm('Keep','Question')?'yes':'no'}})
  return ()=>log('stop')
}`,
  )
  const global = (await server.desktop()).global
  assert.ok(global)
  const initial = await (await call('global/plugins', undefined, global)).json()
  assert.deepEqual(initial.packages, [])
  const save = { kind: 'import', scope: 'global', source, revision: initial.revision, confirmed: true }
  assert.equal((await call('global/plugins', save)).status, 409)
  assert.equal((await call('global/plugins', { ...save, scope: 'project' }, global)).status, 422)
  const shared = await (await call('global/plugins', save, global)).json()
  const [
    {
      id,
      versions: [{ version }],
    },
  ] = shared.packages
  assert.ok(id && version)
  assert.ok(!existsSync(events))
  const first = await server.terminal(projectPath(root), 'write')
  const limited = await (await call('plugins', undefined, first)).json()
  assert.equal(limited.allowed, false)
  const enable = { kind: 'enable', scope: 'project', id, version, confirmed: true }
  assert.equal((await call('plugins', { ...enable, revision: limited.revision }, first)).status, 422)
  const active = await server.terminal(projectPath(root), 'trusted')
  const { revision } = await (await call('plugins', undefined, active)).json()
  assert.ok(!existsSync(events))
  const { bindings } = await (await call('plugins', { ...enable, revision }, active)).json()
  const [{ instance }] = bindings
  assert.ok(instance)
  const second = await server.terminal(projectPath(other), 'trusted')
  assert.equal(readFileSync(events, 'utf8'), 'start\n')
  assert.equal((await call('plugins', undefined, (await server.desktop()).global)).status, 409)
  assert.equal((await call('global/plugins', undefined, active)).status, 409)
  const views = async (t: Target) => (await (await call('plugins/views', {}, t)).json()).plugins
  assert.equal((await views(active))[0].views[0].card.text, 'one project')
  assert.deepEqual(await views(second), [])
  const asset = { instance, path: 'plugin.mjs' }
  assert.equal((await call('plugins/asset', asset, active)).status, 200)
  assert.equal((await call('plugins/asset', asset, second)).status, 409)
  const request = { pluginId: id, instance, requestId: randomUUID() }
  const check = { ...request, kind: 'action', view: 'page', action: 'check' }
  const prompt = await (await call('plugins/action', check, active)).json()
  assert.equal(prompt.request.kind, 'confirm')
  assert.equal((await call('plugins/action', check, second)).status, 409)
  const downgraded = await server.terminal(projectPath(root), 'write')
  assert.equal((await call('plugins/views', {}, active)).status, 409)
  assert.deepEqual(await views(downgraded), [])
  const reply = { ...request, kind: 'reply', token: prompt.token, value: true }
  assert.equal((await call('plugins/action', reply, downgraded)).status, 409)
  assert.equal(readFileSync(events, 'utf8'), 'start\nstop\n')
})
