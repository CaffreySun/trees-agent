import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Page } from 'playwright-core'
import { bench, button, chooseModel, click, shot } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

const editor = (page: Page) => page.getByRole('textbox', { name: '消息', exact: true })
const style = (page: Page, css: string, attr: string) =>
  page
    .locator(css)
    .first()
    .evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), attr)

test('系统主题、手动覆盖、正文字号与代码字号独立，跨窗口工作区保存并可恢复', async (t) => {
  const { app, home, window } = await bench(t, () => frames('这是 Page 2 和 `n = 42`'))
  const session = await app.sessions.create({ name: '样式核对' })
  await session.send({ to: session.initialBranchId, text: '试试字体' })
  await session.idle()
  const second = join(home, '第二个工作区')
  mkdirSync(second)
  const page = await window()
  const other = await window()
  const code = '.markdown code'
  await page.locator(code).waitFor()
  await other.locator(code).waitFor()
  await page.emulateMedia({ colorScheme: 'light' })
  const menuSize = await style(page, '.nav-foot button', 'font-size')
  assert.equal(await style(page, 'html', 'color-scheme'), 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  assert.equal(await style(page, 'html', 'color-scheme'), 'dark')
  await click(page, '设置')
  await click(page, '浅色')
  await page.waitForSelector('html[data-theme=light]')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.emulateMedia({ colorScheme: 'dark' })
  assert.equal(await style(page, 'html', 'color-scheme'), 'light')
  await click(page, '跟随系统')
  await page.waitForSelector('html[data-theme=auto]')
  assert.equal(await style(page, 'html', 'color-scheme'), 'dark')
  await click(page, '深色')
  await page.getByLabel('正文字体').selectOption('serif')
  await page.getByLabel('字号（px）').first().selectOption('22')
  assert.equal(await style(page, code, 'font-size'), '14px')
  await page.getByLabel('字号（px）').last().selectOption('12')
  await page.getByText('自动保存，适用于所有工作区').waitFor()
  await other.waitForFunction(
    () => {
      const code = document.querySelector('.markdown code')
      return !!code && getComputedStyle(code).fontSize === '12px'
    },
    undefined,
    { timeout: 4000 },
  )
  for (const w of [page, other]) {
    assert.equal(await style(w, '.markdown', 'font-size'), '22px')
    assert.equal(await style(w, code, 'font-size'), '12px')
    assert.equal(await style(w, '.nav-foot button', 'font-size'), menuSize)
  }
  await shot(page, 'appearance')
  await page.keyboard.press('Escape')
  await click(page, '打开工作区')
  await page.getByLabel('项目目录').fill(second)
  await click(page, '信任并打开')
  await button(page, '第二个工作区').waitFor()
  await page.getByRole('textbox', { name: '消息', exact: true }).waitFor()
  assert.equal(await style(page, 'html', 'color-scheme'), 'dark')
  await page.reload()
  await page.waitForSelector('html[data-theme=dark]')
  await click(page, '样式核对')
  await page.locator(code).waitFor()
  assert.equal(await style(page, code, 'font-size'), '12px')
  await click(page, '设置')
  await click(page, '恢复默认')
  await page.waitForSelector('html[data-theme=auto]')
  assert.equal(await style(page, '.markdown', 'font-size'), '15px')
  assert.equal(await style(page, code, 'font-size'), '14px')
  assert.equal((await app.workspace()).model, 'A')
})

test('归档可查，取消归档可继续，删除前二次确认，另一窗口不会留着可操作的旧会话', async (t) => {
  const { app, workspace, window } = await bench(t)
  await app.sessions.create({ name: '保留项目' })
  const session = await app.sessions.create({ name: '旧任务' })
  await session.send({ to: session.initialBranchId, text: '资料旧版' })
  await session.idle()
  const page = await window()
  const other = await window()
  for (const w of [page, other]) {
    await click(w, '旧任务')
    await w.locator('.entry').getByText('资料旧版', { exact: true }).waitFor()
  }
  await click(page, '会话操作')
  await click(page, '重命名会话')
  await page.getByLabel('会话名称').fill('仅供参考')
  await click(page, '保存')
  await button(other, '仅供参考').waitFor()
  await click(page, '会话操作')
  await click(page, '归档会话')
  await click(page, '确认归档')
  await button(other, '已归档 · 恢复').waitFor()
  assert.equal(await editor(other).count(), 0)
  await click(page, '保留项目')
  await click(page, '已归档')
  await page.getByLabel('查找会话').fill('参考')
  await click(page, '仅供参考')
  await page.locator('.entry').getByText('资料旧版', { exact: true }).waitFor()
  await click(page, '已归档 · 恢复')
  await click(page, '恢复会话')
  await editor(other).fill('补充要求')
  await editor(other).press('Enter')
  await page.locator('.entry').getByText('补充要求', { exact: true }).waitFor()
  await session.idle()
  await click(page, '会话操作')
  await click(page, '删除会话')
  await click(page, '取消')
  assert.equal((await app.sessions.list()).items.length, 2)
  await click(page, '会话操作')
  await click(page, '删除会话')
  await click(page, '确认永久删除')
  await page.getByText('会话已删除', { exact: true }).waitFor()
  await other.locator('.entry').getByText('资料旧版', { exact: true }).waitFor({ state: 'detached' })
  await other.locator('main.opening-page').waitFor()
  await other.locator('.nav .session-row').filter({ hasText: '仅供参考' }).waitFor({ state: 'hidden' })
  assert.equal(await other.locator('.session-row.here').count(), 0)
  assert.equal(await editor(other).inputValue(), '')
  assert.deepEqual(
    (await app.sessions.list()).items.map((i) => i.name),
    ['保留项目'],
  )
  assert.ok(existsSync(join(workspace, 'src/index.ts')))
})

test('关掉全部窗口不终止任务，服务重启只恢复现场，重新配对后原草稿仍在，明确恢复才处理队列', async (t) => {
  const first = Promise.withResolvers<Response>()
  const { app, server, window, boot, provider } = await bench(t, (_, i, signal) => {
    if (i === 0) return first.promise
    if (i === 1)
      return new Promise<Response>((_, reject) => {
        signal?.throwIfAborted()
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    return frames('已按补充要求复核')
  })
  const session = await app.sessions.create({ name: '断点保留' })
  const start = await window()
  await editor(start).fill('关闭浏览器后还要完成')
  await editor(start).press('Enter')
  await button(start, '停止分支').waitFor()
  await start.close()
  first.resolve(frames('关窗后已完成'))
  await session.idle()
  const page = await window()
  await page.getByText('关窗后已完成', { exact: true }).waitFor()
  await editor(page).fill('要被中断的工作')
  await editor(page).press('Enter')
  await button(page, '停止分支').waitFor()
  await editor(page).fill('只查资料，先别改文件')
  await editor(page).press('Enter')
  await button(page, '取消排队').waitFor()
  await editor(page).fill('还没有发出去')
  await server.close()
  await page.locator('.offline').waitFor()
  assert.equal(await button(page, '发送消息').isDisabled(), true)
  assert.equal(await editor(page).inputValue(), '还没有发出去')
  const restarted = await boot(Number(new URL(server.origin).port))
  try {
    await page.getByLabel('打开链接').fill(restarted.issue())
    await click(page, '连接')
    await button(page, '恢复处理队列').waitFor()
    assert.equal(provider.packets.length, 2)
    assert.equal(await editor(page).inputValue(), '还没有发出去')
    await shot(page, 'restart')
    await click(page, '恢复处理队列')
    await page.getByText('已按补充要求复核', { exact: true }).waitFor()
    assert.equal(provider.packets.length, 3)
    assert.equal(
      provider.packets[2].messages.filter((m) => m.content?.includes('只查资料，先别改文件')).length,
      1,
    )
    assert.equal(await editor(page).inputValue(), '还没有发出去')
  } finally {
    await restarted.close()
  }
})

test('从空设置添加连接，已授权工作区共享密钥，重启后仍可直接续用', async (t) => {
  const { server, window, home, boot, provider } = await bench(t, undefined, { connections: [] })
  const page = await window()
  const second = join(home, 'Atlas API')
  mkdirSync(second)
  await click(page, '打开工作区')
  await page.getByLabel('项目目录').fill(second)
  await click(page, '信任并打开')
  await button(page, 'Atlas API').waitFor()
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  await page.getByLabel('服务地址').fill('http://127.0.0.1:9999')
  await page.getByLabel('模型标识').fill('demo/atlas')
  await page.getByLabel('服务商', { exact: true }).fill('示例')
  await page.getByLabel('API 密钥').fill('temporary-only')
  await click(page, '确认连接')
  await page.getByText('示例 / demo/atlas', { exact: true }).waitFor()
  await click(page, '设为全局默认')
  await page.keyboard.press('Escape')
  await click(page, 'Atlas Web')
  const opening = page.getByRole('textbox', { name: '消息', exact: true })
  await opening.waitFor()
  await opening.fill('开始试用')
  await opening.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.equal(provider.packets[0].model, 'demo/atlas')
  assert.doesNotMatch(await page.content(), /temporary-only/)
  await server.close()
  const restarted = await boot(Number(new URL(server.origin).port))
  try {
    await page.getByLabel('打开链接').fill(restarted.issue())
    await click(page, '连接')
    await editor(page).fill('重启后续用')
    await editor(page).press('Enter')
    await page.getByText('收到，已完成复核。').nth(1).waitFor()
    assert.equal(provider.packets.length, 2)
    assert.equal(provider.packets[1].model, 'demo/atlas')
    await click(page, '设置')
    await click(page, '模型')
    await page
      .getByText(/已配置密钥/)
      .first()
      .waitFor()
    assert.equal(await page.getByText(/缺少密钥/).count(), 0)
    assert.doesNotMatch(await page.content(), /temporary-only/)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  } finally {
    await restarted.close()
  }
})
test('同一浏览器四个工作台共用连接池，事件流不能挤占读取和发送请求', async (t) => {
  const { app, window, provider, server } = await bench(t)
  const s = await app.sessions.create({ name: '并行核对' })
  const a = await window()
  const pages = [a]
  await editor(a).waitFor()
  for (let i = 0; i < 3; i++) {
    const tab = await window(1440, server.issue(), a.context())
    pages.push(tab)
    await editor(tab).waitFor()
  }
  const text = '只发送这一次'
  await editor(a).fill(text)
  await editor(a).press('Enter')
  for (const tab of pages) await tab.locator('.entry').getByText(text, { exact: true }).waitFor()
  await s.idle()
  assert.equal(provider.packets.length, 1)
  const last = pages[3]
  await editor(last).fill('第四页发出')
  await editor(last).press('Enter')
  await a.locator('.entry').getByText('第四页发出', { exact: true }).waitFor()
  await s.idle()
  assert.equal(provider.packets.length, 2)
})

test('工作台切换模型后延续原顺序，拒绝时只手动继续，从其他分支分叉继承来源模型', async (t) => {
  let current = '',
    record = ''
  const { app, window, provider } = await bench(t, (_, i) => {
    if (i === 0) return frames('背景已确认')
    if (i === 1)
      return Response.json({ error: { message: 'maximum context length exceeded' } }, { status: 400 })
    if (i === 2) return Response.json({ error: { message: 'unauthorized' } }, { status: 401 })
    if (i === 3)
      return frames('', [
        { name: 'fork_trees_branch', args: { name: '按来源分叉', from: { current, record } } },
      ])
    return frames('分支已分出')
  })
  const session = await app.sessions.create({ name: '服务切换' })
  current = session.initialBranchId
  await session.send({ to: current, text: '项目背景甲' })
  await session.idle()
  record = (await session.history({ current }))[1].id
  const { branchId } = await session.fork({ from: { current, record }, name: '临时任务' })
  const page = await window()
  await click(page, '临时任务')
  await page.getByRole('heading', { name: '临时任务', exact: true }).waitFor()
  await chooseModel(page, 'small')
  await editor(page).fill('请分叉')
  await editor(page).press('Enter')
  await page
    .getByText(/模型服务报告超出窗口/)
    .first()
    .waitFor()
  assert.equal(provider.packets.length, 2)
  await click(page, '继续')
  await page
    .getByText(/模型服务拒绝了凭据/)
    .first()
    .waitFor()
  assert.equal(provider.packets.length, 3)
  await click(page, '继续')
  await page.getByText('分支已分出', { exact: true }).waitFor()
  await session.idle()
  const branches = (await session.snapshot()).branches
  assert.equal(branches.length, 3)
  const next = branches.find((b) => b.name === '按来源分叉')
  assert.ok(next)
  assert.equal(next.origin?.branch, current)
  assert.deepEqual(
    [
      branches.find((b) => b.id === current)?.model,
      branches.find((b) => b.id === branchId)?.model,
      next.model,
    ],
    ['A', 'B', 'A'],
  )
  assert.deepEqual(
    provider.packets.map((p) => p.model),
    ['fixture', 'small', 'small', 'small', 'small'],
  )
  for (const p of provider.packets.slice(1, 4)) {
    const history = p.messages
      .slice(1)
      .map((x) => x.content)
      .join('\n')
    assert.match(history, /项目背景甲[\s\S]*背景已确认[\s\S]*请分叉/)
    assert.equal(history.split('请分叉').length, 2)
  }
  const old = await session.history({ current })
  assert.deepEqual(
    (await session.history({ current: next.id })).map((r) => r.id),
    old.map((r) => r.id),
  )
  assert.equal(old.length, 2)
  await click(page, '按来源分叉')
  await page.getByRole('heading', { name: '按来源分叉' }).waitFor()
  assert.match(await button(page, '切换模型').innerText(), /fixture/)
})

test('未授权的 SDK 不提供全局设置，保留断开入口且不借用项目凭据', async (t) => {
  const { window, server } = await bench(t, undefined, { trusted: false, connections: [] })
  const page = await window()
  assert.equal((await server.desktop()).global, undefined)
  await page.getByRole('heading', { name: '该工作区尚未授权。', level: 1, exact: true }).waitFor()
  await page.locator('.opening-notices').getByText('该工作区尚未授权。', { exact: true }).waitFor()
  await page.locator('main.opening-page img[src="/icon.svg"]').waitFor()
  const opening = page.getByRole('textbox', { name: '消息', exact: true })
  await opening.waitFor()
  assert.equal(await opening.isDisabled(), true)
  assert.equal(await button(page, '发送消息').isDisabled(), true)
  assert.equal(await button(page, '设置').count(), 1)
  const requests: string[] = []
  page.on('request', (r) => requests.push(new URL(r.url()).pathname))
  await click(page, '设置')
  await button(page, '断开本窗口').waitFor()
  for (const name of ['模型', 'MCP', '外观', '语言', '项目与技能'])
    assert.equal(await button(page, name).count(), 0)
  await page.keyboard.press('Escape')
  assert.equal(await button(page, '配置模型').count(), 0)
  await click(page, '项目设置 Atlas Web')
  await page.getByRole('dialog').getByText('该工作区尚未授权。').waitFor()
  assert.equal(await button(page, '允许写入').count(), 0)
  assert.deepEqual(
    requests.filter((path) => /\/v1\/(global\/|appearance|language|mcp|default)/.test(path)),
    [],
  )
})

test('从工作台新开独立配对的窗口，主动断开清除当前窗口草稿和权限，另一窗口仍能工作', async (t) => {
  const { window, app, provider } = await bench(t)
  await app.sessions.create({ name: '权限复核' })
  const a = await window()
  await editor(a).fill('不跨用户保留的草稿')
  const child = a.waitForEvent('popup')
  await click(a, '在新窗口打开')
  const b = await child
  await editor(b).waitFor({ timeout: 6000 })
  assert.equal(await b.evaluate(() => globalThis.window.opener === null), true)
  assert.equal(await editor(b).inputValue(), '')
  await click(a, '项目可读写')
  await a.getByRole('dialog', { name: '项目设置', exact: true }).waitFor()
  assert.equal(await button(a, '断开本窗口').count(), 0)
  await a.keyboard.press('Escape')
  await click(a, '设置')
  await click(a, '断开本窗口')
  await click(a, '取消')
  await a.keyboard.press('Escape')
  assert.equal(await editor(a).inputValue(), '不跨用户保留的草稿')
  await click(a, '设置')
  await click(a, '断开本窗口')
  await click(a, '确认断开')
  await a.getByRole('heading', { name: '连接本地工作台' }).waitFor()
  await a.waitForFunction(
    () => !sessionStorage.getItem('trees.tab-access') && !sessionStorage.getItem('trees.location'),
  )
  await a.reload()
  await a.getByRole('textbox', { name: '消息', exact: true }).waitFor({ state: 'detached' })
  await a.getByRole('heading', { name: '连接本地工作台' }).waitFor()
  await editor(b).fill('在新窗口继续')
  await editor(b).press('Enter')
  await b.getByText('收到，已完成复核。').waitFor({ timeout: 6000 })
  assert.equal(provider.packets.length, 1)
})

test('同名模型服务变化必须先核对，切换等级不能带过确认，确认后仍保留草稿等人发送', async (t) => {
  const connection = {
    id: 'proxy',
    provider: '网关',
    model: 'demo',
    baseUrl: 'https://old.example/v1',
    apiKey: 'demo-private',
    maxTokens: 4096,
    reasoning: 'effort' as const,
  }
  const { server, app, boot, window, provider } = await bench(t, undefined, {
    connections: [connection],
  })
  const session = await app.sessions.create({ name: '模型授权' })
  await session.send({ text: '历史材料', to: session.initialBranchId })
  await session.idle()
  await server.close()
  connection.baseUrl = 'https://other.example/v1'
  connection.model = 'new-demo'
  const next = await boot()
  // Close the replacement service before bench removes the temporary database on Windows.
  try {
    const page = await window(860, next.issue())
    await page.getByText('历史材料', { exact: true }).waitFor()
    await click(page, '查看本轮输入')
    const historic = page.getByRole('heading', { name: /起始分支 · 网关/ })
    await historic.waitFor()
    assert.equal(await historic.innerText(), '起始分支 · 网关 / demo')
    await page.getByText('当前同名连接与当时的发送目标不同。').waitFor()
    await page.keyboard.press('Escape')
    await editor(page).fill('核对新地址前留在此处')
    assert.equal(await page.locator('.compose .model-level').count(), 0)
    assert.match(await button(page, '切换模型').innerText(), /核对模型服务/)
    await editor(page).press('Enter')
    const confirm = button(page, '确认使用此服务')
    await confirm.waitFor()
    await page
      .getByText(/https:\/\/other.example\/v1/)
      .filter({ visible: true })
      .first()
      .waitFor()
    assert.equal(provider.packets.length, 1)
    await page.keyboard.press('Escape')
    assert.equal(await editor(page).inputValue(), '核对新地址前留在此处')
    await click(page, '切换模型')
    await click(page, '确认使用此服务')
    await confirm.waitFor({ state: 'hidden' })
    await page.locator('.compose .model-level').waitFor()
    assert.equal(provider.packets.length, 1)
    assert.equal(await editor(page).inputValue(), '核对新地址前留在此处')
    await editor(page).press('Enter')
    await page.getByText('收到，已完成复核。', { exact: true }).nth(1).waitFor()
    await (await next.app.sessions.open(session.id)).idle()
    assert.equal(provider.packets.length, 2)
  } finally {
    await next.close()
  }
})
