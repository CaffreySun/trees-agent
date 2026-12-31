import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { bench, button, chooseModel, click, launchBrowser, shot } from '../support/browser.ts'
import { fixture, frames } from '../support/completions.ts'

test('中文路径、邮箱和紧跟汉字的 @ 原样发送，空格或标点后才选择引用', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '中文输入' })
  const a = session.initialBranchId
  await session.fork({ from: { start: a }, name: '复查' })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const menu = page.locator('.suggestions')
  const lines = [
    '请比较 文档/说明.md',
    '请核对 用户@域名.com',
    '请给@复查',
    '请查 user_@example.com',
    '请查 文档-/说明.md',
    '请查 C:/说明.md',
  ]
  for (const [i, line] of lines.entries()) {
    await input.fill(line)
    assert.equal(await menu.count(), 0)
    await input.press('Enter')
    await page.getByText('收到，已完成复核。', { exact: true }).nth(i).waitFor()
  }
  assert.deepEqual(
    (await session.history({ current: a })).filter((x) => x.kind === 'message').map((x) => x.text),
    lines,
  )
  for (const text of ['请给 @复查', '请给，@复查']) {
    await input.fill(text)
    await menu.getByText('复查', { exact: true }).waitFor()
    await input.press('Enter')
    assert.equal(await input.inputValue(), text + ' ')
  }
  assert.equal(provider.packets.length, lines.length)
})

test('服务未收到消息，切换模型后只需点重试，沿用原编号投递一次', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '重试' })
  const branch = session.initialBranchId
  const page = await window()
  const ids: string[] = []
  await page.route('**/commands', async (route) => {
    ids.push(route.request().postDataJSON().operationId)
    if (ids.length === 1) await route.abort()
    else await route.continue()
  })
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('示例')
  await click(page, '发送消息')
  await page.getByText(/未查到回执，请核对历史/).waitFor()
  await session.control({
    kind: 'model',
    model: 'B',
    branch,
    guard: await session.guard(branch, 'model'),
  })
  await button(page, '切换模型').filter({ hasText: 'small' }).waitFor()
  const row = page.locator('.queue-row')
  assert.equal(await row.getByRole('button', { name: '重试', exact: true }).count(), 1)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, 0)
  await row.getByRole('button', { name: '重试', exact: true }).click()
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.equal(ids.length, 2)
  assert.ok(ids[0])
  assert.equal(ids[0], ids[1])
  assert.deepEqual(
    provider.packets.map((packet) => packet.model),
    ['small'],
  )
  assert.equal((await session.history({ current: branch }))[0].text, '示例')
})

test('技能更新并重选后仍只有一个标签，移除后不把技能正文发给模型', async (t) => {
  const { app, window, provider, workspace } = await bench(t)
  const session = await app.sessions.create({ name: '更新技能' })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const menu = page.locator('.suggestions')
  const chips = page.locator('.chips button')
  await input.fill('/复核')
  await menu.getByText('复核', { exact: true }).click()
  await input.fill('检查草稿')
  writeFileSync(
    join(workspace, '.agents/skills/check/SKILL.md'),
    '---\nname: 复核\ndescription: 更新描述\n---\n只看新版规则',
  )
  await app.sessions.create({ name: '触发目录刷新' })
  await input.fill('检查草稿 /复核')
  await menu.getByText('项目 · 更新描述', { exact: true }).waitFor()
  assert.deepEqual(await chips.allTextContents(), ['/ 复核'])
  await menu.getByText('复核', { exact: true }).click()
  assert.deepEqual(await chips.allTextContents(), ['/ 复核'])
  await chips.click()
  assert.equal(await chips.count(), 0)
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  const [message] = await session.history({ current: session.initialBranchId })
  assert.equal(message.skills?.length ?? 0, 0)
  assert.doesNotMatch(JSON.stringify(provider.packets[0].messages), /只看新版规则/)
})

test('草稿选中的技能超限后沿用原有标签，不显示内部标识或弹窗', async (t) => {
  const { app, window, workspace, provider } = await bench(t)
  await app.sessions.create({ name: '选中技能' })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('/复核')
  await page.locator('.suggestions').getByText('复核', { exact: true }).click()
  await input.fill('核对一下')
  const chip = page.locator('.chips button')
  assert.equal(await chip.innerText(), '/ 复核')
  writeFileSync(join(workspace, '.agents/skills/check/SKILL.md'), Buffer.alloc(1024 * 1024 + 1, 97))
  await app.sessions.create({ name: '目录已更新' })
  await page.locator('.session-row').filter({ hasText: '目录已更新' }).waitFor()
  assert.equal(await chip.innerText(), '/ 已变更的技能')
  assert.equal(await page.getByRole('dialog').count(), 0)
  await chip.click()
  assert.equal(await chip.count(), 0)
  assert.equal(await input.inputValue(), '核对一下')
  assert.equal(provider.packets.length, 0)
})

