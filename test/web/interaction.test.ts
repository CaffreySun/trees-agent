import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, button, click, launchBrowser, shot } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

test('技能、文件与分支候选，输入法确认不发送，丢失回执时仅查原操作', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '输入交互' })
  const a = session.initialBranchId
  const b = (await session.fork({ from: { start: a }, name: '接口约定' })).branchId
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('请复核 /没有匹配')
  await input.press('Enter')
  assert.equal(await input.inputValue(), '请复核 /没有匹配')
  await input.press('Escape')
  await input.fill('请复核 /复')
  await page.getByText('项目 · 检查分页').waitFor()
  await input.press('Enter')
  await input.press('Shift+Enter')
  await input.pressSequentially('@')
  await shot(page, 'candidate')
  await click(page, '进入目录 src')
  await page.getByText('src/index.ts', { exact: true }).click()
  await input.pressSequentially('@')
  await page.locator('.suggestions').getByText('接口约定').click()
  await input.pressSequentially('/forknone')
  await input.press('Escape')
  await input.press('Control+End')
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.equal(provider.packets.length, 0)
  await input.press('Shift+Enter')
  await input.pressSequentially('/')
  await page.locator('.suggestions').getByText('分叉', { exact: true }).waitFor()
  await shot(page, 'suggestions')
  await page.locator('.suggestions').getByText('新建分支', { exact: true }).click()
  await click(page, '取消')
  assert.match(await input.inputValue(), /src\/index.ts/)
  await click(page, '接口约定')
  assert.equal(await input.inputValue(), '')
  await click(page, '起始分支')
  await session.control({
    kind: 'rename',
    branch: b,
    name: '接口规范',
    guard: await session.guard(b, 'rename'),
  })
  await button(page, '接口规范').waitFor()
  let post = 0,
    recover = 0
  await page.route('**/commands', async (route) => {
    post++
    await route.fetch()
    await route.abort()
  })
  await page.route('**/operations/*', async (route) => {
    recover++
    await route.continue()
  })
  await input.press('Control+End')
  await input.press('Enter')
  await input.fill('这是下一条草稿')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  await page.locator('.queue').waitFor({ state: 'hidden' })
  assert.equal(post, 1)
  assert.equal(recover, 1)
  assert.equal(provider.packets.length, 1)
  assert.equal(await input.inputValue(), '这是下一条草稿')
  const [original] = await session.history({ current: a })
  assert.equal(original.skills?.length, 1)
  assert.deepEqual(
    original.mentions?.map((x) => x.id),
    ['src/index.ts', b],
  )
  assert.deepEqual(await session.history({ current: b }), [])
  assert.match(JSON.stringify(provider.packets[0].messages), /仅复核测试材料/)
})

