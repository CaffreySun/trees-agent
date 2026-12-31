import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { translate } from '../../src/i18n/index.ts'
import { type App, openTrees } from '../../src/sdk/index.ts'
import { capture, fixture, frames } from '../support/completions.ts'
import { books } from '../support/mcp.ts'
import { endpoint, json, type Request, reply, tool } from '../support/mcp-client-server.ts'

const name = '文档库'
const read = (id: string, server = name) => ({
  name: 'mcp_call_tool',
  args: { server, tool: 'read', arguments: { id } },
})
function setup(t: TestContext, reply: Parameters<typeof capture>[0]) {
  const home = mkdtempSync(join(tmpdir(), 'trees-mcp-app-'))
  const workspace = join(home, '示例 A')
  const dataDir = join(home, 'data')
  mkdirSync(workspace)
  const provider = capture(reply)
  const apps: App[] = []
  t.after(async () => {
    for (const app of apps) await app.close()
    rmSync(home, { recursive: true, force: true })
  })
  async function open(path = workspace, allowShell = false) {
    const app = await openTrees({
      home,
      workspace: path,
      dataDir,
      trusted: true,
      allowShell,
      connections: [{ id: 'local', ...fixture }],
      fetch: provider.fetch,
    })
    apps.push(app)
    return app
  }
  return { home, workspace, dataDir, provider, open }
}
async function add(app: App, url: string, server = name) {
  const { servers } = await app.mcp.change({
    kind: 'add',
    confirmed: true,
    config: { transport: 'http', url, name: server },
  })
  const added = servers.find((s) => s.name === server)
  assert.equal(added?.status, 'disabled')
  assert.ok(added)
  return added.id
}
async function enable(app: App, id: string, token?: string) {
  const { servers } = await app.mcp.change({ kind: 'enable', id, token, confirmed: true })
  const service = servers.find((s) => s.id === id)
  assert.equal(service?.status, 'enabled', service?.error)
}
async function pending(t: TestContext, app: App, count = 1) {
  return t.waitFor(
    () => {
      const list = app.mcp.approvals.list()
      assert.equal(list.length, count)
      return list
    },
    { timeout: 6000, interval: 10 },
  )
}

test('同名 MCP 工具按服务区分，内置读取仍生效，凭据不进入模型、历史和项目配置', async (t) => {
  const token = 'books-' + randomUUID()
  const api = await books(t, ({ path }) => (path.endsWith('/B') ? 'beta-52' : 'alpha-27'), token)
  const { provider, open, dataDir, workspace } = setup(t, ({ messages }, index) => {
    const call = [
      { name: 'mcp_list_tools', args: {} },
      read('id'),
      read('id', '手册'),
      { name: 'read', args: { path: 'page.txt' } },
    ][index]
    if (call) return frames('', [{ ...call, id: 'call' + index }])
    const answers = messages
      .filter((m) => m.role === 'tool')
      .slice(-3)
      .map((m) => JSON.parse(m.content).text)
    return frames(answers.join(','))
  })
  writeFileSync(join(workspace, 'page.txt'), 'local-14')
  const app = await open()
  const a = await add(app, api.url)
  const b = await add(app, api.url + '/B', '手册')
  assert.deepEqual(api.methods, [])
  const session = await app.sessions.create({ name: '书单' })
  const branch = session.initialBranchId
  const before = await session.contextUsage(branch)
  const tested = await app.mcp.change({ kind: 'test', id: a, token, confirmed: true })
  assert.equal(tested.servers[0].status, 'tested')
  assert.equal(tested.servers[0].tools[0].name, 'read')
  assert.equal((await session.contextUsage(branch)).input, before.input)
  await enable(app, a, token)
  await enable(app, b, token)
  const after = await session.contextUsage(branch)
  assert.ok(after.input && before.input && after.input > before.input)
  assert.equal(api.methods.filter((x) => x === 'tools/list').length, 3)
  await session.send({ to: branch, text: '查询两个服务并读取本地文件' })
  for (const [index, server] of [name, '手册'].entries()) {
    const [request] = await pending(t, app)
    assert.equal(request.sessionId, session.id)
    assert.equal(request.branch, branch)
    assert.deepEqual(request.mcp, { server, tool: 'read' })
    assert.deepEqual(JSON.parse(request.command), { id: 'id' })
    assert.equal(api.calls.length, index)
    app.mcp.approvals.decide(request.id, true)
    assert.throws(() => app.mcp.approvals.decide(request.id, true), { code: 'stale_approval' })
  }
  await session.idle()
  const history = await session.history({ current: branch })
  assert.deepEqual(
    api.calls.map((x) => x.path),
    ['/mcp', '/mcp/B'],
  )
  const discovery = provider.packets[1].messages.at(-1)
  assert.ok(discovery)
  const catalog = JSON.parse(JSON.parse(discovery.content).text)
  assert.deepEqual(
    catalog.tools.map((x: { server: string }) => x.server),
    [name, '手册'],
  )
  assert.equal(catalog.tools[0].inputSchema.properties.id.type, 'string')
  assert.equal(history.at(-1)?.text, 'alpha-27,beta-52,local-14')
  assert.deepEqual(
    history.flatMap((x) => x.calls ?? []).map((x) => [x.name, x.state]),
    [
      ['mcp_list_tools', 'done'],
      ['mcp_call_tool', 'done'],
      ['mcp_call_tool', 'done'],
      ['read', 'done'],
    ],
  )
  const file = readdirSync(dataDir).find((x) => x.startsWith('mcp-'))
  assert.ok(file)
  const settings = readFileSync(join(dataDir, file), 'utf8')
  assert.ok(!JSON.stringify([history, provider.packets, app.mcp.view(), settings]).includes(token))
  assert.ok(!JSON.stringify(provider.packets).includes(api.url))
})

test('外部 MCP 错误与宿主未发送提示同文时，历史和模型仍能区分实际发送的请求', async (t) => {
  const errors = ['server.mcp.denied', 'server.mcp.invalid'].flatMap((key) => [
    translate('zh-CN', key),
    translate('en', key),
  ])
  const writes: string[] = []
  const api = await books(t, ({ args }) => {
    writes.push(String(args.id))
    return { error: errors[Number(args.id)] }
  })
  const { open, provider } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    assert.ok(last)
    if (last.role === 'tool') return frames('已核对')
    return frames('', [read(JSON.parse(last.content).text)])
  })
  const app = await open()
  await enable(app, await add(app, api.url))
  const session = await app.sessions.create({ name: '同文错误' })
  const branch = session.initialBranchId
  for (const [i, original] of errors.entries()) {
    await session.send({ to: branch, text: String(i) })
    const [request] = await pending(t, app)
    assert.equal(writes.length, i)
    assert.deepEqual(JSON.parse(request.command), { id: String(i) })
    app.mcp.approvals.decide(request.id, true)
    await session.idle()
    assert.equal(writes.length, i + 1)
    assert.equal(writes[i], String(i))
    const call = (await session.history({ current: branch })).flatMap((row) => row.calls ?? []).at(-1)
    assert.equal(call?.state, 'error')
    const last = provider.packets.at(-1)?.messages.at(-1)
    assert.equal(last?.role, 'tool')
    const receipt = JSON.parse(last.content)
    assert.deepEqual([receipt.state, receipt.text], ['error', call.text])
    assert.notEqual(call.text, original)
    assert.match(call.text ?? '', /^Trees 已发送执行请求.*MCP 服务.*核实外部操作结果/)
    assert.ok(call.text?.endsWith('\n' + original))
  }
})