const candidatePath = join('src', 'index.ts')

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
  await page.locator('.suggestions').getByText(candidatePath, { exact: true }).click()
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
  assert.equal(await input.inputValue(), '请复核 \n@' + candidatePath + ' @接口约定 /forknone\n')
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
    [candidatePath, b],
  )
  assert.deepEqual(await session.history({ current: b }), [])
  assert.match(JSON.stringify(provider.packets[0].messages), /仅复核测试材料/)
})

for (const [other, remove] of [
  ['复查', 0],
  ['复查', 1],
  ['校验', 0],
  ['复核', 0],
] as const) {
  test(`相邻引用 @复查 @${other} 删除第 ${remove + 1} 个时保留另一个标识`, async (t) => {
    const { app, window, provider } = await bench(t)
    const session = await app.sessions.create({ name: '编辑引用' })
    const current = session.initialBranchId
    const names = ['复查', other]
    for (const name of names) await session.fork({ from: { start: current }, name })
    const page = await window()
    const input = page.getByRole('textbox', { name: '消息', exact: true })
    for (const [index, name] of names.entries()) {
      await input.fill((await input.inputValue()) + '@' + name)
      await page
        .locator('.suggestions')
        .getByText(name, { exact: true })
        .nth(other === '复查' ? index : 0)
        .click()
    }
    const ids = () =>
      page
        .locator('.compose .chips span[title]')
        .evaluateAll((list) => list.map((el) => el.getAttribute('title')))
    const before = await ids()
    assert.equal(new Set(before).size, 2)
    const kept = 1 - remove
    await input.evaluate(
      (el: HTMLTextAreaElement, index) => el.setSelectionRange(index * 4, index * 4 + 4),
      remove,
    )
    await input.press('Backspace')
    assert.equal(await input.inputValue(), '@' + names[kept] + ' ')
    assert.deepEqual(await ids(), [before[kept]])
    await click(page, '发送消息')
    await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
    const [message] = await session.history({ current })
    assert.deepEqual(message.mentions, [{ kind: 'branch', id: before[kept], span: [0, 3] }])
    const user = provider.packets[0].messages.find((m) => m.role === 'user')
    assert.deepEqual(JSON.parse(user?.content ?? '{}').mentions, message.mentions)
  })
}

test('上下文按内容选择，反向连选、同文区分和分叉范围一致', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '排查登录问题' })
  const branch = session.initialBranchId
  for (const text of [
    '检查登录过期的原因。',
    '继续',
    '核对登录回调和刷新流程。',
    '继续',
    '总结修复建议。',
  ]) {
    await session.send({ to: branch, text })
    await session.idle()
  }
  const page = await window()
  await click(page, '上下文')
  const view = page.locator('.context-view')
  const boxes = view.getByRole('checkbox')
  await boxes.first().waitFor()
  assert.doesNotMatch(await view.innerText(), /第\s*\d+\s*段|从此段|起止段|\d+\s*段/)
  assert.equal(await boxes.count(), 5)
  await view.getByText('10 条记录', { exact: true }).waitFor()
  await shot(page, 'context')
  await view.getByText('核对登录回调和刷新流程。', { exact: true }).click()
  await view.getByRole('checkbox', { name: '选择 检查登录过期的原因。' }).check()
  assert.equal(await view.getByRole('checkbox', { checked: true }).count(), 3)
  await view.getByText('已选 6 条记录', { exact: true }).waitFor()
  await shot(page, 'context-range')
  await click(page, '压缩')
  const dialog = page.getByRole('dialog')
  const first = dialog.getByLabel('开始位置')
  const last = dialog.getByLabel('结束位置')
  await first.waitFor()
  const choices = await first.locator('option').allTextContents()
  assert.equal(new Set(choices).size, 5)
  assert.ok(choices.every((x) => !x.includes('段')))
  assert.equal(await first.locator('option:checked').textContent(), '检查登录过期的原因。')
  assert.equal(await last.locator('option:checked').textContent(), '核对登录回调和刷新流程。')
  await dialog.getByText('已选 6 条记录').waitFor()
  await shot(page, 'context-confirm')
  await page.keyboard.press('Escape')
  await click(page, '全选')
  await view.getByText('已选 10 条记录').waitFor()
  await click(page, '清除')
  assert.equal(await view.getByRole('checkbox', { checked: true }).count(), 0)
  await page.setViewportSize({ width: 360, height: 760 })
  await boxes.nth(3).check()
  await view.getByText('已选 2 条记录', { exact: true }).waitFor()
  assert.ok(await view.evaluate((v) => v.scrollWidth <= v.clientWidth))
  assert.equal(
    (await button(page, '发送摘要').boundingBox())?.y,
    (await button(page, '压缩').boundingBox())?.y,
  )
  await shot(page, 'context-mobile')
  await button(page, '查看 2 条记录').nth(3).click()
  await dialog.getByRole('heading', { name: '上下文记录' }).waitFor()
  await dialog.locator('[data-record]').first().waitFor()
  assert.equal(await dialog.locator('[data-record]').count(), 2)
  await shot(page, 'context-records')
  await dialog.getByRole('button', { name: '查看所在上下文' }).click()
  await dialog.getByText('已选中', { exact: true }).waitFor()
  assert.equal(await dialog.locator('[data-record]').count(), 10)
  assert.doesNotMatch(await dialog.innerText(), /整段|所在段|段末|选段/)
  await page.keyboard.press('Escape')
  await button(page, '从这里分叉').nth(3).click()
  await dialog.getByText('将继承 8 条记录').waitFor()
  assert.equal(await dialog.getByLabel('继承到').locator('option:checked').textContent(), choices[3])
  await page.getByLabel('分支名称').fill('继续核对')
  await click(page, '创建分支')
  await page.getByRole('heading', { name: '继续核对', exact: true }).waitFor()
  const child = (await session.snapshot()).branches.find((b) => b.name === '继续核对')
  assert.ok(child)
  assert.equal((await session.history({ current: child.id })).length, 8)
})

