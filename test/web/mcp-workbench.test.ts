import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import type { Page } from 'playwright-core'
import type { McpChange, McpContentRequest, McpOAuthRequest, McpServer } from '../../src/protocol/mcp.ts'
import { bench, branchHeading, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'
import { books } from '../support/mcp.ts'
import { endpoint } from '../support/mcp-client-server.ts'
import { credentials, provider as oauthProvider } from '../support/mcp-oauth.ts'

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })
const message = (page: Page) => page.getByRole('textbox', { name: '消息', exact: true })
async function settings(page: Page, english = false) {
  await click(page, english ? 'Project settings Atlas Web' : '项目设置 Atlas Web')
  await click(page, 'MCP')
  await button(page, english ? 'Add server' : '添加服务').waitFor()
}
async function globalSettings(page: Page) {
  await click(page, '设置')
  await click(page, 'MCP')
  await button(page, '添加服务').and(page.locator(':enabled')).waitFor()
}
async function submit(page: Page, title: string, label = title) {
  const box = dialog(page, title)
  await box.getByRole('button', { name: label, exact: true }).click()
  await box.waitFor({ state: 'detached' })
}
async function fits(page: Page) {
  assert.ok(
    await page
      .locator('dialog[open] .modal-content, dialog[open] footer')
      .evaluateAll((els) => els.length > 0 && els.every((el) => el.scrollWidth <= el.clientWidth)),
  )
}
async function noEcho(page: Page, ...secrets: string[]) {
  const exposed = await page.evaluate((values) => {
    const data = JSON.stringify([
      sessionStorage,
      localStorage,
      document.body.innerHTML,
      Array.from(document.querySelectorAll('input,textarea'), (el) => (el as HTMLInputElement).value),
    ])
    return values.some((value) => data.includes(value))
  }, secrets)
  assert.equal(exposed, false)
}

test('同名项目配置覆盖全局，核对后编辑，分支按用户标记的只读工具和单项禁用记录真实授权', async (t) => {
  const api = await books(t, () => '资料 27')
  const args = { server: '文档库', tool: 'read', arguments: { id: '27' } }
  const { app, window } = await bench(
    t,
    (packet) =>
      packet.messages.at(-1)?.role === 'tool'
        ? frames('已回复')
        : frames('', [{ name: 'mcp_call_tool', args }]),
    { projectAccess: 'write' },
  )
  await app.sessions.create({ name: '查阅' })
  const p = await window(1180)
  for (const global of [true, false]) {
    if (global) await globalSettings(p)
    else await settings(p)
    await click(p, '添加服务')
    await p.getByLabel('服务名称').fill(args.server)
    await p.getByLabel('服务地址').fill(api.url)
    if (!global) {
      assert.ok(await dialog(p, '添加 MCP 服务').getByRole('button', { name: '添加服务' }).isDisabled())
      await p.getByLabel(/我已核对同名/).check()
    }
    await submit(p, '添加 MCP 服务', '添加服务')
    if (global) {
      assert.equal(await button(p, '启用').count(), 0)
      await p.keyboard.press('Escape')
    }
  }
  const rows = p.getByRole('region', { name: args.server })
  const local = rows.filter({ hasText: '已覆盖同名全局' })
  const shared = rows.filter({ hasText: '此全局服务暂不生效' })
  await shared.waitFor()
  assert.equal(await shared.getByRole('button').count(), 0)
  await local.getByRole('button', { name: '编辑服务' }).click()
  await p.getByLabel('服务地址').fill(api.url + '/local')
  await p.getByLabel(/我已核对同名/).check()
  await submit(p, '编辑 MCP 服务', '保存更改')
  assert.equal(await rows.count(), 2)
  assert.equal(await button(p, '启用').count(), 1)
  assert.deepEqual(api.methods, [])
  await click(p, '启用')
  await click(p, '确认启用')
  await local.getByText('已启用', { exact: true }).waitFor()
  await click(p, '工具权限')
  const policy = p.getByLabel('服务默认权限')
  assert.equal(await policy.inputValue(), 'ask')
  await policy.selectOption('ask-write')
  const verified = p.getByLabel('我确认 read 只读')
  assert.equal(await verified.isChecked(), false)
  await verified.check()
  await submit(p, '工具权限', '确认授权设置')
  async function ask(i: number, expected: string) {
    await p.keyboard.press('Escape')
    await message(p).fill('检查 27')
    await message(p).press('Enter')
    await p.getByText('已回复', { exact: true }).nth(i).waitFor()
    await p.locator('.tools summary').nth(i).click()
    await p.locator('.tool-detail').nth(i).getByText(expected).waitFor()
  }
  await ask(0, '已按策略允许 · 当时的策略为「写入或未知时询问」')
  await settings(p)
  await click(p, '工具权限')
  await p.getByLabel('read 的权限').selectOption('deny')
  await submit(p, '工具权限', '确认授权设置')
  await ask(1, '已拒绝 · 当时的策略为「禁用」')
  assert.deepEqual(api.calls, [{ path: '/mcp/local', tool: 'read', args: args.arguments }])
})

const remote = { name: '文档', transport: 'http', url: 'https://example.org/mcp' } as const
function server(overrides: Partial<McpServer> = {}): McpServer {
  return {
    id: 'docs',
    ...remote,
    status: 'disabled',
    tools: [],
    revision: 'version-1',
    ...overrides,
  } as McpServer
}

