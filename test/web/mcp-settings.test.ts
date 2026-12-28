import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import type { APIResponse, Page } from 'playwright-core'
import { projectPath } from '../../src/server/projects.ts'
import { bench, button, click } from '../support/browser.ts'
import { books } from '../support/mcp.ts'

test('全局 MCP 的添加和导入弹窗不允许切换范围，同名私有服务不参与预览', async (t) => {
  const { app, window, workspace } = await bench(t, undefined, { projectAccess: 'write' })
  await app.mcp.change({
    kind: 'add',
    confirmed: true,
    config: { name: 'Private Alpha', transport: 'http', url: 'https://example.org/private' },
  })
  const page = await window(1180)
  await click(page, '设置')
  const paths = new Set<string>()
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.includes('/mcp')) paths.add(path)
  })
  await click(page, 'MCP')
  await button(page, '添加服务').and(page.locator(':enabled')).waitFor()
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  for (const action of ['添加服务', '导入配置']) {
    await click(page, action)
    const form = page.getByRole('dialog').last()
    assert.equal(await form.getByRole('button', { name: /当前项目|本项目|全局/ }).count(), 0)
    assert.doesNotMatch(await form.innerText(), /Private Alpha|Atlas Web/)
    if (action === '添加服务') {
      await form.getByLabel('服务名称').fill('Private Alpha')
      await form.getByLabel('服务地址').fill('https://example.org/shared')
      assert.ok(await form.getByRole('button', { name: action }).isEnabled())
    } else {
      await form
        .getByLabel(/粘贴配置/)
        .fill('{"mcpServers":{"Private Alpha":{"url":"https://example.org/shared"}}}')
      const preview = page.waitForResponse('**/v1/global/mcp/preview')
      await click(page, '预览')
      const response = await preview
      assert.equal(response.request().headers()['x-trees-workspace'], undefined)
      assert.ok(response.request().headers()['x-trees-grant'])
      const [item] = (await response.json()).items
      assert.equal(item.otherScopeId, undefined)
      assert.equal(item.conflictId, undefined)
      const choice = form.getByRole('checkbox', { name: /导入.*Private Alpha/ })
      assert.ok(await choice.isChecked())
    }
    assert.doesNotMatch(await form.innerText(), /example.org\/private|Atlas Web/)
    await page.keyboard.press('Escape')
  }
  assert.deepEqual([...paths], ['/v1/global/mcp', '/v1/global/mcp/preview'])
  const content = await settings.innerText()
  assert.doesNotMatch(content, /Private Alpha|example.org\/private|Atlas Web/)
  assert.ok(!content.includes(workspace))
  assert.equal(app.mcp.view().servers.length, 1)
})

test('英文全局编辑和移除按已核对的版本提交，不沿用项目的连接、凭据或权限', async (t) => {
  const service = await books(t, () => 'ok')
  const { app, window } = await bench(t, undefined, { projectAccess: 'write', browserLocale: 'en-US' })
  const page = await window(1180)
  const name = 'Shared books'
  const config = { name, transport: 'http', url: service.url }
  const writes: unknown[] = []
  const workspaceHeaders: (string | undefined)[] = []
  page.on('request', (request) => {
    if (!new URL(request.url()).pathname.includes('/mcp')) return
    workspaceHeaders.push(request.headers()['x-trees-workspace'])
    if (request.method() === 'POST') writes.push(request.postDataJSON())
  })
  async function open() {
    await click(page, 'Settings')
    const loaded = page.waitForResponse('**/v1/global/mcp')
    await click(page, 'MCP')
    const response = await loaded
    await button(page, 'Add server').and(page.locator(':enabled')).waitFor()
    return (await response.json()).servers
  }
  await open()
  await click(page, 'Add server')
  const add = page.getByRole('dialog', { name: 'Add MCP server' })
  await add.getByLabel('Server name').fill(name)
  await add.getByLabel('Server URL').fill(service.url)
  await add.getByRole('button', { name: 'Add server' }).press('Enter')
  const row = page.getByRole('region', { name })
  await row.waitFor()
  const global = { confirmed: true, scope: 'global' }
  assert.deepEqual(writes, [{ ...global, kind: 'add', config }])
  assert.deepEqual(service.methods, [])
  await page.keyboard.press('Escape')
  const [definition] = app.mcp.view().servers
  await app.mcp.change({ kind: 'enable', id: definition.id, confirmed: true })
  assert.equal(app.mcp.view().servers[0].status, 'enabled')
  const [initial] = await open()
  assert.equal(initial.id, definition.id)
  assert.ok(initial.revision)
  assert.equal(initial.status, 'disabled')
  assert.deepEqual(initial.tools, [])
  assert.equal(initial.auth, undefined)
  assert.equal(initial.policy, undefined)
  assert.equal(await row.getByRole('button').count(), 2)
  assert.doesNotMatch(await row.innerText(), /Enabled|Disabled|Find a book|OAuth/)
  await click(page, 'Edit server')
  const edit = page.getByRole('dialog', { name: 'Edit MCP server' })
  await edit.getByText(/disconnect every project/).waitFor()
  const url = service.url + '/new'
  await edit.getByLabel('Server URL').fill(url)
  const edited = page.waitForResponse((r) => r.request().postDataJSON()?.kind === 'edit')
  await click(page, 'Save changes')
  const [updated] = (await (await edited).json()).servers
  await row.getByText(url, { exact: true }).waitFor()
  assert.notEqual(updated.id, initial.id)
  assert.ok(updated.revision)
  assert.equal(app.mcp.view().servers[0].status, 'disabled')
  await click(page, 'Remove')
  await page.getByText(/disconnects all projects/).waitFor()
  await click(page, 'Confirm removal')
  await row.waitFor({ state: 'detached' })
  assert.deepEqual(writes.slice(1), [
    { ...global, kind: 'edit', id: initial.id, revision: initial.revision, config: { ...config, url } },
    { ...global, kind: 'remove', id: updated.id, revision: updated.revision },
  ])
  assert.ok(workspaceHeaders.every((header) => header === undefined))
  assert.deepEqual(app.mcp.view().servers, [])
  assert.deepEqual(service.methods, ['server/discover', 'tools/list'])
})