test('工具清单按字节分页，拒绝无法放入一页的定义及能伪造审批显示的工具名', async (t) => {
  let tools = ['a', 'b'].map((name) => ({ ...tool, name, description: '界'.repeat(3000) }))
  const api = await endpoint(t, (r, res) => {
    if (r.method !== 'tools/list') return false
    json(res, reply(r, { ttlMs: 0, cacheScope: 'private', tools }))
    return true
  })
  const { open } = setup(t, (_, i) =>
    i < 2
      ? frames('', [{ name: 'mcp_list_tools', args: { server: name, cursor: i } }])
      : frames('已核对'),
  )
  const app = await open()
  const id = await add(app, api.target.url)
  await enable(app, id)
  const session = await app.sessions.create({ name: '工具清单' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: '列出工具' })
  await session.idle()
  const calls = (await session.history({ current: branch })).flatMap((row) => row.calls ?? [])
  assert.equal(calls.length, 2)
  for (const [i, call] of calls.entries()) {
    assert.equal(call.state, 'done')
    assert.ok(call.text && Buffer.byteLength(call.text) <= 16 * 1024)
    const page = JSON.parse(call.text)
    assert.equal(page.cursor, i === 0 ? 1 : undefined)
    assert.deepEqual(page.tools, [{ ...tools[i], server: name }])
  }
  await app.mcp.change({ kind: 'disable', confirmed: true, id })
  for (const entry of [
    { ...tool, description: '界'.repeat(6000) },
    { ...tool, name: 'read\u202eexe' },
  ]) {
    tools = [entry]
    const { servers } = await app.mcp.change({ kind: 'enable', confirmed: true, id })
    assert.equal(servers[0].status, 'failed')
    assert.deepEqual(servers[0].tools, [])
  }
  assert.equal(api.methods().includes('tools/call'), false)
})

test('配置被替换后，旧审批和连接不能执行，清单损坏不影响内置工具', async (t) => {
  const api = await books(t, () => 'unexpected')
  const { open, dataDir, workspace } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    assert.ok(last)
    if (last.role === 'tool') return frames('完成')
    return frames('', [
      JSON.parse(last.content).text === '本地'
        ? { name: 'read', args: { path: 'note.txt' } }
        : read('stale'),
    ])
  })
  const app = await open()
  const id = await add(app, api.url)
  await enable(app, id)
  const session = await app.sessions.create({ name: '拒绝旧配置' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: '外部' })
  const [request] = await pending(t, app)
  const file = readdirSync(dataDir).find((x) => x.startsWith('mcp-'))
  assert.ok(file)
  const path = join(dataDir, file)
  writeFileSync(path, '[]')
  app.mcp.approvals.decide(request.id, true)
  await session.idle()
  assert.deepEqual(api.calls, [])
  assert.deepEqual(app.mcp.approvals.list(), [])
  await assert.rejects(app.mcp.change({ kind: 'enable', id, confirmed: true }), {
    code: 'settings_changed',
  })
  await assert.rejects(add(app, api.url, '新服务'), { code: 'settings_changed' })
  assert.equal(readFileSync(path, 'utf8'), '[]')
  await app.close()
  writeFileSync(path, '{')
  writeFileSync(join(workspace, 'note.txt'), 'local-only')
  const reopened = await open()
  assert.throws(() => reopened.mcp.view(), { code: 'invalid_mcp_config' })
  const restored = await reopened.sessions.open(session.id)
  await restored.send({ to: branch, text: '本地' })
  await restored.idle()
  assert.equal(
    (await restored.history({ current: branch })).flatMap((x) => x.calls ?? []).at(-1)?.text,
    'local-only',
  )
})

test('审批刚通过即移除并同名重建，旧请求不发送，关闭应用撤销新审批', async (t) => {
  const api = await books(t, () => 'unexpected')
  const { open } = setup(t, ({ messages }) =>
    messages.at(-1)?.role === 'tool' ? frames('结束') : frames('', [read('X')]),
  )
  const app = await open()
  const first = await add(app, api.url)
  await enable(app, first)
  const session = await app.sessions.create({ name: '撤销' })
  const send = () => session.send({ to: session.initialBranchId, text: '查询' })
  await send()
  const [old] = await pending(t, app)
  app.mcp.approvals.decide(old.id, true)
  await app.mcp.change({ kind: 'remove', id: first, confirmed: true })
  const second = await add(app, api.url + '/new')
  assert.notEqual(first, second)
  await enable(app, second)
  await session.idle()
  await send()
  const [fresh] = await pending(t, app)
  assert.throws(() => app.mcp.approvals.decide(old.id, true), { code: 'stale_approval' })
  await app.close()
  assert.throws(() => app.mcp.approvals.decide(fresh.id, true), { code: 'stale_approval' })
  assert.deepEqual(api.calls, [])
  assert.deepEqual(app.mcp.approvals.list(), [])
  const reopened = await open()
  assert.equal(reopened.mcp.view().servers[0].status, 'disabled')
  assert.equal(api.methods.filter((x) => x === 'tools/list').length, 2)
})

test('stdio 测试和启用各建一条连接，进程退出撤销同服务的其他审批，不补发操作', async (t) => {
  const { home, workspace, open } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    assert.ok(last)
    if (last.role === 'tool') return frames('已核对')
    const doc = JSON.parse(last.content).text
    return frames('', [
      { name: 'mcp_call_tool', args: { server: name, tool: 'readDoc', arguments: { doc } } },
    ])
  })
  const log = join(home, 'stdio.log')
  const fixture = fileURLToPath(new URL('../support/mcp-client-server.ts', import.meta.url))
  const config = { name, transport: 'stdio', command: process.execPath, args: [fixture, log] }
  const app = await open(workspace, true)
  const {
    servers: [{ id }],
  } = await app.mcp.change({ kind: 'add', config, confirmed: true })
  const requests = (): Request[] =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x))
  const tested = await app.mcp.change({ kind: 'test', confirmed: true, id })
  assert.equal(tested.servers[0].status, 'tested')
  assert.deepEqual(
    requests().map((x) => x.method),
    ['server/discover', 'tools/list'],
  )
  await enable(app, id)
  const s = await app.sessions.create({ name: '本机资料' })
  const a = s.initialBranchId
  const b = (await s.fork({ from: { start: a } })).branchId
  await s.send({ to: a, text: 'normal' })
  app.mcp.approvals.decide((await pending(t, app))[0].id, true)
  await s.idle()
  assert.equal((await s.history({ current: a })).flatMap((row) => row.calls ?? [])[0].text, 'doc normal')
  await Promise.all([s.send({ to: a, text: 'exit' }), s.send({ to: b, text: 'never' })])
  const list = await pending(t, app, 2)
  const exit = list.find((x) => x.branch === a)
  const other = list.find((x) => x.branch === b)
  assert.ok(exit && other)
  app.mcp.approvals.decide(exit.id, true)
  await s.idle()
  assert.throws(() => app.mcp.approvals.decide(other.id, true), { code: 'stale_approval' })
  assert.equal(app.mcp.view().servers[0].error, 'mcp_disconnected')
  await enable(app, id)
  await app.close()
  assert.deepEqual(
    requests()
      .filter((x) => x.method === 'tools/call')
      .map((x) => x.params?.arguments?.doc),
    ['normal', 'exit'],
  )
  assert.equal(requests().filter((x) => x.method === 'tools/list').length, 3)
})

test('stdio 的相对工作目录按项目根目录解析，服务在对应目录中启动', async (t) => {
  const { home, workspace, open } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    assert.ok(last)
    if (last.role === 'tool') return frames('已核对')
    return frames('', [
      {
        name: 'mcp_call_tool',
        args: { server: name, tool: 'readDoc', arguments: { doc: 'env' } },
      },
    ])
  })
  const folder = join(workspace, '工具')
  mkdirSync(folder)
  const fixture = fileURLToPath(new URL('../support/mcp-client-server.ts', import.meta.url))
  const config = {
    name,
    transport: 'stdio' as const,
    command: process.execPath,
    args: [fixture, join(home, 'stdio.log')],
    cwd: './工具',
  }
  const app = await open(workspace, true)
  const {
    servers: [{ id }],
  } = await app.mcp.change({ kind: 'add', confirmed: true, config })
  await enable(app, id)
  const s = await app.sessions.create({ name: '相对目录' })
  const branch = s.initialBranchId
  await s.send({ to: branch, text: '检查目录' })
  app.mcp.approvals.decide((await pending(t, app))[0].id, true)
  await s.idle()
  const [call] = (await s.history({ current: branch })).flatMap((row) => row.calls ?? [])
  assert.equal(call.state, 'done')
  assert.equal(JSON.parse(call.text ?? '').cwd, realpathSync.native(folder))
})

