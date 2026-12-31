import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import type { Page } from 'playwright-core'
import { translate } from '../../src/i18n/index.ts'
import type { McpAction, McpServer } from '../../src/protocol/mcp.ts'
import { bench, branchHeading, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'
import { books } from '../support/mcp.ts'
import { endpoint, json, reply, tool } from '../support/mcp-client-server.ts'

// Use the workbench's real HTTP, approval and history paths. The scripted
// model reads the returned tool receipt to construct its reply.
async function library(t: TestContext, reply: Parameters<typeof books>[1]) {
  const token = 'synthetic-library-only'
  const api = await books(t, reply, token)
  const args = { server: '书架', tool: 'read', arguments: { id: '27' } }
  const { window, app, provider } = await bench(
    t,
    (packet) => {
      const last = packet.messages.at(-1)
      if (last?.role === 'tool') return frames('查询回执 ' + JSON.parse(last.content).text)
      return frames('', [{ name: 'mcp_call_tool', args }])
    },
    { projectAccess: 'write' },
  )
  const s = await app.sessions.create({ name: '索引' })
  const { branchId } = await s.fork({ from: { start: s.initialBranchId }, name: '查书' })
  const p = await window(1180)
  await click(p, '查书')
  await branchHeading(p, '查书').waitFor()

  async function settings(page: Page) {
    await click(page, '项目设置 Atlas Web')
    await click(page, 'MCP')
    return page.getByRole('region', { name: args.server })
  }
  const row = await settings(p)
  await click(p, '添加服务')
  const form = p.getByRole('dialog', { name: '添加 MCP 服务' })
  await form.getByLabel('服务名称').fill(args.server)
  await form.getByLabel('服务地址').fill(api.url)
  await form.getByRole('button', { name: '添加服务' }).click()
  await row.getByText('已停用').waitFor()
  assert.deepEqual(api.methods, [])
  const field = p.getByLabel('临时 Bearer 令牌（可选）')
  await click(p, '测试连接')
  await field.fill(token)
  await click(p, '确认测试')
  await row.getByText('已测试 · 未启用').waitFor()
  await row.getByText('工具（1）').click()
  await row.getByText('Find a book by identifier').waitFor()
  assert.deepEqual(api.methods, ['server/discover', 'tools/list'])
  await click(p, '启用')
  assert.equal(await field.inputValue(), '')
  await field.fill(token)
  await click(p, '确认启用')
  await row.getByText('已启用').waitFor()
  assert.equal(api.calls.length, 0)
  await p.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()

  async function ask(decision: string) {
    const input = p.getByRole('textbox', { name: '消息', exact: true })
    await input.fill('检查文档 27')
    await input.press('Enter')
    await click(p, '检查请求')
    const review = p.getByRole('dialog', { name: '确认 MCP 工具调用' })
    await review.getByText(/索引 · 查书/).waitFor()
    await review.getByText(args.server, { exact: true }).waitFor()
    await review.getByText(args.tool, { exact: true }).waitFor()
    assert.deepEqual(JSON.parse(await review.locator('pre').innerText()), args.arguments)
    await click(p, decision)
    await s.idle()
    const history = await s.history({ current: branchId })
    const call = history.flatMap((line) => line.calls ?? []).at(-1)
    assert.equal(call?.name, 'mcp_call_tool')
    await p.getByText('查询回执 ' + call.text, { exact: true }).waitFor()
    const detail = p.locator('.tools details').last()
    await detail.locator('summary').filter({ hasText: '调用 MCP 工具 · 书架 · read' }).click()
    await detail.locator('.tool-output').waitFor()
    assert.equal(await detail.locator('.tool-output').innerText(), call.text)
    assert.ok(
      !JSON.stringify([
        history,
        provider.packets,
        app.mcp.view(),
        await p.locator('body').innerText(),
      ]).includes(token),
    )
    return { call, text: await detail.innerText() }
  }
  return { p, window, api, s, settings, ask }
}

test('工作台从分支调用真实 MCP 服务，拒绝不发送，再次允许只执行一次并返回原分支', async (t) => {
  const { p, api, s, settings, ask } = await library(t, ({ args }) => 'book-' + args.id)
  const denied = await ask('拒绝执行')
  assert.equal(api.calls.length, 0)
  assert.equal(denied.call.state, 'error')
  assert.match(denied.text, /已拒绝 · 当时的策略为「逐次询问」/)
  assert.match(denied.text, /未发送执行请求/)
  assert.doesNotMatch(denied.text, /核实|核对外部/)
  const accepted = await ask('仅允许这一次')
  assert.equal(accepted.call.state, 'done')
  assert.match(accepted.text, /用户已批准 · 当时的策略为「逐次询问」/)
  assert.equal(accepted.call.text, 'book-27')
  assert.deepEqual(api.calls, [{ path: '/mcp', tool: 'read', args: { id: '27' } }])
  assert.deepEqual(api.replies, api.calls)
  assert.deepEqual(await s.history({ current: s.initialBranchId }), [])
  const row = await settings(p)
  await click(p, '停用')
  await row.getByText('已停用').waitFor()
  assert.equal(await row.getByText('工具（1）').count(), 0)
})

test('已发出的 MCP 请求丢失响应时提示核实，另一窗口的设置自动显示断开', async (t) => {
  const { window, api, settings, ask } = await library(t, () => undefined)
  const row = await settings(await window())
  await row.getByText('已启用').waitFor()
  const lost = await ask('仅允许这一次')
  assert.equal(api.calls.length, 1)
  assert.equal(api.replies.length, 0)
  assert.equal(lost.call.state, 'error')
  assert.match(lost.text, /服务已断开.*核实外部操作结果/)
  assert.equal(lost.text.match(/核实/g)?.length, 1)
  assert.doesNotMatch(lost.text, /未发送/)
  await row.getByText('连接失败').waitFor()
  await row.getByRole('button', { name: '重试' }).waitFor()
  assert.equal(await row.getByText('已启用').count(), 0)
})

test('外部 MCP 服务返回与拒绝同文的错误，工作台保留原文并提示已发送和核实一次', async (t) => {
  const original = translate('zh-CN', 'server.mcp.denied')
  const { api, ask } = await library(t, () => ({ error: original }))
  const { call, text } = await ask('仅允许这一次')
  assert.deepEqual(api.calls, [{ path: '/mcp', tool: 'read', args: { id: '27' } }])
  assert.deepEqual(api.replies, api.calls)
  assert.equal(call.state, 'error')
  assert.match(text, /Trees 已发送执行请求.*MCP 服务/)
  assert.ok(text.includes(original))
  assert.equal(text.match(/核实/g)?.length, 1)
})

test('MCP 审批分别保留服务名和工具名的第二个空格，重开窄窗历史仍可辨认', async (t) => {
  const one = 'Doc Hub'
  const two = 'Doc  Hub'
  const long = '中文📚 · find · ' + 'W'.repeat(64) + '\u00a0end'
  const names = [one, two, long, 'Doc\\u0020\\u0020Hub']
  const pairs = [
    [one, one],
    [two, one],
    [one, two],
    [one, long],
  ]
  const args = { doc: '保留  参数' }
  const targets = pairs.map(([server, tool]) => ({ server, tool, arguments: args }))
  const { app, window } = await bench(t, (_, i) =>
    i % 2 ? frames('查询完成') : frames('', [{ name: 'mcp_call_tool', args: targets[i / 2] }]),
  )
  const received: string[][] = []
  for (const server of [one, two]) {
    const api = await endpoint(t, (request, res) => {
      if (request.method === 'tools/call') received.push([server, request.params?.name ?? ''])
      if (request.method !== 'tools/list') return false
      const tools = names.map((name) => ({ ...tool, name }))
      json(res, reply(request, { ttlMs: 0, cacheScope: 'private', tools }))
      return true
    })
    const { servers } = await app.mcp.change({
      kind: 'add',
      confirmed: true,
      config: { ...api.target, name: server },
    })
    const added = servers.find((s) => s.name === server)
    assert.ok(added)
    await app.mcp.change({ kind: 'enable', id: added.id, confirmed: true })
  }
  const s = await app.sessions.create({ name: '核对目标' })
  const p = await window(1180)
  const widths: number[][] = []
  for (const i of targets.keys()) {
    await s.send({ to: s.initialBranchId, text: '检查 ' + i })
    await click(p, '检查请求')
    const review = p.getByRole('dialog', { name: '确认 MCP 工具调用' })
    await review.waitFor()
    if (targets[i].tool === long) await p.setViewportSize({ width: 320, height: 780 })
    // Measure the two rendered names independently. The raw DOM text preserved
    // both spaces even when the browser painted identical approval rows.
    widths.push(
      await review
        .locator('.setting bdi')
        .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width)),
    )
    assert.deepEqual(JSON.parse(await review.locator('pre').innerText()), args)
    assert.ok(await review.locator('.modal-content').evaluate((el) => el.scrollWidth <= el.clientWidth))
    await click(p, '仅允许这一次')
    await s.idle()
    await review.waitFor({ state: 'hidden' })
    await button(p, '检查请求').waitFor({ state: 'hidden' })
  }
  assert.deepEqual(received, pairs)
  const history = await s.history({ current: s.initialBranchId })
  assert.deepEqual(
    history.flatMap((line) => line.calls?.map((c) => c.args) ?? []),
    targets,
  )
  assert.deepEqual(
    widths.slice(1, 3).map((row) => row.map((width, i) => width > widths[0][i])),
    [
      [true, false],
      [false, true],
    ],
  )

  await p.reload()
  const summaries = p.locator('.tools summary')
  await summaries.nth(pairs.length - 1).waitFor()
  for (const [i, pair] of pairs.entries()) {
    const summary = summaries.nth(i)
    assert.deepEqual(await summary.locator('.mcp-name bdi').allInnerTexts(), pair)
    assert.ok(await summary.locator('.mcp-subject').evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await click(p, '切换导航')
  await click(p, '项目设置 Atlas Web')
  await click(p, 'MCP')
  const servers = p.getByRole('dialog').getByRole('region').and(p.locator('.mcp-server'))
  await servers.nth(1).getByText('已启用').waitFor()
  assert.deepEqual(await servers.locator('strong .mcp-name bdi').allInnerTexts(), [one, two])
  await servers.first().locator('summary').click()
  const listed = servers.first().locator('.mcp-tool')
  assert.deepEqual(await listed.locator('bdi').allInnerTexts(), names)
  const escaped = await listed.locator('code').allInnerTexts()
  assert.deepEqual(
    escaped.map((text) => JSON.parse(text.slice('JSON '.length))),
    names.slice(1),
  )
  assert.ok(escaped[1].includes('\\u00a0'))
})

// Keep the real project, settings and dialog stack. Control only the MCP replies
// so a late result can be delivered after cancellation without starting a program.
async function panel(
  p: Page,
  reply: (action?: McpAction) => McpServer[] | Promise<McpServer[]>,
  english = false,
) {
  await p.route('**/v1/mcp', async (route) => {
    const req = route.request()
    const servers = await reply(req.method() === 'GET' ? undefined : req.postDataJSON())
    await route.fulfill({ json: { servers } })
  })
  await click(p, english ? 'Project settings Atlas Web' : '项目设置 Atlas Web')
  await click(p, 'MCP')
}

test('MCP 仅在当前项目添加，测试与启用分别确认，临时令牌只随本次测试发送', async (t) => {
  const { window, app } = await bench(t, undefined, { projectAccess: 'write' })
  const p = await window(1024)
  const { id: workspace, root } = await app.workspace()
  const calls: McpAction[] = []
  const config = { name: '文档库 A', transport: 'http', url: 'https://example.org/mcp' } as const
  const token = 'synthetic-test-only'
  const tools = [{ name: 'read', description: '<b>接口文档</b>' }]
  const headers = new Set<string>()
  p.on('request', (request) => {
    if (request.url().endsWith('/v1/mcp')) headers.add(request.headers()['x-trees-workspace'])
  })
  await panel(p, (action) => {
    if (!action) return []
    calls.push(action)
    if (action.kind === 'remove') return []
    const status = action.kind === 'test' ? 'tested' : action.kind === 'enable' ? 'enabled' : 'disabled'
    return [{ ...config, id: 'docs', status, tools: status === 'disabled' ? [] : tools }]
  })
  const target = p.getByRole('region', { name: '工作目录' })
  await target.getByText('Atlas Web', { exact: true }).waitFor()
  await target.getByText(root, { exact: true }).waitFor()
  await click(p, '添加服务')
  const form = p.getByRole('dialog', { name: '添加 MCP 服务' })
  assert.ok(await form.locator('option[value="stdio"]').isEnabled())
  const add = form.getByRole('button', { name: '添加服务' })
  await form.getByLabel('服务名称').fill(config.name)
  const input = form.getByLabel('服务地址')
  for (const invalid of ['file:///tmp/mcp', 'https:///bad']) {
    await input.fill(invalid)
    assert.ok(await add.isDisabled())
  }
  for (const valid of [
    'http://192.168.1.20:3000/mcp?tenant=demo',
    'https://example.org/mcp#extra',
    'https://user:pass@example.org/mcp?key=1',
  ]) {
    await input.fill(valid)
    assert.ok(await add.isEnabled())
  }
  await input.fill(config.url)
  await add.click()
  const row = p.getByRole('region', { name: config.name })
  await row.getByText('已停用').waitFor()
  assert.deepEqual(calls, [{ kind: 'add', config, confirmed: true }])
  await click(p, '测试连接')
  await p.getByRole('dialog', { name: '测试连接' }).getByText(config.url).waitFor()
  const field = p.getByLabel('临时 Bearer 令牌（可选）')
  await field.fill(token)
  await click(p, '取消')
  assert.equal(calls.length, 1)
  await click(p, '测试连接')
  assert.equal(await field.inputValue(), '')
  await field.fill(token)
  await click(p, '确认测试')
  await row.getByText('已测试 · 未启用').waitFor()
  await row.getByText('工具（1）').click()
  await row.getByText(tools[0].description, { exact: true }).waitFor()
  await click(p, '启用')
  assert.equal(await field.inputValue(), '')
  assert.equal(calls.length, 2)
  await click(p, '确认启用')
  await row.getByText('已启用').waitFor()
  await click(p, '停用')
  await row.getByText('已停用').waitFor()
  await click(p, '移除')
  await click(p, '确认移除')
  await row.waitFor({ state: 'detached' })
  assert.deepEqual(calls.slice(1), [
    { kind: 'test', id: 'docs', confirmed: true, token },
    { kind: 'enable', id: 'docs', confirmed: true },
    { kind: 'disable', id: 'docs', confirmed: true },
    { kind: 'remove', id: 'docs', confirmed: true },
  ])
  assert.deepEqual([...headers], [workspace])
  assert.ok(
    !(await p.evaluate((s) => JSON.stringify([localStorage, sessionStorage]).includes(s), token)),
  )
})

test('MCP 本地程序与参数分开提交，连接中取消后忽略迟到的测试结果', async (t) => {
  const { window } = await bench(t, undefined, { allowShell: true })
  const p = await window(1024)
  const config = {
    name: '本机手册',
    transport: 'stdio',
    command: 'C:\\Example App\\docs.exe',
    args: ['--folder', 'Some path', '--token-count', '12'],
  } as const
  const hold = Promise.withResolvers<void>()
  const calls: McpAction[] = []
  await panel(p, async (action) => {
    if (!action) return []
    calls.push(action)
    if (action.kind === 'test') await hold.promise
    return [
      {
        ...config,
        args: [...config.args],
        id: 'local',
        status: action.kind === 'test' ? 'tested' : 'disabled',
        tools: [],
      },
    ]
  })
  await click(p, '添加服务')
  const form = p.getByRole('dialog', { name: '添加 MCP 服务' })
  await form.getByLabel('服务名称').fill(config.name)
  await form.getByRole('combobox').selectOption('stdio')
  const add = form.getByRole('button', { name: '添加服务' })
  const command = form.getByLabel('程序名或路径')
  await command.fill('x'.repeat(1025))
  assert.ok(await add.isDisabled())
  await command.fill(config.command)
  const args = form.getByLabel('启动参数，每行一个')
  for (const invalid of ['x'.repeat(2049), Array(65).fill('x').join('\n')]) {
    await args.fill(invalid)
    assert.ok(await add.isDisabled())
  }
  await args.fill('--token\nsynthetic\n--set={"api_key":"demo"}')
  assert.ok(await add.isEnabled())
  await args.fill(config.args.join('\n'))
  await add.click()
  await click(p, '测试连接')
  const confirm = p.getByRole('dialog', { name: '测试连接' })
  await confirm.getByText(/以你的本机权限启动程序/).waitFor()
  assert.match(await confirm.innerText(), /Some path/)
  assert.equal(await confirm.locator('input[type="password"]').count(), 0)
  assert.deepEqual(calls, [{ kind: 'add', config, confirmed: true }])
  const late = p.waitForResponse(
    (r) => r.url().endsWith('/v1/mcp') && r.request().postDataJSON()?.kind === 'test',
  )
  try {
    await click(p, '确认测试')
    await click(p, '取消连接')
    await p.getByText('已停用', { exact: true }).waitFor()
  } finally {
    hold.resolve()
  }
  await (await late).finished()
  await click(p, '移除')
  await click(p, '取消')
  assert.ok(await p.getByText('已停用', { exact: true }).isVisible())
  assert.deepEqual(calls.slice(1), [
    { kind: 'test', id: 'local', confirmed: true },
    { kind: 'disable', id: 'local', confirmed: true },
  ])
})

test('MCP 英文窄窗可重试失败的服务，重名不提交，服务错误原文不回显', async (t) => {
  const { window } = await bench(t, undefined, { browserLocale: 'en-US' })
  const p = await window(1024)
  const server = { id: 'docs', transport: 'http', url: 'https://example.org', name: 'Café' } as const
  let error = 'mcp_auth_failed'
  await panel(p, () => [{ ...server, tools: [], status: 'failed', error }], true)
  await p.setViewportSize({ width: 320, height: 720 })
  await p.getByRole('alert').filter({ hasText: 'authentication failed' }).waitFor()
  await click(p, 'Try again')
  await button(p, 'Confirm test').waitFor()
  await click(p, 'Cancel')
  await click(p, 'Add server')
  const form = p.getByRole('dialog', { name: 'Add MCP server' })
  await form.getByLabel('Server URL').fill('http://localhost:8080')
  const name = form.getByLabel('Server name')
  const add = form.getByRole('button', { name: 'Add server' })
  for (const invalid of ['CAFÉ', 'cafe\u0301', ' Docs', 'Docs ', 'A/B', 'a'.repeat(49)]) {
    await name.fill(invalid)
    assert.ok(await add.isDisabled())
  }
  await name.fill('Cafe\u0301 Library')
  assert.ok(await add.isEnabled())
  assert.ok(
    await p
      .locator('dialog[open] .modal-content')
      .evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth)),
  )
  await click(p, 'Cancel')
  error = 'private-example'
  await click(p, 'Refresh servers')
  await p.getByRole('alert').filter({ hasText: 'connect to the MCP server' }).waitFor()
  assert.doesNotMatch(await p.getByRole('dialog').innerText(), /private-example/)
})