test('同名项目的导入、修正和认证绑定侧栏目标，另一窗口撤销写入时清空旧弹窗', async (t) => {
  const { app, home, server, window } = await bench(t, undefined, { projectAccess: 'write' })
  const page = await window(1180)
  const other = await window(1180)
  await button(page, '项目设置 Atlas Web').waitFor()
  const folder = join(home, 'blue', 'Atlas Web')
  mkdirSync(folder, { recursive: true })
  const target = await server.terminal(projectPath(folder), 'write')
  const entry = '项目设置 blue/Atlas Web'
  const routes: string[] = []
  const wrong: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (!path.includes('/mcp')) return
    const headers = request.headers()
    if (headers['x-trees-workspace'] !== target.id || headers['x-trees-grant'] !== target.grant)
      wrong.push(path)
    if (request.method() === 'POST') routes.push(path)
  })
  await click(page, entry)
  await click(page, 'MCP')
  await click(page, '导入配置')
  const modal = page.getByRole('dialog', { name: '导入配置' })
  await modal.getByText(target.root, { exact: true }).waitFor()
  await page.getByLabel(/粘贴配置/).fill('{"mcpServers":{"Demo":{"url":"https://example.org"}}}')
  await click(page, '预览')
  await click(page, '修正配置')
  const repair = page.getByRole('dialog', { name: '修正配置' })
  await repair.getByText(target.root, { exact: true }).waitFor()
  await repair.getByLabel('服务名称').fill('Blue library')
  await click(page, '应用修正')
  const include = modal.getByRole('checkbox', { name: /Blue library/ })
  assert.equal(await include.isChecked(), false)
  await include.check()
  await click(page, '导入 1 项')
  const row = page.getByRole('region', { name: 'Blue library' })
  await row.getByRole('button', { name: '测试连接' }).click()
  const confirm = page.getByRole('dialog', { name: '测试连接' })
  await confirm.getByText(target.root, { exact: true }).waitFor()
  await confirm.getByLabel(/临时 Bearer/).fill('synthetic-blue-only')
  await click(other, entry)
  await click(other, '改为只读')
  await click(other, '确认改为只读')
  await page
    .getByRole('status')
    .filter({ hasText: 'blue/Atlas Web' })
    .filter({ hasText: /已改为只读|项目或权限已变更/ })
    .waitFor()
  await confirm.waitFor({ state: 'detached' })
  assert.equal(await page.locator('dialog[open], input[type=password]').count(), 0)
  assert.deepEqual(app.mcp.view().servers, [])
  assert.deepEqual(wrong, [])
  assert.deepEqual(routes, ['/v1/mcp/preview', '/v1/mcp'])
})

// Commit on the real host. Only the first window's HTTP reply is delayed.
async function delayWrite(page: Page, path: string) {
  const release = Promise.withResolvers<void>()
  const received = Promise.withResolvers<APIResponse>()
  await page.route('**' + path, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const response = await route.fetch()
    received.resolve(response)
    await release.promise
    await route.fulfill({ response })
  })
  return { received: received.promise, release: release.resolve }
}

