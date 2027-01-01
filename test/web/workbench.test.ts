import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Locator } from 'playwright-core'
import { bench, branchHeading, button, click, shot } from '../support/browser.ts'

// 页面主容器的版式，用于确认两个入口渲染的是同一种页面。
const pageLayout = (main: Locator) =>
  main.evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      display: style.display,
      columns: style.gridTemplateColumns,
      border: style.borderTopWidth,
      radius: style.borderTopLeftRadius,
      shadow: style.boxShadow,
      padding: style.padding,
    }
  })
const sectionShape = (main: Locator) =>
  main
    .locator('section > *')
    .evaluateAll((els) =>
      els.map(
        (el) =>
          el.tagName.toLowerCase() + (el.getAttribute('class') ? '.' + el.getAttribute('class') : ''),
      ),
    )

test('另一会话发送新消息时列表更新，删除当前会话后重新打开回到有新消息的会话', async (t) => {
  const { window, app } = await bench(t)
  const a = await app.sessions.create({ name: '甲' })
  await app.sessions.create({ name: '乙' })
  const c = await app.sessions.create({ name: '丙' })
  const page = await window()
  const rows = page.locator('.nav .session-row')
  await rows.filter({ hasText: '丙' }).waitFor()
  await click(page, '丙')
  await page.locator('.session-row.here').filter({ hasText: '丙' }).waitFor()
  await a.send({ to: a.initialBranchId, text: '甲的最新问答' })
  await a.idle()
  await rows.first().filter({ hasText: '甲' }).waitFor()
  assert.deepEqual(await rows.allTextContents(), ['甲', '丙', '乙'])
  assert.equal(await page.locator('.session-row.here').innerText(), '丙')
  await app.sessions.delete({ ...(await app.sessions.preview(c.id, 'delete')), confirmed: true })
  await button(page, '丙').waitFor({ state: 'hidden' })
  await page.reload()
  await page.getByText('甲的最新问答', { exact: true }).waitFor()
  assert.equal(await page.locator('.session-row.here').innerText(), '甲')
  await click(page, '会话操作')
  await click(page, '删除会话')
  await click(page, '确认永久删除')
  await page.getByText('会话已删除', { exact: true }).waitFor()
  await page.locator('.session-row.here').filter({ hasText: '乙' }).waitFor()
})

test('侧栏分支按创建顺序稳定排列，查看和切换分支不改变顺序，新分支只新增条目', async (t) => {
  const { window, app } = await bench(t)
  const session = await app.sessions.create({ name: '多分支' })
  const a = session.initialBranchId
  await session.fork({ from: { start: a }, name: '分支乙' })
  await session.fork({ from: { start: a }, name: '分支丙' })
  const page = await window()
  const rows = page.locator('.nav .branch-row')
  await rows.first().waitFor()
  const order = () => rows.allTextContents()
  assert.deepEqual(await order(), ['分支丙', '分支乙', '起始分支'])
  await click(page, '分支乙')
  await branchHeading(page, '分支乙').waitFor()
  assert.deepEqual(await order(), ['分支丙', '分支乙', '起始分支'])
  await click(page, '分支丙')
  const current = branchHeading(page, '分支丙')
  await current.waitFor()
  assert.deepEqual(await order(), ['分支丙', '分支乙', '起始分支'])
  await session.fork({ from: { start: a }, name: '分支丁' })
  await rows.filter({ hasText: '分支丁' }).waitFor()
  assert.deepEqual(await order(), ['分支丁', '分支丙', '分支乙', '起始分支'])
  assert.equal((await page.locator('.branch-row.selected .cut').innerText()).trim(), '分支丙')
  await page.locator('.first-message').waitFor()
  assert.ok(await current.isVisible())
})