test('未开命令和只读项目可保存、编辑、停用、删除定义，只拦截启动和外部操作', async (t) => {
  const { home, workspace, dataDir, provider, open } = setup(t, () => frames('从未调用'))
  const config = {
    name: '本地服务',
    transport: 'stdio' as const,
    command: process.execPath,
    args: ['-e', 'process.exit(0)'],
  }
  const write = await open(workspace, false)
  const added = await write.mcp.change({ kind: 'add', confirmed: true, config })
  const first = added.servers.find((row) => row.name === config.name)
  assert.ok(first)
  assert.equal(first.status, 'disabled')
  const edited = await write.mcp.change({
    kind: 'edit',
    id: first.id,
    confirmed: true,
    config: { ...config, args: ['-e', 'process.exit(1)'] },
  })
  const second = edited.servers.find((row) => row.name === config.name)
  assert.ok(second)
  assert.notEqual(second.id, first.id)
  assert.equal(second.status, 'disabled')
  for (const kind of ['test', 'enable'] as const)
    await assert.rejects(write.mcp.change({ kind, id: second.id, confirmed: true }), {
      code: 'shell_disabled',
    })
  const imported = await write.mcp.change({
    kind: 'import',
    scope: 'project',
    confirmed: true,
    items: [{ config: { ...config, name: '导入本地' } }],
  })
  assert.ok(imported.servers.some((row) => row.name === '导入本地' && row.status === 'disabled'))
  await write.close()

  const readOnly = await openTrees({
    home,
    workspace,
    dataDir,
    trusted: true,
    readOnly: true,
    connections: [{ id: 'local', ...fixture }],
    fetch: provider.fetch,
  })
  t.after(() => readOnly.close())
  const view = readOnly.mcp.view()
  assert.equal(view.servers.length, 2)
  const persisted = view.servers.find((row) => row.name === config.name)
  const importedRow = view.servers.find((row) => row.name === '导入本地')
  assert.ok(persisted && importedRow)
  const editInReadOnly = await readOnly.mcp.change({
    kind: 'edit',
    id: persisted.id,
    confirmed: true,
    config: { ...config, args: ['-e', 'process.exit(2)'] },
  })
  assert.equal(editInReadOnly.servers.find((row) => row.name === config.name)?.status, 'disabled')
  const disabled = await readOnly.mcp.change({ kind: 'disable', id: importedRow.id, confirmed: true })
  assert.ok(disabled.servers.some((row) => row.id === importedRow.id))
  const removed = await readOnly.mcp.change({ kind: 'remove', id: importedRow.id, confirmed: true })
  assert.equal(
    removed.servers.some((row) => row.id === importedRow.id),
    false,
  )
  const addedReadOnly = await readOnly.mcp.change({
    kind: 'add',
    confirmed: true,
    config: { name: '只读保存', transport: 'http', url: 'https://example.org/mcp' },
  })
  const remote = addedReadOnly.servers.find((row) => row.name === '只读保存')
  assert.ok(remote && remote.status === 'disabled')
  const current = addedReadOnly.servers.find((row) => row.name === config.name)
  assert.ok(current)
  for (const [kind, id] of [
    ['test', remote.id],
    ['enable', remote.id],
    ['test', current.id],
    ['enable', current.id],
  ] as const)
    await assert.rejects(readOnly.mcp.change({ kind, id, confirmed: true }), { code: 'read_only' })
  await assert.rejects(
    readOnly.mcp.change({ kind: 'refresh', id: remote.id, revision: remote.revision, confirmed: true }),
    { code: 'read_only' },
  )
  await assert.rejects(
    readOnly.mcp.change({
      kind: 'add',
      scope: 'global',
      confirmed: true,
      config: { name: '全局只读', transport: 'http', url: 'https://example.org/mcp' },
    }),
    { code: 'read_only' },
  )
  assert.equal(
    readOnly.mcp.view().servers.some((row) => row.name === '全局只读'),
    false,
  )
})

test('本地服务启动失败时记录退出原因和标准错误摘要', async (t) => {
  const { open, workspace } = setup(t, () => frames('从未调用'))
  const app = await open(workspace, true)
  t.after(() => app.close())
  const failing = join(workspace, 'fail.mjs')
  writeFileSync(
    failing,
    "process.stderr.write('synthetic startup failure\\nsecond line\\n'); process.exit(3)\n",
  )
  const {
    servers: [{ id }],
  } = await app.mcp.change({
    kind: 'add',
    confirmed: true,
    config: { name: '失败服务', transport: 'stdio', command: process.execPath, args: [failing] },
  })
  const failed = await app.mcp.change({ kind: 'enable', id, confirmed: true })
  const row = failed.servers.find((server) => server.id === id)
  assert.equal(row?.status, 'failed')
  assert.ok(['mcp_connection_failed', 'mcp_disconnected'].includes(row?.error ?? ''))
  assert.match(row?.errorDetail ?? '', /Process exited with code 3/)
  assert.match(row?.errorDetail ?? '', /synthetic startup failure[\s\S]*second line/)

  const missing = await app.mcp.change({
    kind: 'add',
    confirmed: true,
    config: {
      name: '缺少命令',
      transport: 'stdio',
      command: 'missing-trees-mcp-command',
      args: [],
    },
  })
  const missingRow = missing.servers.find((server) => server.name === '缺少命令')
  assert.ok(missingRow)
  const missingFailed = await app.mcp.change({
    kind: 'enable',
    id: missingRow.id,
    confirmed: true,
  })
  const report = missingFailed.servers.find((server) => server.id === missingRow.id)
  assert.equal(report?.status, 'failed')
  assert.equal(report?.error, 'mcp_connection_failed')
  assert.match(report?.errorDetail ?? '', /Command not found: missing-trees-mcp-command/)
})

test('发现时重复启用被拒绝，取消或关闭会断开探测并撤销连接', async (t) => {
  const waiting: ReturnType<typeof Promise.withResolvers<void>>[] = []
  const api = await endpoint(t, (request, response) => {
    if (request.method !== 'tools/list') return false
    const closed = Promise.withResolvers<void>()
    waiting.push(closed)
    response.once('close', () => closed.resolve())
    return true
  })
  const { open } = setup(t, () => frames('结束'))
  const app = await open()
  const id = await add(app, api.target.url)
  const start = { kind: 'enable', id, confirmed: true }
  const first = app.mcp.change(start)
  await t.waitFor(() => assert.equal(waiting.length, 1))
  assert.equal(app.mcp.view().servers[0].status, 'connecting')
  await assert.rejects(app.mcp.change(start), { code: 'mcp_busy' })
  await app.mcp.change({ kind: 'disable', confirmed: true, id })
  await waiting[0].promise
  assert.equal((await first).servers[0].status, 'disabled')
  const second = assert.rejects(app.mcp.change(start), { code: 'closed' })
  await t.waitFor(() => assert.equal(waiting.length, 2))
  await Promise.all([app.close(), second, waiting[1].promise])
  assert.deepEqual(api.methods(), ['server/discover', 'tools/list', 'server/discover', 'tools/list'])
})

test('两个分支使用相同的模型调用编号，B 先返回时两边的历史和模型输入仍各自独立', async (t) => {
  const release = Promise.withResolvers<void>()
  const answers = { A: randomUUID(), B: randomUUID() }
  const order: string[] = []
  const api = await books(t, async ({ args }) => {
    const id = args.id === 'A' ? 'A' : 'B'
    if (id === 'A') await release.promise
    order.push(id)
    return answers[id]
  })
  const { open, provider } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    assert.ok(last)
    if (last.role === 'tool') return frames('查询结果 ' + JSON.parse(last.content).text)
    return frames('', [{ ...read(JSON.parse(last.content).text), id: 'same-call' }])
  })
  const app = await open()
  await enable(app, await add(app, api.url))
  const s = await app.sessions.create({ name: '查两册' })
  const a = s.initialBranchId
  const b = (await s.fork({ from: { start: a } })).branchId
  try {
    await Promise.all([s.send({ to: a, text: 'A' }), s.send({ to: b, text: 'B' })])
    const requests = await pending(t, app, 2)
    for (const [index, branch] of [a, b].entries()) {
      const item = requests.find((x) => x.branch === branch)
      assert.ok(item)
      app.mcp.approvals.decide(item.id, true)
      await t.waitFor(() => assert.equal(api.calls.length, index + 1), { timeout: 5000, interval: 10 })
    }
    await t.waitFor(
      async () => assert.equal((await s.history({ current: b })).at(-1)?.text, '查询结果 ' + answers.B),
      { timeout: 5000 },
    )
    assert.deepEqual(order, ['B'])
    assert.ok(!JSON.stringify(await s.history({ current: a })).includes(answers.B))
  } finally {
    release.resolve()
  }
  await s.idle()
  assert.deepEqual(order, ['B', 'A'])
  for (const [branch, own, other] of [
    [a, answers.A, answers.B],
    [b, answers.B, answers.A],
  ]) {
    const history = await s.history({ current: branch })
    assert.equal(history.at(-1)?.text, '查询结果 ' + own)
    const calls = history.flatMap((x) => x.calls ?? [])
    assert.equal(calls.length, 1)
    assert.deepEqual([calls[0].name, calls[0].state, calls[0].text], ['mcp_call_tool', 'done', own])
    assert.deepEqual(calls[0].args, read(branch === a ? 'A' : 'B').args)
    const followup = provider.packets.filter((p) => JSON.stringify(p).includes(own))
    assert.equal(followup.length, 1)
    assert.ok(!JSON.stringify([history, followup]).includes(other))
  }
})