// Control the new protocol boundaries. Keep the real workspace, grants, dialogs and draft reducer.
async function view(
  page: Page,
  servers: McpServer[],
  change?: (action: McpChange) => void,
  path = '**/v1/mcp',
) {
  const changes: McpChange[] = []
  await page.route(path, (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      const action = request.postDataJSON() as McpChange
      changes.push(action)
      change?.(action)
    }
    return route.fulfill({ json: { servers } })
  })
  return changes
}

test('粘贴或选择文件预览仅保留规范配置，重名和缺凭据项默认跳过，修正并确认后只提交选中项', async (t) => {
  const { window, app } = await bench(t, undefined, { projectAccess: 'trusted' })
  const p = await window(1180)
  const old = server({ scope: 'global' })
  const changes = await view(p, [old], undefined, '**/v1/global/mcp')
  const token = 'sample-for-redaction'
  const source = JSON.stringify({
    mcpServers: { 文档: { url: remote.url, headers: { 'X-Key': token } } },
  })
  const normalized = { ...remote, headers: { 'X-Key': { kind: 'secret' } } }
  const previewed: string[] = []
  await p.route('**/v1/global/mcp/preview', (route) => {
    const { text, scope } = route.request().postDataJSON()
    previewed.push(scope + text)
    return route.fulfill({
      json: {
        format: 'claude',
        items: [
          { config: normalized, issues: [{ code: 'secret', field: 'X-Key' }], conflictId: old.id },
          { name: '手册', issues: [{ code: 'unsupported', field: 'type' }] },
        ],
      },
    })
  })
  await globalSettings(p)
  await p.setViewportSize({ width: 320, height: 720 })
  for (const file of [false, true]) {
    await click(p, '导入配置')
    if (file)
      await p
        .locator('input[type=file]')
        .setInputFiles({ name: 'docs.json', mimeType: 'application/json', buffer: Buffer.from(source) })
    else await p.getByLabel(/粘贴配置/).fill(source)
    await click(p, '预览')
    const select = p.getByRole('checkbox', { name: /替换.*文档/ })
    await select.waitFor()
    assert.ok(!(await select.isChecked()))
    assert.ok(await button(p, '导入 0 项').isDisabled())
    await noEcho(p, token)
    await fits(p)
    if (!file) {
      await p.keyboard.press('Escape')
      assert.deepEqual(changes, [])
      continue
    }
    await select.check()
    await p.getByRole('button', { name: '修正配置' }).last().click()
    await p.getByLabel('服务地址').fill('https://example.org/guide')
    await submit(p, '修正配置', '应用修正')
    await p.getByRole('checkbox', { name: /导入.*手册/ }).check()
    await submit(p, '导入配置', '导入 2 项')
  }
  assert.deepEqual(previewed, ['global' + source, 'global' + source])
  assert.deepEqual(changes, [
    {
      kind: 'import',
      confirmed: true,
      scope: 'global',
      items: [
        { config: normalized, replaceId: 'docs' },
        { config: { ...remote, name: '手册', url: 'https://example.org/guide' } },
      ],
    },
  ])
  const output = '[mcp_servers.docs]\nurl = "https://example.org/mcp"\n'
  let exported: unknown
  await p.route('**/v1/global/mcp/export', (route) => {
    exported = route.request().postDataJSON()
    return route.fulfill({ json: { text: output } })
  })
  await click(p, '导出配置')
  await p.getByLabel('导出格式').selectOption('codex')
  await click(p, '预览')
  const download = p.waitForEvent('download')
  await click(p, '下载配置')
  const file = await download
  assert.equal(file.suggestedFilename(), 'mcp-codex.toml')
  assert.equal(readFileSync(await file.path(), 'utf8'), output)
  assert.deepEqual(exported, { format: 'codex', ids: ['docs'] })
  await noEcho(p, token)
  assert.deepEqual(app.mcp.view().servers, [])
})

test('导入时另一窗口已经更换同名服务，不能确认替换未展示的目标', async (t) => {
  const { window } = await bench(t, undefined, { projectAccess: 'trusted' })
  const p = await window(1180)
  const changes = await view(p, [server()])
  await p.route('**/v1/mcp/preview', (route) =>
    route.fulfill({
      json: { format: 'claude', items: [{ config: remote, conflictId: 'new-docs', issues: [] }] },
    }),
  )
  await settings(p)
  await click(p, '导入配置')
  await p.getByLabel(/粘贴配置/).fill(JSON.stringify({ mcpServers: { 文档: { url: remote.url } } }))
  await click(p, '预览')
  const modal = dialog(p, '导入配置')
  await modal.getByRole('alert').filter({ hasText: '刷新后重新核对' }).waitFor()
  assert.equal(await modal.getByRole('checkbox').count(), 0)
  assert.equal(await p.getByLabel(/粘贴配置/).inputValue(), '')
  assert.deepEqual(changes, [])
})