test('只读项目可查看、编辑和移除 MCP 定义，测试与启用仍被禁用', async (t) => {
  const { window } = await bench(t, undefined, { projectAccess: 'read' })
  const p = await window()
  let reads = 0
  const server: McpServer = {
    id: 'docs',
    name: '文档',
    transport: 'http',
    url: 'https://example.org/mcp',
    status: 'disabled',
    tools: [],
    revision: 'v1',
  }
  const calls: McpAction[] = []
  await panel(p, (action) => {
    reads++
    if (!action) return [server]
    calls.push(action)
    if (action.kind === 'remove') return []
    if ('config' in action) return [{ ...server, ...action.config }]
    return [server]
  })
  await p.getByText('项目为只读，可编辑、停用或移除定义；测试、启用、凭据和登录需要可写权限。').waitFor()
  const row = p.getByRole('region', { name: '文档' })
  await row.getByText('已停用').waitFor()
  assert.ok(reads >= 1)
  await button(p, '添加服务').and(p.locator(':enabled')).waitFor()
  assert.ok(await row.getByRole('button', { name: '测试连接' }).isDisabled())
  assert.ok(await row.getByRole('button', { name: '启用' }).isDisabled())
  await row.getByRole('button', { name: '编辑服务' }).click()
  const edit = p.getByRole('dialog', { name: '编辑 MCP 服务' })
  await edit
    .getByText('项目为只读，可编辑、停用或移除定义；测试、启用、凭据和登录需要可写权限。')
    .waitFor()
  await edit.getByLabel('服务地址').fill('https://example.org/mcp2')
  await edit.getByRole('button', { name: '保存更改' }).click()
  await edit.waitFor({ state: 'detached' })
  assert.deepEqual(calls[0], {
    kind: 'edit',
    id: 'docs',
    confirmed: true,
    config: {
      name: '文档',
      transport: 'http',
      url: 'https://example.org/mcp2',
    },
  })
  await row.getByRole('button', { name: '移除' }).click()
  await click(p, '确认移除')
  await row.waitFor({ state: 'detached' })
  assert.equal(calls.at(-1)?.kind, 'remove')
})