async function lateAdd(t: TestContext, global: boolean) {
  const { app, window } = await bench(t, undefined, { projectAccess: 'write' })
  const first = await window(1180)
  const second = await window(1180)
  const path = global ? '/v1/global/mcp' : '/v1/mcp'
  const writes: string[] = []
  for (const page of [first, second]) {
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === path) writes.push(r.postDataJSON().kind)
    })
    await click(page, global ? '设置' : '项目设置 Atlas Web')
    await click(page, 'MCP')
    await button(page, '添加服务').and(page.locator(':enabled')).waitFor()
  }
  const { received, release } = await delayWrite(first, path)
  const add = first.getByRole('dialog', { name: '添加 MCP 服务' })
  // A native modal makes the settings underneath inert, but their list still updates.
  const row = first.locator('.mcp-server').filter({ hasText: 'Delayed' })
  const other = second.getByRole('region', { name: 'Delayed' })
  try {
    await click(first, '添加服务')
    await add.getByLabel('服务名称').fill('Delayed')
    await add.getByLabel('服务地址').fill('https://example.org/mcp')
    await add.getByRole('button', { name: '添加服务' }).click()
    const response = await received
    assert.equal(response.status(), 200)
    assert.equal((await response.json()).servers[0].name, 'Delayed')
    await row.waitFor()
    await other.getByRole('button', { name: '移除' }).click()
    await click(second, '确认移除')
    await other.waitFor({ state: 'detached' })
    await row.waitFor({ state: 'detached' })
    assert.deepEqual(app.mcp.view().servers, [])
  } finally {
    release()
  }
  await add.waitFor({ state: 'detached' })
  assert.equal(await row.count(), 0)
  assert.ok(await button(first, '添加服务').evaluate((el) => el.matches(':focus')))
  assert.equal(await first.getByRole('alert').count(), 0)
  assert.deepEqual(writes, ['add', 'remove'])
  assert.deepEqual(app.mcp.view().servers, [])
}

test('全局 MCP 的新增回执迟到，不能恢复另一窗口已移除的服务', (t) => lateAdd(t, true))

test('项目 MCP 的新增回执迟到，不能恢复另一窗口已移除的服务', (t) => lateAdd(t, false))

test('项目 MCP 的启用回执迟到，不能恢复另一窗口已忘记的凭据或工具', async (t) => {
  const service = await books(t, () => 'ok', 'synthetic-demo')
  const { app, window } = await bench(t, undefined, { projectAccess: 'write' })
  await app.mcp.change({
    kind: 'add',
    confirmed: true,
    config: { name: 'Vault', transport: 'http', url: service.url },
  })
  const first = await window(1180)
  const second = await window(1180)
  const writes: string[] = []
  for (const page of [first, second]) {
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/v1/mcp')
        writes.push(request.postDataJSON().kind)
    })
    await click(page, '项目设置 Atlas Web')
    await click(page, 'MCP')
    await button(page, '启用').waitFor()
  }
  const { received, release } = await delayWrite(first, '/v1/mcp')
  const unlocked = first.getByText('凭据已解锁')
  try {
    await click(first, '启用')
    await first.getByLabel(/临时 Bearer/).fill('synthetic-demo')
    await first.getByLabel(/加密记住凭据/).check()
    await first.getByLabel(/加密口令/).fill('synthetic-unlock-phrase')
    await click(first, '确认启用')
    const response = await received
    assert.equal(response.status(), 200)
    const [enabled] = (await response.json()).servers
    assert.equal(enabled.status, 'enabled')
    assert.equal(enabled.auth.remembered.locked, false)
    assert.ok(enabled.tools.length)
    await unlocked.waitFor()
    await button(first, '取消连接').waitFor()
    await second.getByText('已启用', { exact: true }).waitFor()
    await click(second, '忘记凭据')
    await second
      .getByRole('dialog', { name: '忘记凭据' })
      .getByRole('button', { name: '忘记凭据' })
      .click()
    await second.getByText('已停用', { exact: true }).waitFor()
    await unlocked.waitFor({ state: 'detached' })
    assert.equal(app.mcp.view().servers[0].auth?.remembered, undefined)
  } finally {
    release()
  }
  await button(first, '取消连接').waitFor({ state: 'detached' })
  assert.equal(await unlocked.count(), 0)
  assert.equal(await button(first, '忘记凭据').count(), 0)
  assert.equal(await button(first, '工具权限').count(), 0)
  assert.ok(await first.getByText('已停用', { exact: true }).isVisible())
  assert.equal(app.mcp.view().servers[0].status, 'disabled')
  assert.deepEqual(app.mcp.view().servers[0].tools, [])
  assert.deepEqual(writes, ['enable', 'forget'])
  assert.deepEqual(service.methods, ['server/discover', 'tools/list'])
  assert.deepEqual(service.calls, [])
})