test('整段省略、搜索旧版、回查原文与输入，再从原出处发送摘要和分叉', async (t) => {
  const { app, provider, window } = await bench(t, (p) =>
    p.tools?.length ? frames('接口约定已经保存。') : frames('保留错误码 E104 与字段 next_cursor'),
  )
  const session = await app.sessions.create({ name: '压缩历史' })
  const a = session.initialBranchId
  const target = (await session.fork({ from: { start: a }, name: '验证' })).branchId
  await session.send({ to: a, text: '服务端失败返回 E104，游标使用 next_cursor。' })
  await session.idle()
  await session.send({ to: a, text: '实现列表页。' })
  await session.idle()
  const page = await window()
  await click(page, '查看本轮输入')
  await page.getByRole('heading', { name: '本轮输入' }).waitFor()
  await page
    .getByRole('dialog')
    .getByText(/服务端失败返回/)
    .first()
    .waitFor()
  await page.keyboard.press('Escape')
  await click(page, '上下文')
  await page.getByLabel('选择第 1 段').check()
  await shot(page, 'segments')
  await click(page, '压缩')
  await click(page, '主动省略')
  assert.equal(await page.getByLabel('摘要重点（可选）').count(), 0)
  await click(page, '确认省略')
  await page.getByText(/已主动省略 2 条记录/).waitFor()
  assert.equal(provider.packets.length, 2)
  await click(page, '对话')
  await click(page, '查看原文')
  await page
    .getByRole('dialog')
    .getByText(/服务端失败返回/)
    .first()
    .waitFor()
  await click(page, '查看所在上下文')
  await click(page, '选段发摘要')
  await page.getByLabel('接收分支').selectOption(target)
  await page.getByLabel('摘要重点（可选）').fill('保存错误码')
  await click(page, '生成并投递')
  await page.getByRole('heading', { name: '选段发摘要' }).waitFor({ state: 'hidden' })
  await session.idle()
  const [message] = await session.history({ current: target })
  assert.equal(message.from, a)
  assert.ok(message.reference)
  assert.match(message.text, /保留错误码/)
  assert.equal((await session.read({ range: { originalOf: message.id } })).lines?.length, 2)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+k')
  await page.getByLabel('关键词或记录编号').fill('服务端失败')
  await page.locator('.hit-text').first().click()
  await page.getByRole('heading', { name: '记录出处' }).waitFor()
  await shot(page, 'origin')
  await click(page, '从段末分叉')
  await page.getByLabel('分支名称').fill('看原文')
  await click(page, '创建分支')
  await page.getByRole('heading', { name: '看原文' }).waitFor()
  const last = (await session.snapshot()).branches.at(-1)
  assert.ok(last)
  const history = await session.history({ current: last.id })
  assert.equal(history.length, 2)
  assert.match(history[0].text, /服务端失败/)
  assert.equal((await session.history({ current: a }))[0].kind, 'omit')
})

test('无需输入符号就能添加引用和技能，取消不改草稿，手机也能在原位置继续编辑', async (t) => {
  const { window, app, provider } = await bench(t)
  await app.sessions.create({ name: '新入口' })
  const page = await window(375)
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('请检查边界。')
  await input.press('Home')
  await input.press('ArrowRight')
  await click(page, '引用文件或分支')
  const search = page.getByRole('textbox', { name: '筛选候选项' })
  await search.fill('src')
  await button(page, '进入目录 src').waitFor()
  await search.press('ArrowRight')
  await page.locator('.suggestions').getByText('src/index.ts', { exact: true }).waitFor()
  await search.fill('index.ts')
  await shot(page, 'browse-compact')
  await search.press('Enter')
  assert.equal(await input.inputValue(), '请@src/index.ts 检查边界。')
  await click(page, '命令与技能')
  await search.fill('不匹配')
  await search.press('Enter')
  await search.press('Escape')
  assert.equal(await input.inputValue(), '请@src/index.ts 检查边界。')
  assert.equal(await input.evaluate((x) => document.activeElement === x), true)
  await click(page, '命令与技能')
  await search.fill('复核')
  await search.press('Enter')
  await page.locator('.compose .chips button').filter({ hasText: '复核' }).waitFor()
  assert.equal(provider.packets.length, 0)
  await input.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.equal(provider.packets.length, 1)
  assert.match(JSON.stringify(provider.packets[0]), /src\/index\.ts/)
  assert.match(JSON.stringify(provider.packets[0]), /仅复核测试材料/)
})