test('停用、拒绝、旧授权和替换项目目录都不能触发外部操作', async (t) => {
  const api = await books(t, () => 'should not execute')
  const { open, workspace, home, provider } = setup(t, ({ messages }) =>
    messages.at(-1)?.role === 'tool' ? frames('结束') : frames('', [read('X')]),
  )
  const app = await open()
  const id = await add(app, api.url)
  await enable(app, id)
  const s = await app.sessions.create({ name: '否决' })
  const branch = s.initialBranchId
  for (const deny of [true, false]) {
    await s.send({ to: branch, text: deny ? '拒绝' : '停用' })
    const [item] = await pending(t, app)
    if (deny) app.mcp.approvals.decide(item.id, false)
    else await app.mcp.change({ kind: 'disable', id, confirmed: true })
    await s.idle()
    assert.deepEqual(app.mcp.approvals.list(), [])
    assert.throws(() => app.mcp.approvals.decide(item.id, true), { code: 'stale_approval' })
    assert.deepEqual(api.calls, [])
  }
  const history = await s.history({ current: branch })
  const failed = history.flatMap((x) => x.calls ?? [])
  assert.deepEqual(
    failed.map((x) => x.state),
    ['error', 'error'],
  )
  assert.match(failed[0].text ?? '', /拒绝/)
  await s.send({ to: branch, text: '停用后再次请求' })
  await s.idle()
  assert.equal(
    provider.packets.at(-1)?.tools?.some((x) => x.function.name.startsWith('mcp_')),
    false,
  )
  const other = join(home, 'B')
  mkdirSync(other)
  const b = await open(other)
  assert.deepEqual(b.mcp.view().servers, [])
  await assert.rejects(b.mcp.change({ id, kind: 'enable', confirmed: true }), {
    code: 'mcp_unavailable',
  })
  await app.close()
  const restored = await open()
  assert.equal(restored.mcp.view().servers[0].status, 'disabled')
  await restored.close()
  renameSync(workspace, workspace + '-old')
  mkdirSync(workspace)
  assert.deepEqual((await open()).mcp.view().servers, [])
  assert.equal(api.methods.filter((x) => x === 'tools/list').length, 1)
  assert.deepEqual(api.calls, [])
})

test('外部服务已经执行但丢失回复时，其他分支可读文件，重连与重开均不重放', async (t) => {
  const writes: string[] = []
  const api = await books(t, ({ args }) => {
    writes.push(String(args.id))
    return args.id === 'first' ? 'saved-once' : undefined
  })
  const { open, workspace } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    assert.ok(last)
    if (last.role === 'tool') return frames('已核对回执')
    const text = JSON.parse(last.content).text
    if (text === 'local') return frames('', [{ name: 'read', args: { path: 'note.txt' } }])
    return frames('', [read(text)])
  })
  writeFileSync(join(workspace, 'note.txt'), 'local-still-works')
  const app = await open()
  const id = await add(app, api.url)
  await enable(app, id)
  const s = await app.sessions.create({ name: '中途断线' })
  const a = s.initialBranchId
  const b = (await s.fork({ from: { start: a } })).branchId
  for (const text of ['first', 'lost']) {
    await s.send({ to: a, text })
    app.mcp.approvals.decide((await pending(t, app))[0].id, true)
    await s.idle()
  }
  const calls = (await s.history({ current: a })).flatMap((x) => x.calls ?? [])
  assert.deepEqual(
    calls.map((c) => c.state),
    ['done', 'error'],
  )
  assert.match(calls[1].text ?? '', /核实外部操作结果/)
  assert.equal(app.mcp.view().servers[0].error, 'mcp_disconnected')
  assert.deepEqual(writes, ['first', 'lost'])
  await s.send({ to: b, text: 'local' })
  await s.idle()
  assert.equal(
    (await s.history({ current: b })).flatMap((x) => x.calls ?? [])[0].text,
    'local-still-works',
  )
  await app.mcp.change({ kind: 'disable', confirmed: true, id })
  await enable(app, id)
  await s.release()
  const same = await app.sessions.open(s.id)
  await same.idle()
  assert.deepEqual(app.mcp.approvals.list(), [])
  await app.close()
  const next = await open()
  const restored = await next.sessions.open(s.id)
  await enable(next, id)
  await restored.idle()
  // The SQLite JSON snapshot omits optional fields whose value is undefined.
  assert.deepEqual(
    (await restored.history({ current: a })).flatMap((x) => x.calls ?? []),
    JSON.parse(JSON.stringify(calls)),
  )
  assert.deepEqual(next.mcp.approvals.list(), [])
  assert.deepEqual(writes, ['first', 'lost'])
})

test('两个服务同时执行，停用一个不影响另一个，旧结果不能在重新启用后写入', async (t) => {
  const release = Promise.withResolvers<void>()
  const ongoing = Promise.withResolvers<void>()
  const api = await books(t, async ({ path }) => {
    if (path.endsWith('/B')) {
      await ongoing.promise
      return 'book-B'
    }
    await release.promise
    return 'cancelled-A'
  })
  const { open, provider } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    assert.ok(last)
    if (last.role === 'tool') return frames('完成')
    const target = JSON.parse(last.content).text
    return frames('', [read(target, target)])
  })
  const app = await open()
  const id = await add(app, api.url, 'A')
  await enable(app, id)
  await enable(app, await add(app, api.url + '/B', 'B'))
  const s = await app.sessions.create({ name: '并行' })
  const a = s.initialBranchId
  const b = (await s.fork({ from: { start: a } })).branchId
  try {
    await Promise.all([s.send({ to: a, text: 'A' }), s.send({ to: b, text: 'B' })])
    for (const item of await pending(t, app, 2)) app.mcp.approvals.decide(item.id, true)
    await t.waitFor(() => assert.equal(api.calls.length, 2), { timeout: 5000 })
    await app.mcp.change({ kind: 'disable', id, confirmed: true })
    await enable(app, id)
    ongoing.resolve()
    await s.idle()
    assert.deepEqual(
      api.replies.map((x) => x.args.id),
      ['B'],
    )
  } finally {
    ongoing.resolve()
    release.resolve()
  }
  await t.waitFor(() => assert.equal(api.replies.length, 2))
  const history = await s.history({ current: a })
  const failed = history.flatMap((row) => row.calls ?? [])[0]
  assert.equal(failed.state, 'error')
  assert.match(failed.text ?? '', /已取消/)
  assert.ok(!JSON.stringify([provider.packets, history]).includes('cancelled-A'))
  assert.equal((await s.history({ current: b })).flatMap((row) => row.calls ?? [])[0].text, 'book-B')
  assert.equal(api.calls.length, 2)
})