for (const locale of ['zh-CN', 'en-US']) {
  test(`会话的 MCP 资源空状态指向可启用服务的项目设置（${locale}）`, async (t) => {
    const english = locale === 'en-US'
    const { app, window } = await bench(t, undefined, {
      projectAccess: 'write',
      browserLocale: locale,
    })
    await app.sessions.create({ name: 'Demo' })
    await app.mcp.change({
      kind: 'add',
      confirmed: true,
      config: { name: 'Pending', transport: 'http', url: 'https://example.org' },
    })
    const page = await window(1180)
    await click(page, english ? 'Add a reference, command or skill' : '添加引用、命令或技能')
    await click(page, english ? 'MCP resources and prompts' : 'MCP 资源与提示模板')
    const dialog = page.getByRole('dialog')
    const hint = await dialog.getByText(/→ MCP/).innerText()
    assert.equal(
      hint,
      english
        ? 'Enable a server in Project settings → MCP first.'
        : '请先在「项目设置 → MCP」中启用服务。',
    )
    await page.keyboard.press('Escape')
    await click(page, english ? 'Project settings Atlas Web' : '项目设置 Atlas Web')
    await click(page, 'MCP')
    const enable = dialog
      .getByRole('region', { name: 'Pending' })
      .getByRole('button', { name: english ? 'Enable' : '启用', exact: true })
    await enable.waitFor()
    assert.ok(await enable.isEnabled())
    assert.equal(app.mcp.view().servers[0].status, 'disabled')
  })

  test(`全局 MCP 配置达到上限或已被移除时，不提示修改项目权限和工具（${locale}）`, async (t) => {
    const english = locale === 'en-US'
    const { app, window } = await bench(t, undefined, {
      projectAccess: 'write',
      browserLocale: locale,
    })
    await app.mcp.change({
      kind: 'import',
      scope: 'global',
      confirmed: true,
      items: Array.from({ length: 16 }, (_, index) => ({
        config: { name: 'Global ' + index, transport: 'http', url: 'https://example.org/' + index },
      })),
    })
    const first = await window(1180)
    const second = await window(1180)
    const entry = (page: Page) => page.getByRole('region', { name: 'Global 0', exact: true })
    for (const page of [first, second]) {
      await click(page, english ? 'Settings' : '设置')
      await click(page, 'MCP')
      await entry(page).waitFor()
    }
    const add = english ? 'Add server' : '添加服务'
    await click(first, add)
    const modal = first.getByRole('dialog').last()
    const url = modal.getByLabel(english ? 'Server URL' : '服务地址')
    await modal.getByLabel(english ? 'Server name' : '服务名称').fill('Overflow')
    await url.fill('https://example.org')
    await modal.getByRole('button', { name: add }).click()
    const limit = await modal.getByRole('alert').innerText()
    assert.equal(await url.inputValue(), 'https://example.org')
    await first.keyboard.press('Escape')
    await entry(first)
      .getByRole('button', { name: english ? 'Edit server' : '编辑服务' })
      .click()
    await url.fill('https://example.org/change')
    await entry(second)
      .getByRole('button', { name: english ? 'Remove' : '移除' })
      .click()
    await click(second, english ? 'Confirm removal' : '确认移除')
    await entry(second).waitFor({ state: 'detached' })
    await modal.getByRole('button', { name: english ? 'Save changes' : '保存更改' }).click()
    const stale = await modal.getByRole('alert').innerText()
    assert.equal(await url.inputValue(), 'https://example.org/change')
    assert.deepEqual(
      { limit, stale },
      english
        ? {
            limit: 'Global MCP limit reached. Reduce the number or size of the definitions.',
            stale: 'The server, configuration or permissions changed. Refresh and review again.',
          }
        : {
            limit: '全局 MCP 配置已达上限，请减少配置项或缩小配置内容。',
            stale: '服务、配置或权限已变更。请刷新后重新核对。',
          },
    )
    assert.equal(app.mcp.view().servers.length, 15)
  })

  test(`宿主限制全局 MCP 时，不提示修改项目权限（${locale}）`, async (t) => {
    const english = locale === 'en-US'
    const { window } = await bench(t, undefined, { allowEffect: () => false, browserLocale: locale })
    const page = await window(1180)
    await click(page, english ? 'Settings' : '设置')
    const loaded = page.waitForResponse('**/v1/global/mcp')
    await click(page, 'MCP')
    assert.deepEqual(await (await loaded).json(), { code: 'read_only' })
    assert.equal(
      await page.getByRole('dialog').getByRole('alert').innerText(),
      english
        ? 'This host restricts access to global MCP definitions.'
        : '当前宿主限制了对全局 MCP 配置的访问。',
    )
    assert.ok(await button(page, english ? 'Add server' : '添加服务').isDisabled())
  })
}