test('搜索结果前面插入新命中时，默认选中和键盘选中的记录都保持原位', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '搜索刷新' })
  const a = session.initialBranchId
  const b = (await session.fork({ from: { start: a }, name: '分支乙' })).branchId
  const append = async (to: string, text: string) => {
    await session.send({ to, text })
    await session.idle()
  }
  await append(b, '落雨乙一')
  await append(b, '落雨乙二')
  const page = await window()
  await click(page, '搜索记录')
  const query = page.getByLabel('关键词或记录编号')
  const selected = page.locator('.hit[data-active="true"] .raw')
  const hits = page.locator('.hits')
  await query.fill('落雨')
  await hits.getByText('2 条记录', { exact: true }).waitFor()
  assert.equal(await selected.innerText(), '落雨乙一')
  let searches = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/read') && request.postDataJSON().kind === 'search') searches++
  })
  await session.control({
    branch: a,
    kind: 'rename',
    name: '甲改名',
    guard: await session.guard(a, 'rename'),
  })
  await page
    .getByLabel('搜索范围')
    .locator('option')
    .filter({ hasText: '甲改名' })
    .waitFor({ state: 'attached' })
  assert.equal(searches, 0)
  await append(a, '落雨甲一')
  await hits.getByText('3 条记录', { exact: true }).waitFor()
  assert.equal(await selected.innerText(), '落雨乙一')
  await query.press('ArrowDown')
  assert.equal(await selected.innerText(), '落雨乙二')
  await append(a, '落雨甲二')
  await hits.getByText('4 条记录', { exact: true }).waitFor()
  assert.deepEqual(await hits.locator('.raw').allTextContents(), [
    '落雨甲一',
    '落雨甲二',
    '落雨乙一',
    '落雨乙二',
  ])
  assert.equal(await selected.innerText(), '落雨乙二')
  await query.press('Enter')
  await page.locator('.source-view .entry.found').getByText('落雨乙二', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await query.press('ArrowDown')
  assert.equal(await selected.innerText(), '落雨甲一')
  await page.getByLabel('搜索范围').selectOption(b)
  await hits.getByText('2 条记录', { exact: true }).waitFor()
  assert.equal(await selected.innerText(), '落雨乙一')
})

for (const scope of ['会话', '分支']) {
  test(`搜索窗口保留关键词和${scope}范围，自动显示新写入的记录`, async (t) => {
    const { app, window } = await bench(t)
    const session = await app.sessions.create({ name: '搜索中的变化' })
    const to = session.initialBranchId
    const other = await session.fork({ from: { start: to } })
    const page = await window()
    await click(page, '搜索记录')
    const query = page.getByLabel('关键词或记录编号')
    const range = page.getByLabel('搜索范围')
    if (scope === '分支') await range.selectOption(to)
    await query.fill('落雨')
    await page.getByText('0 条记录', { exact: true }).waitFor()
    await session.send({ to: other.branchId, text: '别处落雨' })
    await session.idle()
    await session.send({ to, text: '今晚会落雨吗' })
    await session.idle()
    await page.locator('.hit-text').filter({ hasText: '今晚会落雨吗' }).waitFor()
    assert.equal(await query.inputValue(), '落雨')
    assert.equal(await range.inputValue(), scope === '会话' ? 'session' : to)
    assert.equal(await page.locator('.hit-text').count(), scope === '会话' ? 2 : 1)
  })
}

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
  await page.getByRole('checkbox', { name: /选择 服务端失败返回 E104/ }).check()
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
  await click(page, '发送摘要')
  await page.getByLabel('接收分支').selectOption(target)
  await page.getByLabel('摘要重点（可选）').fill('保存错误码')
  await click(page, '生成并投递')
  await page.getByRole('heading', { name: '发送摘要' }).waitFor({ state: 'hidden' })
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
  await page.getByText('已选中', { exact: true }).waitFor()
  await shot(page, 'origin')
  await click(page, '从这里分叉')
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