test('本地命令预览列出参数、目录、变量来源和 npx 下载风险，退出不启动', async (t) => {
  const { window } = await bench(t, undefined, { projectAccess: 'trusted' })
  const p = await window(1180)
  const servers: McpServer[] = []
  const changes = await view(p, servers, (action) => {
    if (action.kind === 'add')
      servers.push({ ...action.config, id: 'process', status: 'disabled', tools: [], revision: 'v1' })
  })
  await settings(p)
  await click(p, '添加服务')
  await p.getByLabel('服务名称').fill('本地服务')
  await p.getByLabel('连接方式').selectOption('stdio')
  await p.getByLabel('程序名或路径').fill('npx')
  await p.getByLabel('启动参数，每行一个').fill('@playwright/mcp@latest')
  await click(p, '工作目录与环境变量')
  await p.getByRole('textbox', { name: '工作目录', exact: true }).fill('docs')
  assert.equal(await p.getByRole('alert').filter({ hasText: '绝对路径' }).count(), 0)
  await click(p, '添加变量')
  await p.getByLabel('变量名').fill('DOCUMENTS')
  await p.getByLabel('值的来源').selectOption('env')
  await p.getByLabel('来源环境变量名').fill('PROJECT_DOCUMENTS')
  await click(p, '添加变量')
  await p.getByLabel('变量名', { exact: true }).last().fill('DOCS_TOKEN')
  await p.setViewportSize({ width: 320, height: 720 })
  await fits(p)
  await submit(p, '添加 MCP 服务', '添加服务')
  await click(p, '测试连接')
  const box = dialog(p, '测试连接')
  await box.getByText(/npx 会沿用你的 npm 配置和缓存/).waitFor()
  await box.getByText(/来自环境变量 PROJECT_DOCUMENTS/).waitFor()
  assert.equal(await box.locator('input[type=password]').count(), 1)
  await p.keyboard.press('Escape')
  assert.deepEqual(changes, [
    {
      kind: 'add',
      confirmed: true,
      config: {
        name: '本地服务',
        command: 'npx',
        transport: 'stdio',
        args: ['@playwright/mcp@latest'],
        cwd: 'docs',
        env: { DOCUMENTS: { kind: 'env', name: 'PROJECT_DOCUMENTS' }, DOCS_TOKEN: { kind: 'secret' } },
      },
    },
  ])
})

test('工具按服务、说明和原名检索，逐页无遗漏，刷新携带版本并更新列表', async (t) => {
  const { window } = await bench(t, undefined, { projectAccess: 'write' })
  const p = await window(1180)
  const tools = Array.from({ length: 23 }, (_, i) => ({
    name: 'read_' + i,
    description: 'Chapter ' + i,
  }))
  const a = server({ tools, status: 'enabled' })
  const b = server({ id: 'alias', name: '手册', status: 'enabled', tools: [tools[0]] })
  const changes = await view(p, [a, b], (action) => {
    if (action.kind === 'refresh') a.tools = [{ name: 'read_new' }]
  })
  await settings(p)
  const row = p.getByRole('region', { name: a.name })
  await row.getByText('工具（23）').click()
  const names: string[] = []
  for (let i = 0; i < 3; i++) {
    if (i > 0) await row.getByRole('button', { name: '下一页' }).click()
    names.push(...(await row.locator('.mcp-tool bdi').allInnerTexts()))
  }
  assert.deepEqual(
    names,
    tools.map((x) => x.name),
  )
  const search = p.getByLabel('搜索服务或工具')
  await search.fill('read_0')
  assert.equal(await p.getByText('read_0', { exact: true }).count(), 2)
  await search.fill('CHAPTER 22')
  await row.getByText('read_22', { exact: true }).waitFor()
  await search.fill('文档')
  await row.getByRole('button', { name: '刷新工具与资源' }).click()
  await row.getByText('read_new').waitFor()
  assert.deepEqual(changes, [{ kind: 'refresh', id: a.id, revision: a.revision, confirmed: true }])
})