test('未开启命令的项目可保存本地 MCP 定义，测试与启用被禁用', async (t) => {
  const { window } = await bench(t, undefined, { projectAccess: 'write' })
  const p = await window(1024)
  const config = {
    name: '本机手册',
    transport: 'stdio',
    command: 'C:\\Example App\\docs.exe',
    args: ['--folder', 'Some path'],
  } as const
  const calls: McpAction[] = []
  await panel(p, (action) => {
    if (!action) return []
    calls.push(action)
    return [
      { ...config, args: [...config.args], id: 'local', status: 'disabled', tools: [], revision: 'v1' },
    ]
  })
  await click(p, '添加服务')
  const form = p.getByRole('dialog', { name: '添加 MCP 服务' })
  await form.getByLabel('服务名称').fill(config.name)
  await form.getByRole('combobox').selectOption('stdio')
  await form
    .getByText('启动本地服务需要本项目的命令执行权限。可以先保存定义，在项目权限中开启命令后再启用。')
    .waitFor()
  await form.getByLabel('程序名或路径').fill(config.command)
  await form.getByLabel('启动参数，每行一个').fill(config.args.join('\n'))
  await form.getByRole('button', { name: '添加服务' }).click()
  assert.deepEqual(calls, [{ kind: 'add', config, confirmed: true }])
  const row = p.getByRole('region', { name: config.name })
  await row.getByText('已停用').waitFor()
  await row
    .getByText('启动本地服务需要本项目的命令执行权限。可以先保存定义，在项目权限中开启命令后再启用。')
    .waitFor()
  assert.ok(await row.getByRole('button', { name: '测试连接' }).isDisabled())
  assert.ok(await row.getByRole('button', { name: '启用' }).isDisabled())
})