test('加号同时提供文件、分支、命令和技能，手机也能在原位置继续编辑', async (t) => {
  const { window, app, provider } = await bench(t)
  await app.sessions.create({ name: '新入口' })
  const page = await window(375)
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('请检查边界。')
  await input.press('Home')
  await input.press('ArrowRight')
  const add = button(page, '添加引用、命令或技能')
  await add.click()
  const search = page.getByRole('textbox', { name: '筛选候选项' })
  const menu = page.locator('.suggestions')
  assert.equal(await add.getAttribute('aria-expanded'), 'true')
  for (const name of ['起始分支', 'src', '新建分支', '复核'])
    await menu.getByText(name, { exact: true }).waitFor()
  await shot(page, 'composer-add')
  await search.fill('src')
  await button(page, '进入目录 src').waitFor()
  await search.press('ArrowRight')
  await menu.getByText(candidatePath, { exact: true }).waitFor()
  await search.fill('index.ts')
  await shot(page, 'browse-compact')
  await search.press('Enter')
  const expected = '请@' + candidatePath + ' 检查边界。'
  assert.equal(await input.inputValue(), expected)
  await add.click()
  await search.fill('不匹配')
  await search.press('Enter')
  await search.press('Escape')
  assert.equal(await input.inputValue(), expected)
  assert.equal(await input.evaluate((x) => document.activeElement === x), true)
  await add.click()
  await click(page, '命令与技能')
  assert.equal(await menu.getByText('起始分支').count(), 0)
  await search.fill('复核')
  await search.press('Enter')
  await page.locator('.compose .chips button').filter({ hasText: '复核' }).waitFor()
  assert.equal(provider.packets.length, 0)
  await input.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.equal(provider.packets.length, 1)
  const user = provider.packets[0].messages.find((m) => m.role === 'user')
  const message = JSON.parse(user?.content ?? '{}')
  assert.equal(message.text, expected)
  assert.equal(message.mentions?.[0]?.id, candidatePath)
  assert.match(JSON.stringify(provider.packets[0]), /仅复核测试材料/)
})

test('加号菜单支持键盘退出，取消分支命令后回到同一份草稿和光标', async (t) => {
  const { window, app, provider } = await bench(t)
  const session = await app.sessions.create({ name: '命令入口' })
  const page = await window(320)
  const draft = page.getByRole('textbox', { name: '消息', exact: true })
  const add = button(page, '添加引用、命令或技能')
  await draft.fill('甲乙丙')
  await draft.press('Home')
  await draft.press('ArrowRight')
  await add.click()
  const search = page.getByRole('textbox', { name: '筛选候选项' })
  await search.press('Tab')
  await page.keyboard.press('Escape')
  assert.equal(await draft.evaluate((el) => el === document.activeElement), true)
  await add.click()
  await search.fill('新建分支')
  await search.press('Enter')
  await click(page, '取消')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await draft.evaluate((el) => el === document.activeElement), true)
  await page.keyboard.insertText('中')
  assert.equal(await draft.inputValue(), '甲中乙丙')
  assert.equal((await session.snapshot()).branches.length, 1)
  assert.equal(provider.packets.length, 0)
})

test('用量圆环平时不显示文字，悬停和聚焦才显示比例，详情贴着圆环', async (t) => {
  const { window, app, provider } = await bench(t)
  await app.sessions.create({ name: '圆环位置' })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const meter = page.getByRole('button', { name: /上下文已用约 .*%/ })
  const tip = page.getByRole('tooltip')
  const panel = page.locator('.context-usage .menu-body')
  await page.mouse.move(0, 0)
  assert.equal(await meter.innerText(), '')
  assert.equal(await tip.count(), 0)
  await meter.hover()
  await tip.waitFor()
  assert.equal(await tip.innerText(), await meter.getAttribute('aria-label'))
  await shot(page, 'meter-hover')
  await page.mouse.move(0, 0)
  await tip.waitFor({ state: 'hidden' })
  await button(page, '切换模型').focus()
  await page.keyboard.press('Tab')
  await tip.waitFor()
  await page.keyboard.press('Enter')
  await panel.waitFor()
  await tip.waitFor({ state: 'hidden' })
  assert.doesNotMatch(await panel.innerText(), /%|草稿|排队|预设|指令/)
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  assert.equal(await meter.evaluate((e) => document.activeElement === e), true)
  const draft = '核对实际位置\n'.repeat(7)
  await input.fill(draft)
  for (const width of [1440, 920, 375, 320]) {
    await page.setViewportSize({ width, height: 780 })
    await meter.click()
    const box = await meter.boundingBox()
    const details = await panel.boundingBox()
    assert.ok(box && details)
    const gap = box.y - details.y - details.height
    assert.ok(gap >= 0 && gap <= 10, '弹窗间距 ' + gap)
    const center = box.x + box.width / 2
    assert.ok(details.x >= 6 && details.x + details.width <= width - 6)
    assert.ok(details.x < center && details.x + details.width > center)
    if (width === 1440) assert.ok(Math.abs(details.x + details.width / 2 - center) < 2)
    await input.click()
    await panel.waitFor({ state: 'hidden' })
  }
  assert.equal(await input.inputValue(), draft)
  assert.equal(provider.packets.length, 0)
})