test('远程编辑保留旧式 SSE、普通值和变量引用，密钥只在确认测试时提交，解锁后能忘记', async (t) => {
  const { window } = await bench(t, undefined, { projectAccess: 'write' })
  const p = await window(1180)
  const definition = server()
  const changes = await view(p, [definition], (action) => {
    if (action.kind === 'edit')
      Object.assign(definition, action.config, { id: 'edited', revision: 'version-2' })
    if (action.kind === 'test') definition.auth = { remembered: { locked: true } }
    if (action.kind === 'unlock') definition.auth = { remembered: { locked: false } }
    if (action.kind === 'forget') delete definition.auth
  })
  await settings(p)
  await click(p, '编辑服务')
  await p.getByLabel('连接方式').selectOption('sse')
  await click(p, '认证与请求头')
  await p.getByLabel('Bearer 令牌').selectOption('env')
  await p.getByLabel('来源环境变量名').fill('DOCS_TOKEN')
  await click(p, '添加请求头')
  await p.getByLabel('请求头名称').fill('Content_Length')
  assert.ok(await button(p, '保存更改').isDisabled())
  await p.getByLabel('请求头名称').fill('CONTEXT7_API_KEY')
  assert.equal(await p.getByLabel('值的来源').locator('option[value="literal"]').isDisabled(), false)
  await p.getByLabel('值的来源').selectOption('literal')
  await p.getByLabel('明文值').fill('synthetic-visible-value')
  await p.getByText('明文会保存到定义文件，可能被提交到 git。').waitFor()
  await p.getByLabel('值的来源').selectOption('secret')
  await click(p, '添加请求头')
  await p.getByLabel('请求头名称').last().fill('X-Channel')
  await p.getByLabel('值的来源').last().selectOption('literal')
  await p.getByLabel('明文值').last().fill('sandbox')
  await click(p, '添加请求头')
  await p.getByLabel('请求头名称').last().fill('Authorization')
  await p.getByLabel('值的来源').last().selectOption('literal')
  await p.getByLabel('明文值').last().fill('Basic dXNlcjpwYXNz')
  await submit(p, '编辑 MCP 服务', '保存更改')
  const config = {
    ...remote,
    legacySse: true,
    bearer: { kind: 'env', name: 'DOCS_TOKEN' },
    headers: {
      CONTEXT7_API_KEY: { kind: 'secret' },
      'X-Channel': { kind: 'literal', value: 'sandbox' },
      Authorization: { kind: 'literal', value: 'Basic dXNlcjpwYXNz' },
    },
  }
  assert.deepEqual(changes, [{ kind: 'edit', id: 'docs', config, confirmed: true }])
  const passphrase = 'synthetic-unlock-phrase'
  const token = 'synthetic-header-value'
  await click(p, '测试连接')
  assert.equal(await p.getByLabel(/临时 Bearer/).count(), 0)
  await p.getByLabel(/填写 CONTEXT7_API_KEY/).fill(token)
  await p.getByLabel(/加密记住凭据/).check()
  await p.getByLabel(/加密口令/).fill(passphrase)
  await click(p, '确认测试')
  await click(p, '解锁凭据')
  await noEcho(p, token, passphrase)
  await p.getByLabel(/加密口令/).fill(passphrase)
  await submit(p, '解锁凭据')
  await p.getByText('凭据已解锁').waitFor()
  await click(p, '忘记凭据')
  await submit(p, '忘记凭据')
  const target = { id: 'edited', revision: 'version-2', confirmed: true }
  assert.deepEqual(changes.slice(1), [
    { kind: 'test', ...target, secrets: { CONTEXT7_API_KEY: token }, remember: true, passphrase },
    { kind: 'unlock', ...target, passphrase },
    { kind: 'forget', ...target },
  ])
  await noEcho(p, token, passphrase)
})

test('OAuth 预注册密钥需绑定完整 issuer，开始响应前可取消，新请求只认本次授权', async (t) => {
  const { window } = await bench(t, undefined, { projectAccess: 'write', browserLocale: 'en-US' })
  const p = await window(1180)
  const docs = server()
  const changes = await view(p, [docs], (action) => {
    if (action.kind === 'logout') delete docs.auth
  })
  const flows: McpOAuthRequest[] = []
  const wait = Promise.withResolvers<void>()
  const address = 'http://127.0.0.1:12345/authorize?state=local-only'
  await p
    .context()
    .route(address, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Local authorization</title>' }),
    )
  await p.route('**/v1/mcp/oauth', async (route) => {
    const body: McpOAuthRequest = route.request().postDataJSON()
    flows.push(body)
    if (flows.length === 1) await wait.promise
    else docs.auth = { oauth: { flowId: body.flowId, status: 'pending' } }
    await route.fulfill({ json: { flowId: body.flowId, authorizationUrl: address } })
  })
  await settings(p, true)
  await p.setViewportSize({ width: 320, height: 720 })
  const authorize = 'Authorize with OAuth'
  await click(p, authorize)
  try {
    await click(p, 'Start authorization')
    await t.waitFor(() => assert.equal(flows.length, 1))
    await click(p, 'Cancel authorization')
    await t.waitFor(() =>
      assert.deepEqual(changes, [
        { kind: 'cancelOAuth', id: docs.id, flowId: flows[0].flowId, confirmed: true },
      ]),
    )
  } finally {
    wait.resolve()
  }
  await click(p, authorize)
  await p.getByText('Registered client and scopes').click()
  const secret = p.getByLabel('Client secret (optional)')
  const issuer = p.getByLabel('Full issuer URL')
  await p.getByLabel('Client ID').fill('example')
  assert.ok(await secret.isDisabled())
  await issuer.fill('https://example.org/issuer')
  await secret.fill('discard-on-change')
  await issuer.fill('https://example.org/issuer/two')
  assert.equal(await secret.inputValue(), '')
  await secret.fill('synthetic-client-secret')
  await click(p, 'Start authorization')
  await button(p, 'Open authorization page').waitFor()
  await fits(p)
  assert.notEqual(flows[0].flowId, flows[1].flowId)
  assert.deepEqual(flows[1], {
    id: docs.id,
    revision: docs.revision,
    flowId: flows[1].flowId,
    clientId: 'example',
    clientSecret: 'synthetic-client-secret',
    issuer: 'https://example.org/issuer/two',
    confirmed: true,
  })
  await noEcho(p, 'synthetic-client-secret', 'state=local-only')
  const opened = p.context().waitForEvent('page')
  await click(p, 'Open authorization page')
  const auth = await opened
  await auth.waitForURL(address)
  assert.equal(await auth.evaluate(() => globalThis.opener === null && !document.referrer), true)
  await auth.close()
  docs.auth = { oauth: { status: 'authorized', remembered: false, flowId: flows[1].flowId } }
  await p.getByText('Authorized with OAuth').waitFor()
  await click(p, 'Sign out of OAuth')
  await submit(p, 'Sign out of OAuth')
  assert.deepEqual(
    changes.map((x) => x.kind),
    ['cancelOAuth', 'logout'],
  )
})