test('服务回显认证值照常作为工具结果，取消在途操作后迟到的结果不能覆盖新的调用', async (t) => {
  const token = 'only-for-transport-' + randomUUID()
  const release = Promise.withResolvers<void>()
  const api = await books(
    t,
    async ({ args }) => {
      if (args.id === 'echo') return 'echo ' + token
      if (args.id === 'late') await release.promise
      return 'result:' + args.id
    },
    token,
  )
  const { open, provider } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    assert.ok(last)
    if (last.role === 'tool') return frames('已查看')
    return frames('', [read(JSON.parse(last.content).text)])
  })
  const app = await open()
  const id = await add(app, api.url)
  await enable(app, id, token)
  const s = await app.sessions.create({ name: '回显与取消' })
  const branch = s.initialBranchId
  async function allow(text: string) {
    await s.send({ to: branch, text })
    const [request] = await pending(t, app)
    assert.ok(!JSON.stringify(request).includes(token))
    app.mcp.approvals.decide(request.id, true)
  }
  await allow('echo')
  await s.idle()
  try {
    await allow('late')
    await t.waitFor(() => assert.equal(api.calls.length, 2), { timeout: 5000 })
    await s.control({ kind: 'stop', branch, guard: await s.guard(branch, 'stop') })
    await s.idle()
    await s.send({ to: branch, text: 'fresh' })
    assert.deepEqual(app.mcp.approvals.list(), [])
    await s.control({ kind: 'drain', branch, guard: await s.guard(branch, 'drain') })
    const [fresh] = await pending(t, app)
    assert.deepEqual(JSON.parse(fresh.command), { id: 'fresh' })
    app.mcp.approvals.decide(fresh.id, true)
    await s.idle()
  } finally {
    release.resolve()
  }
  await t.waitFor(() => assert.equal(api.replies.length, 3))
  assert.deepEqual(
    api.replies.map((x) => x.args.id),
    ['echo', 'fresh', 'late'],
  )
  const records = await s.history({ current: branch })
  const calls = records.flatMap((x) => x.calls ?? [])
  assert.equal(calls[0].state, 'done')
  assert.match(calls[0].text ?? '', /echo only-for-transport-/)
  assert.equal(calls[1].state, 'unknown')
  assert.equal(calls[2].text, 'result:fresh')
  assert.deepEqual(
    api.calls.map((x) => x.args.id),
    ['echo', 'late', 'fresh'],
  )
  const visible = JSON.stringify([records, provider.packets, app.mcp.view()])
  assert.ok(visible.includes('echo ' + token))
  assert.ok(!visible.includes('result:late'))
  await app.close()
})

test('全局服务只共享定义，编辑撤销跨项目审批和旧授权，保留未改服务', async (t) => {
  const api = await books(t, ({ args }) => String(args.id))
  const { home, open } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    return last?.role === 'tool'
      ? frames('完成')
      : frames('', [read('A', JSON.parse(last?.content ?? '{}').text)])
  })
  const other = join(home, '乙')
  mkdirSync(other)
  const a = await open(),
    b = await open(other)
  const config = { name, transport: 'http', url: api.url }
  const {
    servers: [shared],
  } = await a.mcp.change({ kind: 'add', confirmed: true, scope: 'global', config })
  const local = await add(b, api.url + '/other', '手册')
  await enable(a, shared.id)
  assert.equal(b.mcp.view().servers.find((x) => x.id === shared.id)?.status, 'disabled')
  await enable(b, shared.id)
  await enable(b, local)
  const s = await b.sessions.create({ name: '审批' })
  const branch = s.initialBranchId
  await s.send({ to: branch, text: name })
  const [old] = await pending(t, b)
  const changed = await a.mcp.change({
    kind: 'edit',
    confirmed: true,
    id: shared.id,
    config: { ...config, url: api.url + '/new' },
  })
  const fresh = changed.servers[0]
  assert.notEqual(fresh.id, shared.id)
  assert.deepEqual(b.mcp.approvals.list(), [])
  assert.throws(() => b.mcp.approvals.decide(old.id, true), { code: 'stale_approval' })
  await s.idle()
  assert.equal(api.calls.length, 0)
  assert.deepEqual(
    b.mcp.view().servers.map((x) => [x.id, x.status]),
    [
      [local, 'enabled'],
      [fresh.id, 'disabled'],
    ],
  )
  await s.send({ to: branch, text: '手册' })
  b.mcp.approvals.decide((await pending(t, b))[0].id, true)
  await s.idle()
  assert.deepEqual(
    api.calls.map((x) => x.path),
    ['/mcp/other'],
  )
  const approved = (await s.history({ current: branch })).flatMap((x) => x.calls ?? []).at(-1)
  assert.equal(approved?.authorization?.decision, 'approved')
  assert.equal(approved?.authorization?.target, local)
})

test('从全局设置编辑和删除定义会停止各项目旧审批，清除已关闭项目的凭据且不沿用许可', async (t) => {
  const token = 'private-' + randomUUID()
  const api = await books(t, () => 'unexpected', token)
  const { home, dataDir, open } = setup(t, ({ messages }) =>
    messages.at(-1)?.role === 'tool' ? frames('完成') : frames('', [read('A')]),
  )
  const other = join(home, '乙')
  const inactive = join(home, '丙')
  mkdirSync(other)
  mkdirSync(inactive)
  const a = await open()
  const b = await open(other)
  const settings = await a.openSettings?.(() => {})
  assert.ok(settings)
  try {
    const global = settings.mcp
    const config = { name, transport: 'http', url: api.url }
    const scope = 'global'
    const create = { kind: 'add', confirmed: true, scope, config }
    await global.change(create)
    const local = await add(b, api.url + '/keep', '手册')
    await enable(b, local, token)
    const vault = join(dataDir, 'mcp-credentials')
    const keep = () => b.mcp.view().servers.find((x) => x.id === local)
    const before = keep()
    assert.equal(before?.status, 'enabled')
    for (const kind of ['edit', 'remove']) {
      const initial = global.view()
      const [{ id, revision }] = initial.servers
      const c = await open(inactive)
      for (const app of [a, b, c]) {
        const enabled = await app.mcp.change({
          kind: 'enable',
          id,
          confirmed: true,
          token,
          remember: true,
          passphrase: randomUUID(),
        })
        const row = enabled.servers.find((x) => x.id === id)
        assert.equal(row?.status, 'enabled')
        assert.equal(row.auth?.remembered?.locked, false)
        assert.notEqual(row.revision, revision)
        await app.mcp.change({
          kind: 'policy',
          id,
          confirmed: true,
          revision: row.revision,
          policy: { default: 'allow', tools: { read: 'ask' }, readOnly: [] },
        })
      }
      await c.close()
      assert.equal(readdirSync(vault).length, 3)
      const sessions = await Promise.all([a, a, b].map((app) => app.sessions.create({ name: '审批' })))
      for (const session of sessions) await session.send({ to: session.initialBranchId, text: name })
      const approvals = [
        [a, await pending(t, a, 2)],
        [b, await pending(t, b)],
      ] as const
      assert.deepEqual(global.view(), initial)
      assert.ok(!readFileSync(join(dataDir, 'mcp-global.json'), 'utf8').includes(token))
      const result = await global.change({
        kind,
        scope,
        id,
        revision,
        confirmed: true,
        ...(kind === 'edit' && { config }),
      })
      assert.equal(readdirSync(vault).length, 0)
      for (const [app, requests] of approvals) {
        assert.deepEqual(app.mcp.approvals.list(), [])
        for (const old of requests)
          assert.throws(() => app.mcp.approvals.decide(old.id, true), { code: 'stale_approval' })
        await assert.rejects(app.mcp.change({ kind: 'enable', id, confirmed: true, token }), {
          code: 'mcp_unavailable',
        })
      }
      await Promise.all(sessions.map((s) => s.idle()))
      assert.deepEqual(api.calls, [])
      assert.deepEqual(keep(), before)
      if (kind === 'remove') {
        assert.deepEqual(result.servers, [])
        await global.change(create)
      }
      const [fresh] = global.view().servers
      assert.notEqual(fresh.id, id)
      const reopened = await open(inactive)
      for (const app of [a, b, reopened]) {
        const row = app.mcp.view().servers.find((x) => x.id === fresh.id)
        assert.equal(row?.status, 'disabled')
        assert.equal(row.auth?.remembered, undefined)
        assert.deepEqual(row.policy, { default: 'ask', tools: {}, readOnly: [] })
      }
      await reopened.close()
    }
  } finally {
    settings.close()
  }
})