test('上下文百分比跟随当前分支和模型，区分草稿和未知窗口', async (t) => {
  const { window, app, provider } = await bench(t, undefined, {
    connections: [
      { ...fixture, id: 'large' },
      { ...fixture, id: 'small', model: 'smaller', contextWindow: 32000 },
      { ...fixture, id: 'unknown', model: 'unknown-window', contextWindow: undefined },
    ],
  })
  const session = await app.sessions.create({ name: '用量' })
  await session.fork({ from: { start: session.initialBranchId }, name: '另一个分支' })
  const page = await window()
  const usage = page.getByRole('button', { name: /上下文已用约 .*%/ })
  const percent = async () => Number((await usage.getAttribute('aria-label'))?.match(/(\d+)%/)?.[1])
  const initial = await percent()
  assert.ok(initial > 0)
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('x'.repeat(16000))
  assert.equal(await percent(), initial)
  assert.equal(provider.packets.length, 0)
  await input.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  await button(page, '上下文已用约 ' + initial + '%').waitFor({ state: 'hidden' })
  const used = await percent()
  assert.ok(used > initial + 7)
  await usage.click()
  await page.getByText(/64,000 tokens/).waitFor()
  await shot(page, 'composer-usage')
  await page.keyboard.press('Escape')
  await chooseModel(page, 'smaller')
  await button(page, '上下文已用约 ' + used + '%').waitFor({ state: 'hidden' })
  assert.ok(Math.abs((await percent()) - used * 2) <= 1)
  await chooseModel(page, 'unknown-window')
  const unknown = button(page, '上下文用量未知')
  await unknown.click()
  await page.getByText('窗口大小未知').waitFor()
  await page.keyboard.press('Escape')
  await click(page, '另一个分支')
  assert.equal(await percent(), initial)
  assert.equal(provider.packets.length, 1)
})

test('已有网关显示参考窗口，可在输入框旁校准，保留草稿且不请求模型', async (t) => {
  const { window, app, provider } = await bench(t, undefined, { connections: [] })
  await app.settings.addConnections({
    provider: 'DemoGW',
    baseUrl: 'http://127.0.0.1:1234/v1',
    version: (await app.workspace()).version,
    remember: true,
    keyless: true,
    models: [{ id: 'flash', model: 'demo-lab/deepseek-v4.1-flash', maxTokens: 4096 }],
  })
  await app.settings.setDefault('flash', 'project', (await app.workspace()).version)
  await app.sessions.create({ name: '窗口', model: 'flash', thinking: 'max' })
  const page = await window(375)
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('保留这一条草稿')
  const meter = page.getByRole('button', { name: /上下文已用/ })
  await meter.click()
  await page.getByText(/参考 OpenRouter/).waitFor()
  await page.getByText(/1,048,576 tokens/).waitFor()
  assert.doesNotMatch(
    await page.locator('.context-usage .menu-body').innerText(),
    /%|网关实际|不含草稿|窗口大小未知/,
  )
  await page.getByRole('tooltip').waitFor({ state: 'hidden' })
  await shot(page, 'composer-reference')
  await click(page, '设置上下文窗口')
  const field = page.getByLabel('上下文窗口', { exact: true })
  assert.equal(await field.inputValue(), '')
  await field.fill('64000')
  const saved = page.waitForResponse((r) => r.url().endsWith('/connections/model') && r.ok())
  await click(page, '保存设置')
  const edit = (await saved).request()
  assert.equal(new URL(edit.url()).pathname, '/v1/global/connections/model')
  assert.equal(edit.headers()['x-trees-workspace'], undefined)
  await meter.click()
  await page.getByText(/64,000 tokens/).waitFor()
  assert.equal(await page.getByText(/参考 OpenRouter/).count(), 0)
  assert.equal(await input.inputValue(), '保留这一条草稿')
  assert.equal(provider.packets.length, 0)
})