test('审批成功后目录刷新前两个入口都排除已办请求，失败可重试，旧窗口不能批准下一笔', async (t) => {
  const api = await books(t, ({ args }) => '查到 ' + args.id)
  const { window, app } = await bench(
    t,
    ({ messages }) => {
      if (messages.at(-1)?.role === 'tool') return frames('查询完成')
      const id = messages.at(-1)?.content.includes('B22') ? 'B22' : 'A11'
      const args = { server: '本地书架', tool: 'read', arguments: { id } }
      return frames('', [{ name: 'mcp_call_tool', args }])
    },
    { projectAccess: 'write' },
  )
  const { servers } = await app.mcp.change({
    kind: 'add',
    confirmed: true,
    config: { name: '本地书架', transport: 'http', url: api.url },
  })
  await app.mcp.change({ kind: 'enable', id: servers[0].id, confirmed: true })
  const s = await app.sessions.create({ name: '独立审批' })
  const { branchId } = await s.fork({ from: { start: s.initialBranchId }, name: '分支乙' })
  const p = await window(1180)
  const other = await window(1180)
  const badge = 'Atlas Web 检查请求'
  const notice = '检查请求'
  const allow = '仅允许这一次'
  async function review(page: Page, entry: string, id: string) {
    await click(page, entry)
    const dialog = page.getByRole('dialog', { name: '确认 MCP 工具调用' })
    assert.deepEqual(JSON.parse(await dialog.locator('pre').innerText()), { id })
  }
  await s.send({ to: s.initialBranchId, text: '核实 A11' })
  await p.getByText('1 条请求待确认').waitFor()
  await s.send({ to: branchId, text: '核实 B22' })
  await p.getByText('2 条请求待确认').waitFor()
  await other.getByText('2 条请求待确认').waitFor()
  await review(p, notice, 'A11')
  await review(other, badge, 'A11')

  // Freeze only the directory in both windows. After one simulated submission
  // failure, the host handles the retry, stale decision and second approval.
  const release = Promise.withResolvers<void>()
  try {
    for (const page of [p, other]) {
      await page.route('**/v1/desktop', async (route) => {
        await release.promise
        await route.continue()
      })
    }
    await p.route(
      '**/v1/approvals',
      (route) => route.fulfill({ status: 503, json: { code: 'offline' } }),
      { times: 1 },
    )
    await click(p, allow)
    const dialog = p.getByRole('dialog')
    await dialog.getByRole('alert').waitFor()
    assert.deepEqual(JSON.parse(await dialog.locator('pre').innerText()), { id: 'A11' })
    assert.equal(api.calls.length, 0)
    await click(p, allow)
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await button(p, badge).innerText(), '1 待批')
    assert.equal(await p.getByText('1 条请求待确认').count(), 1)
    await t.waitFor(() => assert.equal(api.calls.length, 1))

    const stale = other.waitForResponse((r) => r.url().endsWith('/v1/approvals'))
    await click(other, allow)
    assert.equal((await stale).status(), 409)
    await other.getByRole('alert').waitFor()
    assert.deepEqual(JSON.parse(await other.getByRole('dialog').locator('pre').innerText()), {
      id: 'A11',
    })
    await review(p, notice, 'B22')
    assert.equal(await dialog.getByRole('combobox').count(), 0)
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await review(p, badge, 'B22')
    assert.deepEqual(
      api.calls.map((call) => call.args.id),
      ['A11'],
    )
    await click(p, allow)
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await button(p, notice).count(), 0)
    assert.equal(await button(p, badge).count(), 0)
    assert.equal(await button(p, 'Atlas Web 项目权限').count(), 1)
    await s.idle()
    assert.deepEqual(
      api.calls.map((call) => call.args.id),
      ['A11', 'B22'],
    )
  } finally {
    release.resolve()
  }
})