test('删除请求在途时另一会话收到新问答，按删除完成后的目录选择最近会话', async (t) => {
  const { app, window } = await bench(t)
  const a = await app.sessions.create({ name: '甲' })
  await app.sessions.create({ name: '乙' })
  await app.sessions.create({ name: '丙' })
  const page = await window()
  const rows = page.locator('.nav .session-row')
  const current = page.locator('.session-row.here')
  await click(page, '丙')
  await current.filter({ hasText: '丙' }).waitFor()
  await click(page, '会话操作')
  await click(page, '删除会话')
  const sent = Promise.withResolvers<void>()
  const deliver = Promise.withResolvers<void>()
  await page.route(
    '**/lifecycle',
    async (route) => {
      sent.resolve()
      await deliver.promise
      await route.continue()
    },
    { times: 1 },
  )
  try {
    await click(page, '确认永久删除')
    await sent.promise
    await a.send({ to: a.initialBranchId, text: '甲在确认之后的新问答' })
    await a.idle()
    await rows.first().filter({ hasText: '甲' }).waitFor()
    assert.deepEqual(await rows.allTextContents(), ['甲', '丙', '乙'])
  } finally {
    deliver.resolve()
  }
  await page.getByText('会话已删除', { exact: true }).waitFor()
  await rows.filter({ hasText: '丙' }).waitFor({ state: 'hidden' })
  await current.waitFor()
  assert.equal(await current.innerText(), '甲')
  await page.getByText('甲在确认之后的新问答', { exact: true }).waitFor()
})

test('最后一个会话先从目录移除，收到删除回执后显示项目首页', async (t) => {
  const { app, window } = await bench(t)
  await app.sessions.create({ name: '最后一个会话' })
  const page = await window()
  const row = page.locator('.session-row.here')
  await row.waitFor()
  await click(page, '会话操作')
  await click(page, '删除会话')
  const release = Promise.withResolvers<void>()
  await page.route('**/lifecycle', async (route) => {
    const response = await route.fetch()
    await release.promise
    await route.fulfill({ response })
  })
  try {
    await click(page, '确认永久删除')
    await row.waitFor({ state: 'hidden' })
  } finally {
    release.resolve()
  }
  await page.getByText('会话已删除', { exact: true }).waitFor()
  await page.getByRole('heading', { name: '从一个会话开始' }).waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
})