test('同名覆盖需核对另一作用域的 ID，移除覆盖不重启，导入遇到冲突整批不写', async (t) => {
  const api = await books(t, () => 'unexpected')
  const { open, home } = setup(t, () => frames('完成'))
  const a = await open()
  const other = join(home, '乙')
  mkdirSync(other)
  const b = await open(other)
  const config = { name: 'Café', transport: 'http', url: api.url }
  const {
    servers: [shared],
  } = await a.mcp.change({ kind: 'add', confirmed: true, config, scope: 'global' })
  const addLocal = { kind: 'add', confirmed: true, config: { ...config, name: 'CAFE\u0301' } }
  await assert.rejects(a.mcp.change(addLocal), { code: 'stale_mcp' })
  await enable(a, shared.id)
  await enable(b, shared.id)
  const {
    servers: [local, hidden],
  } = await a.mcp.change({ ...addLocal, otherScopeId: shared.id })
  assert.equal(local.overrides, shared.id)
  assert.equal(hidden.shadowedBy, local.id)
  assert.equal(hidden.status, 'disabled')
  assert.equal(b.mcp.view().servers[0].status, 'enabled')
  await assert.rejects(a.mcp.change({ kind: 'enable', confirmed: true, id: shared.id }), {
    code: 'mcp_unavailable',
  })
  const batch = {
    kind: 'import',
    confirmed: true,
    scope: 'project',
    items: [{ config: { ...config, name: 'Another' } }, { config, otherScopeId: shared.id }],
  }
  await assert.rejects(a.mcp.change(batch), { code: 'duplicate_mcp_server' })
  assert.equal(a.mcp.view().servers.length, 2)
  await assert.rejects(
    a.mcp.change({ ...batch, items: [{ config, replaceId: randomUUID(), otherScopeId: shared.id }] }),
    { code: 'stale_mcp' },
  )
  await assert.rejects(a.mcp.change({ ...batch, items: [{ config, policy: { default: 'allow' } }] }), {
    code: 'invalid_mcp_config',
  })
  const applied = await a.mcp.change({
    ...batch,
    items: [batch.items[0], { ...batch.items[1], replaceId: local.id }],
  })
  assert.equal(applied.servers.length, 3)
  assert.notEqual(applied.servers[0].id, local.id)
  await a.mcp.change({ kind: 'remove', confirmed: true, id: applied.servers[0].id })
  const visible = a.mcp.view().servers.find((x) => x.id === shared.id)
  assert.equal(visible?.shadowedBy, undefined)
  assert.equal(visible?.status, 'disabled')
  assert.equal(api.methods.length, 4)
})

test('策略按项目和工具核对，未知操作逐次询问，策略变更使排队批准失效并保留判定', async (t) => {
  const api = await books(t, ({ args }) => String(args.id))
  const { open } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    return last?.role === 'tool'
      ? frames('完成')
      : frames('', [read(JSON.parse(last?.content ?? '{}').text)])
  })
  const a = await open()
  const id = await add(a, api.url)
  await enable(a, id)
  const current = () => a.mcp.view().servers[0]
  const first = current().revision
  const set = (
    mode: string,
    tools: Record<string, string> = {},
    readOnly: string[] = [],
    revision = current().revision,
  ) =>
    a.mcp.change({
      kind: 'policy',
      id,
      revision,
      policy: { default: mode, tools, readOnly },
      confirmed: true,
    })
  const s = await a.sessions.create({ name: '授权' })
  const branch = s.initialBranchId
  const send = (text: string) => s.send({ to: branch, text })
  await set('allow')
  await assert.rejects(set('deny', {}, [], first), { code: 'stale_mcp' })
  await assert.rejects(set('allow', { unknown: 'allow' }), { code: 'stale_mcp' })
  await send('allow')
  await s.idle()
  await set('allow', { read: 'deny' })
  await send('deny')
  await s.idle()
  await set('ask-write')
  await send('unknown')
  const [old] = await pending(t, a)
  await set('ask-write', {}, ['read'])
  assert.throws(() => a.mcp.approvals.decide(old.id, true), { code: 'stale_approval' })
  await s.idle()
  await send('reviewed')
  await s.idle()
  await set('deny', { read: 'ask' })
  await send('refuse')
  a.mcp.approvals.decide((await pending(t, a))[0].id, false)
  await s.idle()
  assert.deepEqual(
    api.calls.map((x) => x.args.id),
    ['allow', 'reviewed'],
  )
  await a.close()
  const reopened = await open()
  const saved = await reopened.sessions.open(s.id)
  assert.deepEqual(
    (await saved.history({ current: branch }))
      .flatMap((row) => row.calls ?? [])
      .map((c) => [c.authorization?.policy, c.authorization?.decision]),
    [
      ['allow', 'automatic'],
      ['deny', 'denied'],
      ['ask-write', 'cancelled'],
      ['ask-write', 'automatic'],
      ['ask', 'denied'],
    ],
  )
  const [inactive] = reopened.mcp.view().servers
  assert.equal(inactive.status, 'disabled')
  assert.equal(inactive.policy?.default, 'deny')
})

test('按服务和关键词筛选后再分页，禁用工具不进入清单', async (t) => {
  const tools = ['hidden', 'a', 'b', 'unrelated'].map((name) => ({
    ...tool,
    name,
    description: name === 'unrelated' ? 'other' : 'Find Book ' + '界'.repeat(3000),
  }))
  const api = await endpoint(t, (r, res) => {
    if (r.method !== 'tools/list') return false
    json(res, reply(r, { ttlMs: 0, cacheScope: 'private', tools }))
    return true
  })
  const { open } = setup(t, (_, i) =>
    i < 2
      ? frames('', [{ name: 'mcp_list_tools', args: { server: name, query: '  bOoK ', cursor: i } }])
      : frames('完成'),
  )
  const a = await open()
  const id = await add(a, api.target.url)
  await enable(a, id)
  await enable(a, await add(a, api.target.url, '另一个'))
  await a.mcp.change({
    kind: 'policy',
    id,
    confirmed: true,
    revision: a.mcp.view().servers[0].revision,
    policy: { default: 'ask', tools: { hidden: 'deny' }, readOnly: [] },
  })
  const s = await a.sessions.create({ name: '关键词' })
  await s.send({ to: s.initialBranchId, text: 'search' })
  await s.idle()
  const results = (await s.history({ current: s.initialBranchId }))
    .flatMap((row) => row.calls ?? [])
    .map((c) => JSON.parse(c.text ?? '{}'))
  assert.deepEqual(
    results.map((x) => x.cursor),
    [1, undefined],
  )
  assert.deepEqual(
    results.flatMap((x) => x.tools.map((v: { server: string; name: string }) => [v.server, v.name])),
    [
      [name, 'a'],
      [name, 'b'],
    ],
  )
})

test('重开项目只恢复同一目标且定义未变的工具权限，新工具不能继承旧服务的允许', async (t) => {
  let tools = ['keep', 'replace', 'denied'].map((name) => ({ ...tool, name }))
  const api = await endpoint(t, (request, res) => {
    if (request.method !== 'tools/list') return false
    json(res, reply(request, { ttlMs: 0, cacheScope: 'private', tools }))
    return true
  })
  const { open, home } = setup(t, () => frames('done'))
  const a = await open()
  const {
    servers: [{ id }],
  } = await a.mcp.change({
    kind: 'add',
    scope: 'global',
    confirmed: true,
    config: { ...api.target, name },
  })
  await enable(a, id)
  const policy = {
    default: 'allow',
    tools: { replace: 'ask-write', denied: 'deny' },
    readOnly: ['replace'],
  }
  await a.mcp.change({
    id,
    kind: 'policy',
    confirmed: true,
    revision: a.mcp.view().servers[0].revision,
    policy,
  })
  await a.close()
  const other = join(home, '乙')
  mkdirSync(other)
  const b = await open(other)
  await enable(b, id)
  assert.equal(b.mcp.view().servers[0].policy?.default, 'ask')
  const next = await open()
  assert.equal(next.mcp.view().servers[0].status, 'disabled')
  await enable(next, id)
  assert.deepEqual(next.mcp.view().servers[0].policy, policy)
  await next.mcp.change({ id, kind: 'disable', confirmed: true })
  tools = [tools[0], { ...tools[1], description: 'changed' }, tools[2], { ...tool, name: 'additional' }]
  await enable(next, id)
  assert.deepEqual(next.mcp.view().servers[0].policy, {
    default: 'allow',
    tools: { replace: 'ask', denied: 'deny', additional: 'ask' },
    readOnly: [],
  })
  await next.mcp.change({ id, kind: 'disable', confirmed: true })
  const [keep] = tools
  tools[0] = { ...keep, description: 'changed during test' }
  const tested = await next.mcp.change({ id, kind: 'test', confirmed: true })
  assert.equal(tested.servers[0].policy?.tools.keep, 'ask')
  tools[0] = keep
  await enable(next, id)
  assert.equal(next.mcp.view().servers[0].policy?.tools.keep, 'ask')
  assert.equal(api.methods().includes('tools/call'), false)
})