test('OAuth 发现和回调失败后可在同一弹窗显式重试，退出后焦点回到服务', async (t) => {
  const oauth = await oauthProvider()
  t.after(oauth.close)
  const { window, app } = await bench(t, undefined, { projectAccess: 'trusted' })
  const p = await window(1180)
  await settings(p)
  await click(p, '添加服务')
  await p.getByLabel('服务名称').fill('示例图书馆')
  await p.getByLabel('服务地址').fill(oauth.url)
  await submit(p, '添加 MCP 服务', '添加服务')
  await p.setViewportSize({ width: 360, height: 750 })
  await click(p, 'OAuth 授权')
  const modal = dialog(p, 'OAuth 授权')
  const issuerError = modal.getByRole('alert').filter({ hasText: 'OAuth 授权失败' })
  oauth.options.pkce = false
  await click(p, '开始授权')
  await issuerError.waitFor()
  assert.equal(oauth.at('/token').length, 0)
  oauth.options.pkce = true
  for (const redirect of [true, false]) {
    oauth.options.redirect = redirect
    const started = p.waitForResponse('**/v1/mcp/oauth')
    await click(p, '开始授权')
    assert.equal((await started).status(), 200)
    await button(p, '打开授权页').waitFor()
    await fits(p)
    const popup = p.context().waitForEvent('page')
    await click(p, '打开授权页')
    const auth = await popup
    await auth.waitForLoadState()
    assert.equal(await auth.evaluate(() => !globalThis.opener && !document.referrer), true)
    await auth.close()
    if (redirect) await issuerError.waitFor()
  }
  await modal.waitFor({ state: 'detached' })
  await p.getByText('已通过 OAuth 授权').waitFor()
  assert.equal(oauth.at('/token').length, 2)
  assert.equal(app.mcp.view().servers[0].status, 'disabled')
  await noEcho(p, credentials.code, credentials.token, credentials.refresh)
  await click(p, '退出 OAuth')
  await submit(p, '退出 OAuth')
  assert.equal(app.mcp.view().servers[0].auth?.oauth, undefined)
  assert.ok(await p.getByRole('region', { name: '示例图书馆' }).evaluate((el) => el.matches(':focus')))
})

test('真实导入的明文请求头原样保留，秘密槽在连接时提供，解锁和忘记后焦点回到服务', async (t) => {
  const service = await endpoint(t)
  const { window, app } = await bench(t, undefined, { projectAccess: 'trusted' })
  const p = await window(1180)
  const key = 'synthetic-example-only'
  const secret = 'synthetic-secret-entry'
  const passphrase = 'synthetic-passphrase'
  const source = {
    url: service.target.url,
    headers: { CONTEXT7_API_KEY: key, 'X-Secret': '$' + '{input:token}' },
  }
  await globalSettings(p)
  await click(p, '导入配置')
  await p.getByLabel(/粘贴配置/).fill(JSON.stringify({ mcpServers: { 资料库: source } }))
  await click(p, '预览')
  await p.getByRole('checkbox', { name: /导入.*资料库/ }).check()
  assert.ok((await dialog(p, '导入配置').innerText()).includes(key))
  await submit(p, '导入配置', '导入 1 项')
  assert.equal(service.log.length, 0)
  await click(p, '导出配置')
  await click(p, '预览')
  const output = await dialog(p, '导出配置').locator('pre').innerText()
  assert.equal(JSON.parse(output).mcpServers.资料库.headers.CONTEXT7_API_KEY, key)
  assert.equal(JSON.parse(output).mcpServers.资料库.headers['X-Secret'], '$' + '{TREES_MCP_SECRET_1}')
  await p.keyboard.press('Escape')
  await p.keyboard.press('Escape')
  await settings(p)
  await click(p, '测试连接')
  await p.getByLabel(/填写 X-Secret/).fill(secret)
  await p.getByLabel(/加密记住凭据/).check()
  await p.getByLabel(/加密口令/).fill(passphrase)
  await click(p, '确认测试')
  await p.getByText('已测试 · 未启用').waitFor()
  await click(p, '启用')
  await click(p, '确认启用')
  await p.getByText('已启用', { exact: true }).waitFor()
  assert.deepEqual(service.methods(), ['server/discover', 'tools/list', 'server/discover', 'tools/list'])
  assert.ok(
    service.log.every((r) => r.headers.context7_api_key === key && r.headers['x-secret'] === secret),
  )
  await p.setViewportSize({ width: 320, height: 710 })
  const search = p.getByRole('searchbox', { name: '搜索服务或工具' })
  await search.fill('readDoc')
  await click(p, '停用')
  await p.getByText('没有匹配项').waitFor()
  assert.ok(await search.evaluate((el) => el.matches(':focus')))
  await search.fill('')
  await click(p, '解锁凭据')
  await p.getByLabel(/加密口令/).fill(passphrase)
  await submit(p, '解锁凭据')
  const card = p.getByRole('region', { name: '资料库' })
  await card.getByText('凭据已解锁').waitFor()
  assert.ok(await card.evaluate((el) => el.matches(':focus')))
  await click(p, '忘记凭据')
  await submit(p, '忘记凭据')
  assert.equal(app.mcp.view().servers[0].auth?.remembered, undefined)
  assert.ok(await card.evaluate((el) => el.matches(':focus')))
  await noEcho(p, secret, passphrase)
})

