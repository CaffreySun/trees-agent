import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright-core'
import type { McpAction, McpServer } from '../../src/protocol/mcp.ts'
import { bench, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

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
  await click(p, english ? 'Settings' : '设置')
  await click(p, 'MCP')
}

test('MCP 仅在当前项目添加，测试与启用分别确认，临时令牌只随本次测试发送', async (t) => {
  const { window, app } = await bench(t, undefined, { projectAccess: 'write' })
  const p = await window(1024)
  const workspace = (await app.workspace()).id
  const calls: McpAction[] = []
  const config = { name: '文档库 A', transport: 'http', url: 'https://example.org/mcp' } as const
  const token = 'synthetic-test-only'
  const tools = [{ name: 'read', description: '<b>接口文档</b>' }]
  const headers: string[] = []
  p.on('request', (request) => {
    if (request.url().endsWith('/v1/mcp')) headers.push(request.headers()['x-trees-workspace'])
  })
  await panel(p, (action) => {
    if (!action) return []
    calls.push(action)
    if (action.kind === 'remove') return []
    const status = action.kind === 'test' ? 'tested' : action.kind === 'enable' ? 'enabled' : 'disabled'
    return [{ ...config, id: 'docs', status, tools: status === 'disabled' ? [] : tools }]
  })
  await p.getByText('仅适用于当前项目「Atlas Web」').waitFor()
  await click(p, '添加服务')
  const form = p.getByRole('dialog', { name: '添加 MCP 服务' })
  assert.ok(await form.locator('option[value="stdio"]').isDisabled())
  const add = form.getByRole('button', { name: '添加服务' })
  await form.getByLabel('服务名称').fill(config.name)
  const input = form.getByLabel('服务地址')
  for (const invalid of [
    'http://example.org',
    'https://user@example.org',
    config.url + '?key=1',
    config.url + '#extra',
  ]) {
    await input.fill(invalid)
    assert.ok(await add.isDisabled())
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
  assert.deepEqual(headers, Array(6).fill(workspace))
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
    args: ['--folder', 'Some path'],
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
  for (const invalid of ['--token\nsynthetic', 'x'.repeat(2049), Array(65).fill('x').join('\n')]) {
    await args.fill(invalid)
    assert.ok(await add.isDisabled())
  }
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
  const server = { id: 'docs', transport: 'http', url: 'https://example.org', name: 'Docs' } as const
  let reads = 0
  await panel(
    p,
    (action) => {
      if (!action) reads++
      return [
        {
          ...server,
          tools: [],
          status: 'failed',
          error: reads === 1 ? 'mcp_auth_failed' : 'private-example',
        },
      ]
    },
    true,
  )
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
  for (const invalid of ['dOcS', ' Docs', 'Docs ', 'A/B', 'a'.repeat(49)]) {
    await name.fill(invalid)
    assert.ok(await add.isDisabled())
  }
  await name.fill('Library')
  assert.ok(await add.isEnabled())
  assert.ok(
    await p
      .locator('dialog[open] .modal-content')
      .evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth)),
  )
  await click(p, 'Cancel')
  await click(p, 'Refresh servers')
  await p.getByRole('alert').filter({ hasText: 'connect to the MCP server' }).waitFor()
  assert.doesNotMatch(await p.getByRole('dialog').innerText(), /private-example/)
  assert.equal(reads, 2)
})

test('只读项目不读取或管理 MCP 配置', async (t) => {
  const { window } = await bench(t, undefined, { projectAccess: 'read' })
  const p = await window()
  let reads = 0
  await panel(p, () => {
    reads++
    return []
  })
  await p.getByText('仅能在已信任且可写的项目中管理 MCP 服务。').waitFor()
  assert.equal(await button(p, '添加服务').count(), 0)
  assert.equal(reads, 0)
})

test('独立工作区按项目和请求区分命令与 MCP 审批，展示发起分支和原始参数', async (t) => {
  const { window, app } = await bench(t)
  const s = await app.sessions.create({ name: '分析文档' })
  const { branchId } = await s.fork({ from: { start: s.initialBranchId }, name: '资料复核' })
  const p = await window()
  await button(p, '资料复核').waitFor()
  const decisions: unknown[] = []
  const args = JSON.stringify({ q: '<b>test</b>' })
  await p.route('**/v1/desktop', async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    data.spaces[0].approvals = ['command', 'external'].slice(0, 2 - decisions.length)
    await route.fulfill({ response, json: data })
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