test('从侧栏新建会话在主阅读区打开页面，侧栏可用，取消回到原分支并保留草稿', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '原会话' })
  await session.fork({ from: { start: session.initialBranchId }, name: '保留分支' })
  const page = await window()
  await page.locator('.nav .branch-row').filter({ hasText: '保留分支' }).waitFor()
  await page.locator('.nav .branch-row').filter({ hasText: '保留分支' }).click()
  await branchHeading(page, '保留分支').waitFor()
  await page.locator('.project.here').getByRole('button', { name: '新建会话' }).click()
  const name = page.getByLabel('会话名称')
  await name.waitFor()
  // 旧版在这一步打开模态对话框；页面版不应创建任何 dialog。
  assert.equal(await page.getByRole('dialog').count(), 0)
  await page.getByRole('heading', { name: '新建会话', exact: true }).waitFor()
  assert.match(await page.title(), /^新建会话 · .+ · Trees$/)
  assert.match(await page.locator('.project.here strong').innerText(), /Atlas Web/)
  const form = page.locator('.opening-form')
  assert.match(await form.locator('.opening-path').innerText(), /Atlas Web/)
  assert.ok(await page.locator('.nav').isVisible())
  assert.equal(await page.locator('.session-row.here').count(), 0)
  await button(page, '取消').waitFor()
  assert.ok(await button(page, '创建会话').isDisabled())
  const stored = JSON.parse(
    (await page.evaluate(() => sessionStorage.getItem('trees.location'))) ?? 'null',
  )
  assert.equal(stored?.session, session.id)
  assert.equal(stored?.compose, undefined)
  // 新建会话页不是持久位置：刷新后回到进入前的会话。
  await page.reload()
  await branchHeading(page, '保留分支').waitFor()
  assert.equal(await page.getByRole('heading', { name: '新建会话', exact: true }).count(), 0)
  await page.locator('.project.here').getByRole('button', { name: '新建会话' }).click()
  await page.getByLabel('会话名称').waitFor()
  await name.fill('页面草稿')
  const task = page.getByLabel('首条任务（可选）')
  await task.fill('页面里的首条任务')
  assert.ok(await button(page, '创建并发送').isEnabled())
  assert.ok(await button(page, '切换模型').isVisible())
  // 页面不锁住侧栏：可以直接切回原会话，再打开新建会话页继续草稿。
  await page.locator('.nav .session-row').filter({ hasText: '原会话' }).click()
  await branchHeading(page, '保留分支').waitFor()
  await page.locator('.project.here').getByRole('button', { name: '新建会话' }).click()
  await page.getByLabel('会话名称').waitFor()
  assert.equal(await page.getByLabel('会话名称').inputValue(), '页面草稿')
  assert.equal(await page.getByLabel('首条任务（可选）').inputValue(), '页面里的首条任务')
  // Esc 不离开页面。
  await page.keyboard.press('Escape')
  await page.getByRole('heading', { name: '新建会话', exact: true }).waitFor()
  // 取消回到进入前的会话和分支，草稿仍按工作区保留。
  await click(page, '取消')
  await branchHeading(page, '保留分支').waitFor()
  assert.equal(await page.locator('.top').getByText('原会话', { exact: true }).count(), 1)
  assert.equal(await page.getByRole('dialog').count(), 0)
  await page.locator('.project.here').getByRole('button', { name: '新建会话' }).click()
  await page.getByLabel('会话名称').waitFor()
  assert.equal(await page.getByLabel('会话名称').inputValue(), '页面草稿')
  // 窄屏下从导航打开仍是同一页面，页面不横向溢出，取消回到原会话。
  await page.setViewportSize({ width: 390, height: 780 })
  await click(page, '切换导航')
  await page.locator('.project.here').getByRole('button', { name: '新建会话' }).click()
  await page.getByRole('heading', { name: '新建会话', exact: true }).waitFor()
  assert.equal(await page.locator('aside.nav').count(), 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  await click(page, '取消')
  await branchHeading(page, '保留分支').waitFor()
})

test('新建会话页与项目首页版式一致，主容器不套用聊天输入框样式', async (t) => {
  const { app, window } = await bench(t)
  const page = await window()
  await page.getByRole('heading', { name: '从一个会话开始' }).waitFor()
  const home = page.locator('main.opening-page')
  const homeStyle = await pageLayout(home)
  assert.equal(homeStyle.border, '0px')
  assert.equal(homeStyle.radius, '0px')
  assert.equal(homeStyle.shadow, 'none')
  assert.equal(homeStyle.columns.split(' ').length, 1)
  const homeShape = await sectionShape(home)
  assert.deepEqual(homeShape, ['img', 'h1', 'div.welcome-project row', 'form.opening-form'])
  const homeBox = await page.locator('.opening-form').boundingBox()
  assert.ok(homeBox)
  assert.equal(await button(page, '取消').count(), 0)

  await app.sessions.create({ name: '已有会话' })
  await page.locator('.nav .session-row').filter({ hasText: '已有会话' }).waitFor()
  await page.locator('.project.here').getByRole('button', { name: '新建会话' }).click()
  await page.getByRole('heading', { name: '新建会话', exact: true }).waitFor()
  const main = page.locator('main.opening-page')
  const style = await pageLayout(main)
  // 旧版主容器带 compose 类，被聊天输入框样式画成带 1px 边框、19px 圆角和投影的卡片。
  assert.equal(style.border, '0px')
  assert.equal(style.radius, '0px')
  assert.equal(style.shadow, 'none')
  assert.equal(style.columns.split(' ').length, 1)
  assert.deepEqual(style, homeStyle)
  // 聚焦表单不改变主容器；旧版 .compose:focus-within 会把整页描绿。
  await page.getByLabel('会话名称').focus()
  const focused = await pageLayout(main)
  assert.equal(focused.border, '0px')
  assert.equal(focused.shadow, 'none')
  // 聊天输入框的类名不能用在新建会话页的其它元素上。
  assert.equal(
    await page
      .locator(
        '.compose, .compose-wrap, .compose-top, .compose-actions, .compose-drop, .starter, .start-note',
      )
      .count(),
    0,
  )
  // 两页结构一致：同样的项目图标、项目行与权限标记、同一张表单；差别只有标题与取消。
  assert.deepEqual(await sectionShape(main), homeShape)
  assert.equal(await main.locator('img[src="/icon.svg"]').count(), 1)
  assert.equal(await main.locator('.welcome-project button.access').count(), 1)
  const box = await page.locator('.opening-form').boundingBox()
  assert.ok(box)
  assert.deepEqual(
    { x: box.x, y: box.y, width: box.width },
    { x: homeBox.x, y: homeBox.y, width: homeBox.width },
  )
  assert.equal(await button(page, '取消').count(), 1)
})