test('窄屏运行中加号、模型、用量、停止和发送互不遮挡', async (t) => {
  const finish = Promise.withResolvers<Response>()
  const { window, app } = await bench(t, () => finish.promise, {
    projectAccess: 'write',
    connections: [
      {
        ...fixture,
        id: 'flash',
        provider: 'DemoGW',
        model: 'demo-lab/deepseek-v4.1-flash',
        contextWindow: undefined,
      },
    ],
  })
  const session = await app.sessions.create({ name: '组合使用', model: 'flash', thinking: 'max' })
  const page = await window(320)
  try {
    await session.send({ to: session.initialBranchId, text: '检查分页。' })
    const stop = button(page, '停止分支')
    await stop.waitFor()
    const usage = page.getByRole('button', { name: /上下文已用/ })
    const actions = [
      button(page, '添加引用、命令或技能'),
      button(page, '切换模型'),
      usage,
      stop,
      button(page, '发送消息'),
    ]
    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: 780 })
      let edge = 0
      for (const action of actions) {
        const box = await action.boundingBox()
        assert.ok(box && box.x >= edge && box.width > 20 && box.x + box.width <= width)
        edge = box.x + box.width
      }
      const modelText = await button(page, '切换模型').innerText()
      assert.equal(await usage.locator('svg').isVisible(), true)
      assert.equal(await usage.innerText(), '')
      if (width <= 375) assert.doesNotMatch(modelText, /demo-lab/)
      else assert.match(modelText, /demo-lab\/deepseek-v4.1-flash/)
      assert.match(modelText, /Max/)
      await shot(page, 'compose-busy-' + width)
    }
    await click(page, '添加引用、命令或技能')
    await click(page, '文件与分支')
    await button(page, '进入目录 src').waitFor()
    await page.keyboard.press('Escape')
  } finally {
    finish.resolve(frames('检查完成。'))
    await session.idle()
  }
})