test('工具目标、实际权限与代码块直接可见，段边界不重复任务，最窄屏仍可操作', async (t) => {
  const { window, app } = await bench(
    t,
    (_p, i) =>
      i === 0
        ? frames('我先检查分页的入口。', [
            { id: 'source', name: 'read', args: { path: 'src/index.ts' } },
          ])
        : frames(
            '入口在 `src/index.ts`。当前页从 **1** 开始，但还没有处理末页。\n\n建议先判断服务端返回的游标，再请求下一页。\n\n```ts\nconst hasNextPage = nextCursor != null\n```\n\n当 `nextCursor` 为空时，保留本页数据并停止加载。',
          ),
    {
      connections: [
        {
          id: 'A',
          preset: 'deepseek',
          provider: 'DeepSeek',
          model: 'deepseek-flash',
          apiKey: 'local-only',
          baseUrl: 'https://api.deepseek.com',
          maxTokens: 8192,
        },
      ],
    },
  )
  const session = await app.sessions.create({
    name: '列表页 · 分页与加载状态',
    model: 'A',
    thinking: 'high',
  })
  const a = session.initialBranchId
  const task = '检查一下分页逻辑，帮我确认应该在什么时候停止加载。'
  await session.control({
    kind: 'rename',
    branch: a,
    name: '分页逻辑',
    guard: await session.guard(a, 'rename'),
  })
  await session.send({ to: a, text: task })
  await session.idle()
  const page = await window()
  await page.getByText('我先检查分页的入口。').waitFor()
  const timeline = page.locator('.timeline')
  assert.equal(await timeline.getByText(task, { exact: true }).count(), 1)
  const summary = timeline.locator('.tools summary')
  assert.match(await summary.innerText(), /src\/index\.ts/)
  await button(page, '复制代码').waitFor()
  await click(page, '项目可读写')
  await page.getByText(/系统命令已关闭/).waitFor()
  await page.keyboard.press('Escape')
  await page.mouse.move(0, 0)
  await shot(page, 'workday')
  for (const width of [1280, 1024, 768, 600, 375, 320]) {
    await page.setViewportSize({ width, height: 780 })
    for (const selector of ['.top-line', '.branch-head', '.compose', '.timeline', '.compose-actions']) {
      const ok = await page
        .locator(selector)
        .first()
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
      assert.ok(ok, selector + ' ' + width)
    }
    if (width === 375) {
      await shot(page, 'workday-mobile')
      await page.emulateMedia({ colorScheme: 'dark' })
      await shot(page, 'workday-dark')
    }
  }
  await summary.click()
  await timeline.getByText(/export const page=1/).waitFor()
  assert.equal(await timeline.locator('.agent-entry').count(), 2)
})
test('模型文本只能经确认打开明确的网页，内嵌图片和 HTML 不触发网络请求', async (t) => {
  const { app, window } = await bench(t, () =>
    frames(
      '[查看结果](https://example.org/review) [不可用](file:///tmp/a) ![示意图](https://example.org/demo.png) <img src="https://example.org/raw.png"/>',
    ),
  )
  const session = await app.sessions.create({ name: '外链' })
  const page = await window()
  const remote: string[] = []
  await page.route('https://example.org/**', (route) => {
    remote.push(route.request().url())
    return route.abort()
  })
  await session.send({ to: session.initialBranchId, text: '给出链接' })
  await session.idle()
  await page.getByText('查看结果', { exact: true }).waitFor()
  assert.equal(await page.locator('.markdown a,.markdown img').count(), 0)
  await page.getByText('查看结果', { exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('https://example.org/review', { exact: true }).waitFor()
  const link = dialog.getByRole('link', { name: '打开网页' })
  assert.equal(await link.getAttribute('href'), 'https://example.org/review')
  assert.match((await link.getAttribute('rel')) ?? '', /noreferrer/)
  await page.keyboard.press('Escape')
  assert.deepEqual(remote, [])
})

test('直接打开工作台源文件时给出受限启动指引，不请求本机端口或外部页面', async (t) => {
  const browser = await launchBrowser()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 375, height: 720 } })
  const outside: string[] = []
  page.on('request', (r) => {
    if (!r.url().startsWith('file:')) outside.push(r.url())
  })
  await page.goto(new URL('../../src/web/index.html', import.meta.url).href)
  assert.match(await page.locator('#root').innerText(), /--read-only --single-workspace/)
  assert.deepEqual(outside, [])
  assert.equal(await page.locator('main').evaluate((el) => el.clientWidth >= el.scrollWidth), true)
  await shot(page, 'direct')
})