test('从项目启用旧式 SSE 时首先初始化，断开后不补发已送达的外部操作', async (t) => {
  let stream: ServerResponse
  const log: string[] = []
  const writes: string[] = []
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      stream = res
      stream.writeHead(200, { 'content-type': 'text/event-stream' })
      stream.write('event: endpoint\ndata: /messages?session_id=synthetic-session\n\n')
      return
    }
    let body = ''
    for await (const part of req) body += part
    const rpc: Request = JSON.parse(body)
    log.push(rpc.method)
    const send = (data: Record<string, unknown>) =>
      stream.write('event: message\ndata: ' + JSON.stringify(reply(rpc, data, true)) + '\n\n')
    if (rpc.method === 'initialize')
      send({
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'books', version: '1' },
        capabilities: { tools: {} },
      })
    if (rpc.method === 'tools/list') send({ tools: [tool] })
    res.writeHead(202).end()
    if (rpc.method === 'tools/call') {
      const doc = String(rpc.params?.arguments?.doc)
      writes.push(doc)
      if (doc === 'lost') stream.end()
      else send({ content: [{ type: 'text', text: 'accepted' }] })
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = 'http://127.0.0.1:' + address.port + '/sse'
  const { open } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    if (last?.role === 'tool') return frames('结束')
    const doc = JSON.parse(last?.content ?? '{}').text
    return frames('', [
      { name: 'mcp_call_tool', args: { server: name, tool: tool.name, arguments: { doc } } },
    ])
  })
  const a = await open()
  const {
    servers: [{ id }],
  } = await a.mcp.change({
    kind: 'add',
    confirmed: true,
    config: { name, url, transport: 'http', legacySse: true },
  })
  await enable(a, id)
  assert.deepEqual(log, ['initialize', 'notifications/initialized', 'tools/list'])
  const s = await a.sessions.create({ name: '断线' })
  const branch = s.initialBranchId
  for (const text of ['first', 'lost']) {
    await s.send({ to: branch, text })
    a.mcp.approvals.decide((await pending(t, a))[0].id, true)
    await s.idle()
  }
  assert.equal(a.mcp.view().servers[0].status, 'failed')
  await enable(a, id)
  assert.deepEqual(writes, ['first', 'lost'])
  assert.equal(log.includes('server/discover'), false)
  const calls = (await s.history({ current: branch })).flatMap((x) => x.calls ?? [])
  assert.equal(calls[0].text, 'accepted')
  assert.equal(calls[1].state, 'error')
})

test('全局定义删除覆盖已关闭项目，停用、解锁与忘记只影响当前绑定', async (t) => {
  const token = 'private-' + randomUUID()
  const passphrase = 'unlock-' + randomUUID()
  const api = await books(t, () => 'unused', token)
  const { open, home, dataDir } = setup(t, () => frames('完成'))
  const a = await open()
  const other = join(home, '乙')
  mkdirSync(other)
  const b = await open(other)
  const config = { transport: 'http', url: api.url, name }
  const {
    servers: [{ id }],
  } = await a.mcp.change({ kind: 'add', config, scope: 'global', confirmed: true })
  const keep = await add(b, api.url + '/keep', '其他')
  const save = async (app: App, id: string) => {
    const saved = await app.mcp.change({
      kind: 'enable',
      id,
      confirmed: true,
      token,
      remember: true,
      passphrase,
    })
    assert.equal(saved.servers.find((x) => x.id === id)?.status, 'enabled')
    assert.ok(!JSON.stringify(saved).includes(token))
  }
  await save(a, id)
  assert.equal(b.mcp.view().servers[0].auth?.remembered, undefined)
  await save(b, id)
  await save(b, keep)
  const dir = join(dataDir, 'mcp-credentials')
  assert.equal(readdirSync(dir).length, 3)
  await b.close()
  await a.mcp.change({ kind: 'disable', id, confirmed: true })
  const locked = a.mcp.view().servers[0]
  assert.equal(locked.auth?.remembered?.locked, true)
  const unlock = { kind: 'unlock', id, confirmed: true, revision: locked.revision }
  await assert.rejects(a.mcp.change({ ...unlock, passphrase: 'wrong' }), { code: 'mcp_locked' })
  await a.mcp.change({ ...unlock, passphrase })
  await enable(a, id)
  const active = a.mcp.view().servers[0]
  await a.mcp.change({ kind: 'forget', id, confirmed: true, revision: active.revision })
  assert.equal(readdirSync(dir).length, 2)
  await a.mcp.change({ kind: 'remove', id, confirmed: true })
  assert.equal(readdirSync(dir).length, 1)
  const reopened = await open(other)
  const [retained] = reopened.mcp.view().servers
  assert.equal(retained.id, keep)
  await reopened.mcp.change({ ...unlock, id: keep, revision: retained.revision, passphrase })
  await enable(reopened, keep)
  assert.equal(api.calls.length, 0)
})

test('读取原版项目清单后逐项编辑，保留旧定义并向本地进程传递选定目录和环境', async (t) => {
  const api = await books(t, () => 'ok')
  const { open, workspace, dataDir, provider } = setup(t, (_message, i) =>
    i
      ? frames('完成')
      : frames('', [
          {
            name: 'mcp_call_tool',
            args: { server: 'local', tool: 'readDoc', arguments: { doc: 'env' } },
          },
        ]),
  )
  const first = await open()
  await add(first, api.url)
  await first.close()
  const filename = readdirSync(dataDir).find((file) => /^mcp-.*\.json$/.test(file))
  assert.ok(filename)
  const path = join(dataDir, filename)
  const old = { id: randomUUID(), config: { name, transport: 'http', url: api.url } }
  const script = fileURLToPath(new URL('../support/mcp-client-server.ts', import.meta.url))
  const local = {
    id: randomUUID(),
    config: {
      name: 'local',
      transport: 'stdio',
      command: process.execPath,
      args: [script, 'trace.json'],
    },
  }
  writeFileSync(path, JSON.stringify([old, local]))
  const a = await open(workspace, true)
  assert.deepEqual(
    a.mcp.view().servers.map((s) => [s.id, s.scope, s.status]),
    [
      [old.id, 'project', 'disabled'],
      [local.id, 'project', 'disabled'],
    ],
  )
  assert.deepEqual(api.methods, [])
  await enable(a, old.id)
  const variable = (value: string) => {
    const name = 'TREES_' + randomUUID().replaceAll('-', '')
    process.env[name] = value
    t.after(() => {
      delete process.env[name]
    })
    return { kind: 'env', name }
  }
  const env = {
    EXAMPLE_KEY: { kind: 'secret' },
    EXAMPLE_OPTION: { kind: 'literal', value: 'plain' },
    HEADLESS: variable('1'),
    LANG: variable('en'),
  }
  const {
    servers: [unchanged, updated],
  } = await a.mcp.change({
    kind: 'edit',
    id: local.id,
    confirmed: true,
    config: { ...local.config, cwd: workspace, env },
  })
  assert.equal(unchanged.id, old.id)
  assert.equal(unchanged.status, 'enabled')
  assert.notEqual(updated.id, local.id)
  // A secret matching the JSON-RPC version no longer blocks the discovery reply.
  const zero = await a.mcp.change({
    kind: 'test',
    id: updated.id,
    confirmed: true,
    secrets: { EXAMPLE_KEY: '0' },
  })
  assert.equal(zero.servers[1].status, 'tested')
  const secret = 'synthetic-' + randomUUID()
  process.env[env.HEADLESS.name] = '0'
  const tested = await a.mcp.change({
    kind: 'test',
    id: updated.id,
    confirmed: true,
    secrets: { EXAMPLE_KEY: secret },
  })
  assert.equal(tested.servers[1].status, 'tested')
  process.env[env.HEADLESS.name] = '1'
  const started = await a.mcp.change({
    kind: 'enable',
    id: updated.id,
    confirmed: true,
    secrets: { EXAMPLE_KEY: secret },
  })
  assert.equal(started.servers[1].status, 'enabled')
  const session = await a.sessions.create({ name: '环境' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: '查询' })
  const [ask] = await pending(t, a)
  a.mcp.approvals.decide(ask.id, true)
  await session.idle()
  const history = await session.history({ current: branch })
  const [call] = history.flatMap((row) => row.calls ?? [])
  assert.equal(call.state, 'done')
  assert.ok(call.text)
  const result = JSON.parse(call.text)
  assert.equal(result.cwd, realpathSync(workspace))
  for (const key of Object.keys(env)) assert.ok(result.keys.includes(key))
  assert.ok(!readFileSync(path, 'utf8').includes(secret))
  assert.ok(!JSON.stringify([started, history, provider.packets]).includes(secret))
})