test('工具记录按调用展示命令、文件和输出，保留每次响应的回查入口', async (t) => {
  const command = "printf 'waited\\n'"
  const { app, window } = await bench(
    t,
    (_, i) => {
      if (i === 0)
        return frames('我先核对分支，再检查入口文件和命令输出。', [
          { name: 'list_trees_branches', args: {} },
        ])
      if (i === 1) return frames('', [{ name: 'read', args: { path: 'src/index.ts' } }])
      if (i === 2) return frames('', [{ name: 'bash', args: { command, timeout: 30 } }])
      return frames('入口文件已读取。命令执行成功，输出为 `waited`。')
    },
    { allowShell: true },
  )
  const session = await app.sessions.create({ name: '检查命令输出' })
  await session.send({
    to: session.initialBranchId,
    text: '检查当前分支和入口文件，验证命令能否正常执行。',
  })
  await session.idle()
  const page = await window()
  const timeline = page.locator('.timeline')
  await timeline.getByText(/入口文件已读取/).waitFor()
  const summaries = timeline.locator('.tools summary')
  assert.equal(await summaries.count(), 3)
  await shot(page, 'tool-list')
  assert.equal(await timeline.getByText('查看本轮输入', { exact: true }).count(), 1)
  assert.equal(await timeline.locator('.agent-entry time:visible').count(), 1)
  assert.deepEqual(await summaries.allInnerTexts(), ['全部分支', 'src/index.ts', command])
  assert.equal(await summaries.nth(0).locator('svg.lucide-git-branch').count(), 1)
  assert.equal(await summaries.nth(1).locator('svg.lucide-file-text').count(), 1)
  const cmd = summaries.nth(2)
  assert.equal(await cmd.locator('svg.lucide-square-terminal').count(), 1)
  assert.match((await cmd.getAttribute('aria-label')) ?? '', /执行命令.*已完成/)
  assert.ok((await cmd.getAttribute('aria-label'))?.includes(command))
  assert.equal(await cmd.getAttribute('title'), '执行命令 · 已完成')
  assert.equal(await cmd.locator('.spin').count(), 0)
  await cmd.press('Enter')
  const active = timeline.locator('.tools').nth(2)
  await active.getByRole('button', { name: '复制命令' }).waitFor()
  const detail = await active.innerText()
  assert.ok(detail.includes(command))
  assert.match(detail, /超时 30 秒/)
  assert.match(detail, /退出码 0/)
  assert.doesNotMatch(detail, /"command"|"timeout"|\[退出码/)
  await active.getByText('waited', { exact: true }).waitFor()
  await page.mouse.move(0, 0)
  await shot(page, 'tool-open')
  await active.getByRole('button', { name: '本轮操作' }).click()
  await active.getByRole('button', { name: '查看本轮输入' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('heading', { name: '本轮输入' }).waitFor()
  await dialog.locator('.tools summary').filter({ hasText: 'src/index.ts' }).waitFor()
  assert.equal(await dialog.getByText(command, { exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await active.getByRole('button', { name: '回查原件' }).click()
  await dialog.getByText(/waited\s+\[退出码 0\]/).waitFor()
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 320, height: 740 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(page, 'tool-mobile')
  assert.ok(await timeline.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await cmd.click()
  await summaries.first().click()
  await timeline
    .locator('.tools')
    .first()
    .getByText(/起始分支/)
    .first()
    .waitFor()
})

test('命令输出分页时，首屏、下一轮模型和搜索结果都有本次命令的退出码，续读不重跑', async (t) => {
  const command = "printf '%020000d' 0; exit 7"
  let runs = 0
  let cursor: string | undefined
  const { app, window, provider } = await bench(
    t,
    (_, i) => {
      if (i === 0) return frames('', [{ id: 'log', name: 'bash', args: { command } }])
      if (i === 2) return frames('', [{ id: 'more', name: 'read_tree', args: { target: { cursor } } }])
      return frames('完成')
    },
    {
      allowShell: true,
      approveCommand: async (q) => {
        runs++
        return q.command === command
      },
    },
  )
  const session = await app.sessions.create({ name: '分页命令' })
  const to = session.initialBranchId
  await session.send({ to, text: '运行检查' })
  await session.idle()
  const [, row] = await session.history({ current: to })
  const call = row.calls?.[0]
  assert.equal(call?.state, 'error')
  cursor = call.page?.cursor
  assert.ok(cursor)
  assert.equal(call.text, '0'.repeat(16384))
  assert.equal(call.exitCode, 7)
  const received = JSON.parse(provider.packets[1].messages.at(-1)?.content ?? '')
  assert.equal(received.exitCode, 7)
  assert.equal(received.text, call.text)
  const hits = () => session.search({ scope: 'session', term: '退出码 7' })
  assert.equal((await hits())[0].record, row.id)
  const page = await window(375)
  const shell = page.locator('.call').filter({ hasText: 'printf' })
  const summary = shell.locator('summary')
  await summary.getByText('失败', { exact: true }).waitFor()
  await summary.getByText('退出码 7', { exact: true }).waitFor()
  await summary.click()
  await page.getByRole('button', { name: '续读', exact: true }).waitFor()
  assert.equal(await page.locator('.tool-output').innerText(), call.text)
  await session.send({ to, text: '续读' })
  await session.idle()
  assert.equal((await hits())[0].record, row.id)
  const more = (await session.history({ current: to })).find((r) => r.calls?.[0].id === 'more')
    ?.calls?.[0]
  assert.equal(more?.page?.start, call.page?.end)
  assert.equal(more?.page?.end, call.page?.total)
  assert.equal(runs, 1)
})

test('工具进行中可单独展开，完成后保留展开状态、失败和完整多行命令', async (t) => {
  const release = Promise.withResolvers<boolean>()
  const command = "printf '%s\\n' '开始核对列表中的每一条记录并打印行号' {1..50}\nexit 7"
  const { app, window } = await bench(
    t,
    (_, i) =>
      i === 0
        ? frames('', [
            { name: 'read', args: { path: 'src/index.ts' } },
            { name: 'bash', args: { command, timeout: 20 } },
          ])
        : frames('入口文件可读。命令退出码为 7。'),
    { allowShell: true, approveCommand: () => release.promise },
  )
  const session = await app.sessions.create({ name: '核对多项结果' })
  const page = await window(320)
  const timeline = page.locator('.timeline')
  try {
    await session.send({ to: session.initialBranchId, text: '读取入口文件，并执行检查。' })
    const shell = timeline
      .locator('.call')
      .filter({ has: page.locator('summary svg.lucide-square-terminal') })
    const summary = shell.locator('summary')
    await summary.locator('.spin').waitFor()
    assert.equal(await summary.innerText(), command.split('\n')[0] + ' …')
    assert.match((await summary.getAttribute('aria-label')) ?? '', /执行命令.*进行中/)
    await shot(page, 'tool-in-flight')
    await summary.click()
    const input = shell.locator('.command-input pre')
    await input.waitFor()
    assert.equal(await input.textContent(), command)
    assert.equal(await timeline.locator('.tools').count(), 1)
    assert.equal(await timeline.locator('details[open]').count(), 1)
    assert.equal(await timeline.getByText('查看本轮输入').count(), 0)
    await shot(page, 'tool-running')
    release.resolve(true)
    await session.idle()
    await summary.getByText('失败').waitFor()
    assert.equal(await summary.locator('.spin').count(), 0)
    assert.equal(await summary.locator('svg.lucide-square-terminal').count(), 1)
    assert.match((await summary.getAttribute('aria-label')) ?? '', /执行命令.*失败/)
    await shell.getByText('退出码 7', { exact: true }).waitFor()
    assert.equal(await input.textContent(), command)
    assert.equal(await timeline.getByRole('button', { name: '本轮操作' }).count(), 1)
    assert.match(await shell.locator('.tool-output').innerText(), /49\s+50/)
    assert.ok(await timeline.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await summary.click()
    await input.waitFor({ state: 'hidden' })
    await button(page, '查看新消息').waitFor({ state: 'hidden' })
    assert.ok(
      await summary.locator('span').evaluateAll((els) => els.every((el) => el.clientHeight < 26)),
    )
    await page.mouse.move(0, 0)
    await shot(page, 'tool-failed')
    await summary.click()
    await shell.getByText('退出码 7', { exact: true }).waitFor()
    assert.ok(await summary.evaluate((node) => node.getBoundingClientRect().top > 0))
    await shot(page, 'tool-failed-open')
  } finally {
    release.resolve(false)
  }
})

test('不同工具操作同一文件时图标可区分，命令从运行到完成不换图标、不移动文字', async (t) => {
  const file = 'src/index.ts'
  const release = Promise.withResolvers<boolean>()
  const steps = [
    { name: 'read', args: { path: file } },
    { name: 'edit', args: { path: file, edits: [{ oldText: 'page=1', newText: 'page=2' }] } },
    { name: 'write', args: { path: file, content: 'export const page = 2\n' } },
    { name: 'bash', args: { command: 'wc -c src/index.ts' } },
    { name: 'bash', args: { command: 'cat src/index.ts' } },
  ]
  const { app, window } = await bench(
    t,
    (_, i) =>
      steps[i]
        ? frames(i === 0 ? '我先检查入口文件，再修改并核对结果。' : '', [steps[i]])
        : frames('已将初始页改为 2，文件内容已核对。'),
    {
      allowShell: true,
      approveCommand: async ({ command }) => (command === 'cat src/index.ts' ? release.promise : true),
    },
  )
  const session = await app.sessions.create({ name: '分页设置' })
  const page = await window()
  try {
    await session.send({ to: session.initialBranchId, text: '把初始页改为 2，确认修改已保存。' })
    const rows = page.locator('.timeline .tools summary')
    const last = rows.nth(4)
    await last.locator('.spin').waitFor()
    assert.deepEqual(await rows.allInnerTexts(), [
      file,
      file,
      file,
      'wc -c src/index.ts',
      'cat src/index.ts',
    ])
    const icons = await rows
      .locator('.tool-symbol > svg:first-child')
      .evaluateAll((nodes) => nodes.map((n) => n.innerHTML))
    assert.equal(new Set(icons).size, 4)
    assert.equal(icons[3], icons[4])
    for (const [i, name] of ['读取文件', '编辑文件', '写入文件'].entries()) {
      assert.equal(await rows.nth(i).getAttribute('title'), name + ' · 已完成')
    }
    const left = async () => last.locator('bdi').evaluate((el) => el.getBoundingClientRect().left)
    const position = await left()
    await shot(page, 'tool-icons')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    assert.equal(
      await last.locator('.spin').evaluate((el) => getComputedStyle(el).animationName),
      'none',
    )
    release.resolve(true)
    await session.idle()
    await last.locator('.spin').waitFor({ state: 'hidden' })
    assert.equal(await last.getAttribute('title'), '执行命令 · 已完成')
    assert.equal(await last.innerText(), 'cat src/index.ts')
    assert.equal(await last.locator('.tool-symbol > svg').innerHTML(), icons[4])
    assert.equal(await left(), position)
  } finally {
    release.resolve(false)
  }
})

test('工具记录区分投递回执和命令输出，同轮只保留一份位置与输入菜单', async (t) => {
  let target = ''
  const payload = '{"state":"queued","name":"test"}'
  const { app, window } = await bench(
    t,
    (_, i) =>
      i === 0
        ? frames('', [
            {
              name: 'send_to_trees_branch',
              args: { to: target, message: { text: '请核对入口文件。' } },
            },
            { name: 'bash', args: { command: `printf '%s' '${payload}'` } },
          ])
        : frames('消息已投递。'),
    { allowShell: true },
  )
  const session = await app.sessions.create({ name: '分支配合' })
  const to = session.initialBranchId
  target = (await session.fork({ from: { start: to }, name: '复核入口' })).branchId
  await session.send({ to, text: '请复核分支检查入口文件，并输出测试数据。' })
  await session.idle()
  const page = await window()
  const group = page.locator('.timeline .tools').first()
  const send = group.locator('.call').first()
  await send.locator('summary').waitFor()
  assert.equal(await send.locator('summary').innerText(), '复核入口')
  assert.equal(await send.locator('summary svg.lucide-send').count(), 1)
  await send.locator('summary').filter({ hasText: '复核入口' }).click()
  assert.equal(await group.getByRole('button', { name: '本轮操作' }).count(), 1)
  await send.getByText('已投递，等待写入').waitFor()
  await send.getByText('请核对入口文件。', { exact: true }).waitFor()
  assert.ok(!(await send.innerText()).includes(target))
  assert.doesNotMatch(await send.innerText(), /"message"|"to"|"state"/)
  const command = group.locator('.call').last()
  await command.locator('summary').click()
  await command.locator('.tool-output').waitFor()
  assert.equal(await command.locator('.tool-output').textContent(), payload)
  await shot(page, 'tool-batch')
  await group.getByRole('button', { name: '本轮操作' }).click()
  await group.getByRole('button', { name: /查看记录位置/ }).click()
  await page.getByRole('heading', { name: '记录位置' }).waitFor()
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