test('配对、会话、发送、按段分叉、草稿、关系、跨窗口同步与重开', async (t) => {
  const { window, provider, app } = await bench(t)
  const page = await window()
  await page.getByRole('heading', { name: '从一个会话开始' }).waitFor()
  assert.equal(new URL(page.url()).hash, '')
  await shot(page, 'welcome')
  await page.getByLabel('会话名称').fill('列表页改版')
  await click(page, '创建会话')
  const composer = page.getByRole('textbox', { name: '消息' })
  await composer.fill('请核对列表分页接口。')
  await composer.press('Enter')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  await composer.fill('留在原分支的草稿')
  await shot(page, 'chat')
  await click(page, '分叉')
  await page.getByLabel('分支名称').fill('回归验证')
  await click(page, '创建分支')
  await branchHeading(page, '回归验证').waitFor()
  assert.equal(await composer.inputValue(), '')
  assert.equal(provider.packets.length, 1)
  const second = await window()
  await second.getByText('列表页改版', { exact: true }).first().waitFor()
  await click(page, '分支关系')
  await page.getByRole('heading', { name: '分支关系' }).waitFor()
  await shot(page, 'relations')
  await click(page, '关闭分支关系')
  await click(page, '起始分支')
  assert.equal(await composer.inputValue(), '留在原分支的草稿')
  await click(page, '分支操作')
  await click(page, '重命名分支')
  await page.getByLabel('分支名称').fill('前端实现')
  await click(page, '保存')
  await second.getByText('前端实现', { exact: true }).first().waitFor()
  await page.reload()
  await page.getByRole('heading', { name: '前端实现', exact: true }).waitFor()
  assert.equal(await composer.inputValue(), '')
  const all = await app.sessions.list()
  assert.equal(all.items.length, 1)
})