test('无效的旧配置允许重新填写、移除或导入替换，导出不包含原条目', async (t) => {
  const service = await endpoint(t)
  const { window, home, app } = await bench(t, undefined, { projectAccess: 'trusted' })
  const file = join(home, '.trees', 'mcp-global.json')
  const secret = 'synthetic-hidden-value'
  const command = 'hidden-legacy-command'
  const flags = ['--private-key', '--secret-access-key', '--secret-key', '--access-key', '--passwd']
  const legacy = flags.map((flag, i) => ({
    id: randomUUID(),
    config: {
      name: '旧资料 ' + (i + 1),
      transport: 'stdio',
      command: './' + command,
      args: [flag, secret],
    },
  }))
  const unsafeName = {
    id: randomUUID(),
    config: {
      name: 'A/B ' + secret,
      transport: 'http',
      url: 'file:///hidden-old-path',
    },
  }
  const safe = { id: randomUUID(), config: { name: '正常资料', ...service.target } }
  const before = JSON.stringify([safe, ...legacy, unsafeName])
  writeFileSync(file, before, { flag: 'wx', mode: 0o600 })
  const p = await window(1180)
  const hidden = () => noEcho(p, secret, command, 'hidden-old-path', unsafeName.config.name)
  await globalSettings(p)
  const card = p.getByRole('region', { name: '旧资料 1', exact: true })
  await card.waitFor()
  assert.equal(await card.getByRole('button').count(), 2)
  assert.equal(await p.getByText('配置格式无效，请重新填写', { exact: true }).count(), 6)
  const http = p.getByRole('region', { name: 'MCP ' + unsafeName.id })
  assert.equal(await http.getByRole('button').count(), 2)
  await hidden()
  await p.keyboard.press('Escape')
  await settings(p)
  await card.waitFor()
  assert.equal(await card.getByRole('button').count(), 0)
  await hidden()
  const normal = p.getByRole('region', { name: '正常资料' })
  await normal.getByRole('button', { name: '启用' }).click()
  await click(p, '确认启用')
  await normal.getByText('已启用', { exact: true }).waitFor()
  await p.keyboard.press('Escape')
  await globalSettings(p)
  assert.equal(await normal.getByText('已启用', { exact: true }).count(), 0)
  await click(p, '导出配置')
  const checked = dialog(p, '导出配置').getByRole('checkbox')
  assert.equal(await checked.count(), 1)
  assert.ok(await checked.isChecked())
  await click(p, '预览')
  const output = await dialog(p, '导出配置').locator('pre').innerText()
  assert.deepEqual(Object.keys(JSON.parse(output).mcpServers), ['正常资料'])
  await hidden()
  await p.keyboard.press('Escape')
  await click(p, '导入配置')
  const entry = { url: service.target.url }
  const mcpServers = { '旧资料 1': entry, 新资料: entry }
  await p.getByLabel(/粘贴配置/).fill(JSON.stringify({ mcpServers }))
  await click(p, '预览')
  const modal = dialog(p, '导入配置')
  const replace = modal.getByRole('checkbox', { name: /旧资料 1/ })
  assert.equal(await replace.isDisabled(), false)
  assert.equal(await modal.locator('input[type=checkbox]:disabled').count(), 0)
  await replace.check()
  await hidden()
  await submit(p, '导入配置', '导入 2 项')
  const afterImport = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(afterImport.length, 8)
  assert.notEqual(afterImport[1].id, legacy[0].id)
  assert.equal(afterImport[1].config.name, '旧资料 1')
  assert.equal(afterImport[1].config.url, service.target.url)
  assert.deepEqual(afterImport.slice(2, 7), [legacy[1], legacy[2], legacy[3], legacy[4], unsafeName])
  assert.equal(afterImport[7].config.name, '新资料')
  await p.setViewportSize({ width: 340, height: 740 })
  await fits(p)
  const second = p.getByRole('region', { name: '旧资料 2', exact: true })
  await second.getByRole('button', { name: '重新填写' }).click()
  const form = dialog(p, '重新填写')
  assert.equal(await form.getByLabel('服务名称').inputValue(), '')
  assert.equal(await form.locator('textarea').inputValue(), '')
  assert.ok(await button(p, '保存更改').isDisabled())
  await hidden()
  await form.getByLabel('服务名称').fill('已修正')
  await form.getByRole('combobox').first().selectOption('http')
  await form.getByLabel('服务地址').fill(service.target.url)
  await submit(p, '重新填写', '保存更改')
  await p.getByRole('region', { name: '已修正' }).getByRole('button', { name: '编辑服务' }).waitFor()
  await http.getByRole('button', { name: '移除' }).click()
  await hidden()
  await submit(p, '移除', '确认移除')
  const { servers } = app.mcp.view()
  assert.equal(servers.filter((s) => s.invalidDefinition).length, 3)
  assert.ok(!servers.some((s) => s.id === legacy[1].id || s.id === unsafeName.id))
  await p.keyboard.press('Escape')
  await p.setViewportSize({ width: 1180, height: 900 })
  await settings(p)
  await p.getByRole('region', { name: '已修正' }).getByRole('button', { name: '启用' }).waitFor()
  assert.ok(await normal.getByText('已启用', { exact: true }).isVisible())
  assert.deepEqual(service.methods(), ['server/discover', 'tools/list'])
})