test('仅破坏性提示或输出结构变化也撤销免询，其余工具照常执行', async (t) => {
  let changed = false
  const api = await endpoint(t, (request, res) => {
    if (request.method !== 'tools/list') return false
    const tools = [
      { ...tool, name: 'write', annotations: { destructiveHint: changed } },
      {
        ...tool,
        name: 'read',
        outputSchema: { type: 'object', properties: { x: { type: changed ? 'number' : 'string' } } },
      },
      tool,
    ]
    json(res, reply(request, { ttlMs: 0, cacheScope: 'private', tools }))
    return true
  })
  const { open } = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    if (last?.role === 'tool') return frames('完成')
    const selected = JSON.parse(last?.content ?? '{}').text
    return frames('', [
      { name: 'mcp_call_tool', args: { server: name, tool: selected, arguments: { doc: 'demo' } } },
    ])
  })
  const a = await open()
  const id = await add(a, api.target.url)
  await enable(a, id)
  const current = () => a.mcp.view().servers[0]
  await a.mcp.change({
    kind: 'policy',
    confirmed: true,
    id,
    revision: current().revision,
    policy: { default: 'allow', tools: { read: 'ask-write' }, readOnly: ['read'] },
  })
  changed = true
  await a.mcp.change({ kind: 'refresh', confirmed: true, id, revision: current().revision })
  assert.deepEqual(current().policy, {
    default: 'allow',
    tools: { write: 'ask', read: 'ask' },
    readOnly: [],
  })
  const session = await a.sessions.create({ name: '许可' })
  const branch = session.initialBranchId
  for (const selection of ['read', 'write', tool.name]) {
    await session.send({ to: branch, text: selection })
    if (selection !== tool.name) {
      const [ask] = await pending(t, a)
      assert.equal(ask.mcp?.tool, selection)
      a.mcp.approvals.decide(ask.id, false)
    }
    await session.idle()
  }
  const calls = api.log.filter(({ request }) => request.method === 'tools/call')
  assert.deepEqual(
    calls.map(({ request }) => request.params?.name),
    [tool.name],
  )
})

test('过期的 MCP 审批不能迟到批准，发起分支记录拒绝且服务零执行', async (t) => {
  const api = await books(t, () => 'unexpected')
  const { open } = setup(t, (_packet, index) => (index ? frames('完成') : frames('', [read('expire')])))
  const a = await open()
  await enable(a, await add(a, api.url))
  const session = await a.sessions.create({ name: '过期' })
  const branch = session.initialBranchId
  const ready = Promise.withResolvers<void>()
  const off = a.subscribe(() => {
    if (a.mcp.approvals.list().length) ready.resolve()
  })
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  try {
    await session.send({ to: branch, text: '发起调用' })
    await ready.promise
    const [request] = a.mcp.approvals.list()
    assert.deepEqual(request.mcp, { server: name, tool: 'read' })
    assert.equal(request.expires - now, 300_000)
    t.mock.timers.tick(299_999)
    assert.deepEqual(a.mcp.approvals.list(), [request])
    t.mock.timers.tick(1)
    assert.deepEqual(a.mcp.approvals.list(), [])
    assert.throws(() => a.mcp.approvals.decide(request.id, true), { code: 'stale_approval' })
  } finally {
    off()
    t.mock.timers.reset()
  }
  await session.idle()
  const [call] = (await session.history({ current: branch })).flatMap((row) => row.calls ?? [])
  assert.equal(call.authorization?.decision, 'denied')
  assert.equal(api.methods.includes('tools/call'), false)
})

test('隔离无效的旧 MCP 目标，其他定义照常使用，导入替换或重新填写后可用', async (t) => {
  const api = await books(t, () => 'unexpected')
  const { open, workspace, dataDir } = setup(t, () => frames('完成'))
  const first = await open()
  const safe = await add(first, api.url)
  await first.close()
  const filename = readdirSync(dataDir).find((file) => /^mcp-.*\.json$/.test(file))
  assert.ok(filename)
  const file = join(dataDir, filename)
  const secret = 'synthetic-' + randomUUID()
  const entries = [
    '--secret-access-key',
    '--private-key',
    '--secret-key',
    '--access-key',
    '--passwd',
  ].map((flag, index) => ({
    id: randomUUID(),
    config: {
      name: 'old-' + index,
      transport: 'stdio',
      command: './old-private-path',
      args: [flag, secret],
    },
  }))
  const remote = {
    id: randomUUID(),
    config: { name: 'A/B ' + secret, transport: 'http', url: 'file:///old-path' },
  }
  const before = JSON.stringify([...JSON.parse(readFileSync(file, 'utf8')), ...entries, remote])
  writeFileSync(file, before)
  const a = await open(workspace, true)
  const view = a.mcp.view()
  assert.equal(JSON.stringify(view).includes(secret), false)
  assert.equal(JSON.stringify(view).includes('old-private-path'), false)
  assert.equal(view.servers.length, 7)
  const hidden = view.servers.slice(1)
  assert.equal(hidden.at(-1)?.name, 'MCP ' + remote.id)
  assert.equal(hidden[0].name, 'old-0')
  for (const row of hidden) {
    const { id } = row
    assert.equal(row.invalidDefinition, true)
    assert.equal(row.status, 'disabled')
    assert.equal(row.auth, undefined)
    assert.equal(row.policy, undefined)
    if (row.transport === 'stdio') {
      assert.equal(row.command, '')
      assert.deepEqual(row.args, [])
    } else assert.equal(row.url, '')
    for (const kind of ['test', 'enable']) {
      await assert.rejects(a.mcp.change({ kind, id, confirmed: true }), { code: 'invalid_mcp_config' })
    }
    for (const format of ['claude', 'vscode', 'codex']) {
      assert.throws(() => a.mcp.export({ format, ids: [safe, id] }), { code: 'invalid_mcp_config' })
    }
  }
  assert.deepEqual(api.methods, [])
  assert.equal(readFileSync(file, 'utf8'), before)
  await enable(a, safe)
  const [old] = entries
  const config = { name: old.config.name, transport: 'http', url: api.url }
  const replace = {
    kind: 'import',
    scope: 'project',
    confirmed: true,
    items: [{ config, replaceId: old.id }],
  }
  const replaced = await a.mcp.change(replace)
  assert.equal(replaced.servers[0].status, 'enabled')
  assert.notEqual(replaced.servers[1].id, old.id)
  assert.equal(replaced.servers[1].invalidDefinition, undefined)
  assert.equal(replaced.servers[1].status, 'disabled')
  await add(a, api.url, 'another')
  const readRows = () => JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(readRows().slice(2, 7), [...entries.slice(1), remote])
  const second = entries[1]
  const repaired = await a.mcp.change({
    kind: 'edit',
    id: second.id,
    confirmed: true,
    config: { ...config, name: second.config.name },
  })
  assert.equal(repaired.servers[2].invalidDefinition, undefined)
  assert.notEqual(repaired.servers[2].id, second.id)
  assert.equal(repaired.servers[2].policy?.default, 'ask')
  await a.mcp.change({ kind: 'remove', id: remote.id, confirmed: true })
  for (const entry of entries.slice(2))
    await a.mcp.change({ kind: 'remove', id: entry.id, confirmed: true })
  assert.equal(readFileSync(file, 'utf8').includes(secret), false)
  await a.close()
  const restored = await open()
  assert.deepEqual(
    restored.mcp.view().servers.map((s) => s.name),
    [name, 'old-0', 'old-1', 'another'],
  )
})