test('新会话的首条任务按工作区保留，创建丢回执后先核对，用户确认投递也只使用派生的一次操作', async (t) => {
  const { app, window, provider } = await bench(t)
  const page = await window()
  let creation = '',
    sends = 0,
    creates = 0
  await page.route('**/v1/sessions', async (route) => {
    creates++
    creation = route.request().postDataJSON().operationId
    await route.fetch()
    await route.abort()
  })
  await page.route('**/commands', async (route) => {
    sends++
    assert.equal(route.request().postDataJSON().operationId, creation + '.first')
    await route.fetch()
    await route.abort()
  })
  await page.getByLabel('会话名称').fill('任务入口')
  const task = page.getByLabel('首条任务（可选）')
  await task.fill('只读核查日志')
  await click(page, '创建并发送')
  await page
    .getByText(/会话已创建，首条消息待核对/)
    .first()
    .waitFor()
  await button(page, '确认发送首条').waitFor()
  assert.equal(provider.packets.length, 0)
  await click(page, '确认发送首条')
  await page.getByText('收到，已完成复核。').waitFor()
  await page.locator('.queue').waitFor({ state: 'hidden' })
  assert.equal(sends, 1)
  assert.equal(creates, 1)
  assert.equal(provider.packets.length, 1)
  assert.equal((await app.sessions.list()).items.length, 1)
  await page.unrouteAll()
  await click(page, '新建会话')
  assert.equal(await task.inputValue(), '')
  await task.fill('取消后保留的草稿')
  await click(page, '取消')
  await click(page, '新建会话')
  assert.equal(await task.inputValue(), '取消后保留的草稿')
  await page.getByLabel('会话名称').fill('第二个任务')
  await task.fill('第二个任务正文')
  await click(page, '创建并发送')
  await page.locator('.entry').getByText('第二个任务正文', { exact: true }).waitFor()
  await page.getByText('收到，已完成复核。').waitFor()
  assert.equal(provider.packets.length, 2)
  assert.equal((await app.sessions.list()).items.length, 2)
})
test('同一分支不断更新时，慢历史先可见再追到最新版本', async (t) => {
  const { app, window, provider } = await bench(t)
  const s = await app.sessions.create({ name: '慢读取' })
  const a = s.initialBranchId
  const page = await window()
  await page.getByRole('textbox', { name: '消息', exact: true }).waitFor()
  const loaded = Promise.withResolvers<void>()
  const first = Promise.withResolvers<void>(),
    rest = Promise.withResolvers<void>()
  let reads = 0
  await page.route('**/read', async (route) => {
    if (route.request().postDataJSON().kind !== 'history') return route.continue()
    const response = await route.fetch()
    const item = await response.json()
    if (!item.lines.some((r: { text: string }) => r.text === '第一轮'))
      return route.fulfill({ response })
    const index = ++reads
    loaded.resolve()
    await (index === 1 ? first : rest).promise
    await route.fulfill({ response }).catch(() => {})
  })
  try {
    await s.send({ to: a, text: '第一轮' })
    await s.idle()
    await loaded.promise
    await s.send({ to: a, text: '第二轮' })
    await s.idle()
    await s.control({ kind: 'rename', branch: a, name: '已更新', guard: await s.guard(a, 'rename') })
    await page.getByRole('heading', { name: '已更新', level: 1, exact: true }).waitFor()
    first.resolve()
    await page.locator('.entry').getByText('第一轮', { exact: true }).waitFor()
    assert.equal(await page.locator('.entry').getByText('第二轮', { exact: true }).count(), 0)
    rest.resolve()
    await page.locator('.entry').getByText('第二轮', { exact: true }).waitFor()
    assert.equal(provider.packets.length, 2)
  } finally {
    first.resolve()
    rest.resolve()
  }
})

test('首版没有写入时按原创建操作查明失败，保留可编辑的任务且不自动投递', async (t) => {
  const { window, provider, app } = await bench(t)
  const page = await window()
  const name = page.getByLabel('会话名称'),
    first = page.getByLabel('首条任务（可选）')
  await name.fill('待核实')
  await first.fill('不要提前发送')
  const operations: string[] = []
  await page.route('**/v1/sessions', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    operations.push(route.request().postDataJSON().operationId)
    if (operations.length === 1) return route.abort()
    return route.continue()
  })
  await page.route('**/catalog/operations/*', async (route) => {
    assert.ok(
      route
        .request()
        .url()
        .endsWith('/' + operations[0]),
    )
    await route.fulfill({
      json: { phase: 'failed', id: crypto.randomUUID(), error: 'missing_session_data' },
    })
  })
  await click(page, '创建并发送')
  await page
    .getByText(/会话创建失败，已保留/)
    .first()
    .waitFor()
  assert.equal(provider.packets.length, 0)
  assert.equal((await app.sessions.list()).items.length, 0)
  assert.equal(await name.inputValue(), '待核实')
  assert.equal(await first.inputValue(), '不要提前发送')
  assert.equal(await first.isEditable(), true)
  await first.fill('重新确认的任务')
  await click(page, '创建并发送')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.equal(operations.length, 2)
  assert.notEqual(operations[0], operations[1])
  assert.equal(provider.packets.length, 1)
  assert.match(JSON.stringify(provider.packets[0]), /重新确认的任务/)
  assert.doesNotMatch(JSON.stringify(provider.packets[0]), /不要提前发送/)
})