test('独立工作区按项目和请求区分命令与 MCP 审批，展示发起分支和原始参数', async (t) => {
  const { window, app } = await bench(t)
  const s = await app.sessions.create({ name: '分析文档' })
  const { branchId } = await s.fork({ from: { start: s.initialBranchId }, name: '资料复核' })
  const p = await window()
  await button(p, '资料复核').waitFor()
  const decisions: unknown[] = []
  const args = JSON.stringify({ q: '<b>test</b>' })
  const refreshed = Promise.withResolvers<void>()
  await p.route('**/v1/desktop', async (route) => {
    const afterBoth = decisions.length === 2
    const response = await route.fetch()
    const data = await response.json()
    data.spaces[0].approvals = ['command', 'external'].slice(0, 2 - decisions.length)
    await route.fulfill({ response, json: data })
    if (afterBoth) refreshed.resolve()
  })
  await p.route('**/v1/approvals/*', async (route) => {
    const local = route.request().url().endsWith('/command')
    await route.fulfill({
      json: {
        id: local ? 'shell-1' : 'tool-2',
        sessionId: s.id,
        branch: branchId,
        expires: Date.now() + 60000,
        command: local ? 'echo demo' : args,
        mcp: local ? undefined : { server: '文档库', tool: 'read' },
      },
    })
  })
  await p.route('**/v1/approvals', async (route) => {
    const req = route.request()
    decisions.push({ workspace: req.headers()['x-trees-workspace'], decision: req.postDataJSON() })
    await route.fulfill({ json: {} })
  })
  await p.reload()
  await click(p, '检查请求')
  const dialog = p.getByRole('dialog')
  await dialog.getByText('确认本机命令').waitFor()
  await dialog.getByText('echo demo').waitFor()
  await dialog.getByRole('combobox').selectOption('external')
  await dialog.getByText('确认 MCP 工具调用').waitFor()
  assert.match(await dialog.innerText(), /Atlas Web[\s\S]*分析文档 · 资料复核[\s\S]*文档库[\s\S]*read/)
  assert.equal(await dialog.locator('pre').innerText(), args)
  await click(p, '拒绝执行')
  await dialog.waitFor({ state: 'hidden' })
  await p.getByText('1 条请求待确认').waitFor()
  await click(p, '检查请求')
  await dialog.getByText('echo demo').waitFor()
  await click(p, '仅允许这一次')
  await dialog.waitFor({ state: 'hidden' })
  const workspace = (await app.workspace()).id
  assert.deepEqual(decisions, [
    { workspace, decision: { confirmed: true, id: 'tool-2', allow: false } },
    { workspace, decision: { confirmed: true, id: 'shell-1', allow: true } },
  ])
  // The dialog closes before the directory refresh starts. Keep the host
  // alive for that response and any other route handlers already running.
  await refreshed.promise
  await p.unrouteAll({ behavior: 'wait' })
})