function library() {
  return server({
    status: 'enabled',
    catalog: {
      resources: [{ name: '手册', uri: 'docs://guide' }],
      templates: [
        {
          name: '阅读章节',
          uriTemplate: 'docs://guide/{id}',
          arguments: [{ name: 'id', required: true }],
        },
      ],
      prompts: [{ name: '复核主题', arguments: [{ name: 'topic', required: true }] }],
    },
  })
}
async function browse(page: Page) {
  await click(page, '添加引用、命令或技能')
  await click(page, 'MCP 资源与提示模板')
  await page.getByLabel('搜索资源、地址或提示模板').waitFor()
}

test('两个分支逆序预览，插入限本分支，保留已有引用、附件、草稿和光标，不发送消息', async (t) => {
  const { window, app, provider } = await bench(t, undefined, { projectAccess: 'write' })
  const s = await app.sessions.create({ name: '检查' })
  const { branchId } = await s.fork({ from: { start: s.initialBranchId }, name: '复核分支' })
  const a = await window(1180),
    b = await window(1180)
  await click(b, '复核分支')
  await branchHeading(b, '复核分支').waitFor()
  await b.setViewportSize({ width: 320, height: 720 })
  const hold = Promise.withResolvers<void>()
  const requests: McpContentRequest[] = []
  for (const p of [a, b]) {
    await view(p, [library()])
    await p.route('**/v1/mcp/content', async (route) => {
      const body: McpContentRequest = route.request().postDataJSON()
      requests.push(body)
      const first = body.branch === s.initialBranchId
      if (first) await hold.promise
      await route.fulfill({
        json: {
          ...body,
          kind: body.selection.kind,
          server: '文档',
          name: first ? '阅读章节' : '复核主题',
          uri: first ? 'docs://guide/42' : undefined,
          text: first ? '章节 A' : '<b>主题 B</b>',
        },
      })
    })
  }
  const draft = message(a)
  await draft.fill('请核对 @')
  await a.locator('.suggestions').getByText('复核分支', { exact: true }).click()
  await draft.evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['review'], 'review.txt', { type: 'text/plain' }))
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  })
  await a.locator('.attachment-item:not([data-status])').waitFor()
  await draft.press('Home')
  await draft.press('ArrowRight')
  await browse(a)
  await a.getByLabel('搜索资源、地址或提示模板').fill('章节')
  await a.getByRole('button', { name: /阅读章节/ }).click()
  assert.ok(await button(a, '预览').isDisabled())
  await a.getByLabel(/id · 必填/).fill('42')
  try {
    await click(a, '预览')
    await t.waitFor(() => assert.equal(requests.length, 1))
    assert.ok(await a.getByLabel(/id · 必填/).isDisabled())
    await message(b).fill('原文 B')
    await browse(b)
    await b.getByRole('combobox', { name: '类型', exact: true }).selectOption('prompt')
    await b.getByRole('button', { name: /复核主题/ }).click()
    await b.getByLabel(/topic · 必填/).fill('orders')
    await click(b, '预览')
    await b.getByText('<b>主题 B</b>', { exact: true }).waitFor()
    await fits(b)
    assert.equal(await message(b).inputValue(), '原文 B')
    await click(b, '插入草稿')
    await b.getByRole('dialog').waitFor({ state: 'hidden' })
    assert.equal(await message(b).inputValue(), '原文 B\n\nMCP 来源 · 文档 · 复核主题\n<b>主题 B</b>')
    assert.equal(await draft.inputValue(), '请核对 @复核分支 ')
  } finally {
    hold.resolve()
  }
  await click(a, '插入草稿')
  await a.getByRole('dialog').waitFor({ state: 'hidden' })
  await a.keyboard.insertText('续')
  assert.equal(
    await draft.inputValue(),
    '请\n\nMCP 来源 · 文档 · 阅读章节\ndocs://guide/42\n章节 A\n\n续核对 @复核分支 ',
  )
  await a.getByRole('button', { name: '移除 review.txt' }).waitFor()
  await a
    .locator('.compose .chips')
    .getByText(/复核分支/)
    .waitFor()
  assert.deepEqual(
    requests.map((x) => [x.sessionId, x.branch, x.selection]),
    [
      [
        s.id,
        s.initialBranchId,
        { kind: 'template', uriTemplate: 'docs://guide/{id}', arguments: { id: '42' } },
      ],
      [s.id, branchId, { kind: 'prompt', name: '复核主题', arguments: { topic: 'orders' } }],
    ],
  )
  assert.notEqual(requests[0].requestId, requests[1].requestId)
  assert.equal(provider.packets.length, 0)
  assert.deepEqual(await s.history({ current: s.initialBranchId }), [])
})