test('工具历史区分内置 read 和两个服务的同名工具，外部结果按原文展示', async (t) => {
  const { window, app } = await bench(t, (_, i) =>
    i === 0 ? frames('', [{ name: 'read', args: { path: 'src/index.ts' } }]) : frames('收到'),
  )
  const s = await app.sessions.create({ name: '同名工具' })
  await s.send({ to: s.initialBranchId, text: '检查资料' })
  await s.idle()
  const p = await window()
  const tools = p.locator('.tools')
  await tools.locator('summary').filter({ hasText: 'src/index.ts' }).waitFor()
  const result = '{"state":"queued","body":"<b>外部文本</b>"}'
  await p.route('**/read', async (route) => {
    if (route.request().postDataJSON().kind !== 'history') return route.continue()
    const response = await route.fetch()
    const data = await response.json()
    const row = data.lines.find((line: { calls?: unknown[] }) => line.calls?.length)
    if (row)
      row.calls.push(
        { id: 'list', name: 'mcp_list_tools', args: { server: '文档库' }, state: 'done', text: '[]' },
        {
          id: 'a',
          name: 'mcp_call_tool',
          args: { server: '文档库', tool: 'read', arguments: { path: 'A' } },
          state: 'done',
          text: result,
        },
        {
          id: 'b',
          name: 'mcp_call_tool',
          args: { server: '笔记', tool: 'read', arguments: { path: 'B' } },
          state: 'error',
          text: 'timeout',
        },
      )
    await route.fulfill({ response, json: data })
  })
  await p.reload()
  await tools.getByText('列出 MCP 工具 · 文档库').waitFor()
  await tools.getByText('调用 MCP 工具 · 文档库 · read').click()
  await tools.getByText(result, { exact: true }).waitFor()
  await tools.getByText('调用 MCP 工具 · 笔记 · read').click()
  await tools.getByText(/请先在外部服务核实结果/).waitFor()
  assert.equal(await tools.locator('summary').count(), 4)
})