test('撤销资源请求后切换分支，迟到结果、错误目标和过期版本都不能插入；降权清除预览', async (t) => {
  const { window, app, provider } = await bench(t, undefined, { projectAccess: 'trusted' })
  const s = await app.sessions.create({ name: '资料' })
  await s.fork({ from: { start: s.initialBranchId }, name: '分支乙' })
  const p = await window(1180)
  const other = await window(1180)
  const docs = library()
  await view(p, [docs])
  const hold = Promise.withResolvers<void>()
  const reads: McpContentRequest[] = []
  const cancelled: unknown[] = []
  await p.route('**/v1/mcp/cancel', (r) => {
    cancelled.push(r.request().postDataJSON())
    return r.fulfill({ json: { ok: true } })
  })
  await p.route('**/v1/mcp/content', async (route) => {
    const body: McpContentRequest = route.request().postDataJSON()
    const n = reads.push(body)
    if (n === 1) await hold.promise
    if (n === 2) return route.fulfill({ status: 400, json: { code: 'mcp_unsupported_content' } })
    await route.fulfill({
      json: {
        ...body,
        kind: 'resource',
        server: '文档',
        name: '手册',
        uri: 'docs://guide',
        text: '预览 ' + n,
        requestId: n === 3 ? 'wrong' : body.requestId,
      },
    })
  })
  async function read() {
    await browse(p)
    await p.getByRole('button', { name: /手册/ }).click()
    await click(p, '预览')
  }
  await message(p).fill('保留甲')
  try {
    await read()
    await t.waitFor(() => assert.equal(reads.length, 1))
    await p.keyboard.press('Escape')
    await t.waitFor(() => assert.deepEqual(cancelled, [{ id: docs.id, requestId: reads[0].requestId }]))
    await click(p, '分支乙')
    await branchHeading(p, '分支乙').waitFor()
    await message(p).fill('保留乙')
  } finally {
    hold.resolve()
  }
  await read()
  await p.getByRole('alert').filter({ hasText: '二进制' }).waitFor()
  await click(p, '预览')
  await p.getByRole('alert').filter({ hasText: '变更' }).waitFor()
  assert.equal(await p.getByText(/预览 [13]/).count(), 0)
  await click(p, '预览')
  await p.getByText('预览 4').waitFor()
  docs.revision = 'new'
  await click(p, '插入草稿')
  await p.getByRole('alert').filter({ hasText: '变更' }).waitFor()
  assert.equal(await message(p).inputValue(), '保留乙')
  await p.keyboard.press('Escape')
  await read()
  await p.getByText('预览 5').waitFor()
  await click(other, '已信任')
  await click(other, '改为只读')
  await click(other, '确认改为只读')
  await button(p, '项目只读').waitFor()
  assert.equal(await p.getByRole('dialog').count(), 0)
  assert.equal(await message(p).inputValue(), '保留乙')
  await click(p, '起始分支')
  await branchHeading(p, '起始分支').waitFor()
  assert.equal(await message(p).inputValue(), '保留甲')
  assert.equal(provider.packets.length, 0)
})

async function disableFiltered(t: TestContext, first: 'GET' | 'POST', moved: boolean) {
  const service = await endpoint(t)
  const { window, app } = await bench(t, undefined, { projectAccess: 'trusted' })
  const {
    servers: [server],
  } = await app.mcp.change({
    kind: 'add',
    scope: 'global',
    confirmed: true,
    config: { name: '资料库', ...service.target },
  })
  await app.mcp.change({ kind: 'enable', id: server.id, confirmed: true })
  const p = await window(1180)
  await settings(p)
  await button(p, '停用').waitFor()
  await p.setViewportSize({ width: 320, height: 710 })
  const search = p.getByRole('searchbox', { name: '搜索服务或工具' })
  await search.fill('readDoc')
  const tab = button(p, 'MCP')
  const ready = button(p, '添加服务').and(p.locator(':enabled'))
  const empty = p.getByText('没有匹配项')
  const reading = Promise.withResolvers<void>()
  const disabled = Promise.withResolvers<number>()
  const read = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<void>()
  // The host commits the disable and notifies the page. Hold both the reply
  // and the resulting reads until the two requests actually overlap.
  await p.route('**/v1/mcp', async (route) => {
    if (route.request().method() === 'GET') {
      reading.resolve()
      await read.promise
      return route.continue()
    }
    const response = await route.fetch()
    disabled.resolve(response.status())
    await reply.promise
    await route.fulfill({ response })
  })
  const target = moved ? tab : search
  try {
    await click(p, '停用')
    assert.equal(await disabled.promise, 200)
    await reading.promise
    assert.equal(app.mcp.view().servers[0].status, 'disabled')
    if (first === 'POST') {
      reply.resolve()
      await ready.waitFor()
      assert.equal(await empty.count(), 0)
    }
    if (moved) await tab.focus()
    read.resolve()
    await empty.waitFor()
    assert.ok(await target.evaluate((el) => el.matches(':focus')))
  } finally {
    read.resolve()
    reply.resolve()
  }
  await ready.waitFor()
  assert.ok(await target.evaluate((el) => el.matches(':focus')))
  assert.deepEqual(service.methods(), ['server/discover', 'tools/list'])
}

for (const first of ['GET', 'POST'] as const) {
  test(`停用后筛选结果消失时搜索框立即获焦（${first} 先返回）`, (t) => disableFiltered(t, first, false))
  test(`停用后筛选结果消失时保留用户移到页签的焦点（${first} 先返回）`, (t) =>
    disableFiltered(t, first, true))
}
