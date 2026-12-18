import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, button, click } from '../support/browser.ts'

async function settle(session: { idle: () => Promise<void> }) {
  await session.idle()
}

type SummaryMaterial = {
  selection: string[]
  focus?: string
  purpose?: string
  records: { record: string; text: string }[]
}

function materials(packets: { tools?: unknown[]; messages: { content: string }[] }[]) {
  return packets
    .filter((p) => !p.tools?.length)
    .map((p) => JSON.parse(p.messages.at(-1)?.content ?? '{}') as SummaryMaterial)
}

test('压缩命令选中只保留可移除标签，再次发送一次摘要压缩全部对话并核对原文', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '压缩命令' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  assert.equal(before.length, 6)
  assert.equal(new Set(before.map((r) => r.segment)).size, 3)
  const base = provider.packets.length
  const page = await window()

  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('/')
  const menu = page.locator('.suggestions')
  await menu.getByText('自定义压缩', { exact: true }).waitFor()
  const top = await menu.locator('.option').allTextContents()
  assert.match(top[0], /压缩.*发送后直接压缩全部对话/)
  assert.match(top[1], /自定义压缩.*发送后弹窗选择范围和方式/)
  await input.press('Escape')

  await page.setViewportSize({ width: 360, height: 760 })
  await button(page, '添加引用、命令或技能').click()
  const search = page.getByRole('textbox', { name: '筛选候选项' })
  await search.fill('压缩')
  await menu.getByText('自定义压缩', { exact: true }).waitFor()
  const options = menu.locator('.option')
  assert.equal(await options.count(), 2)
  assert.match(await options.nth(0).innerText(), /压缩[\s\S]*发送后直接压缩全部对话/)
  assert.match(await options.nth(1).innerText(), /自定义压缩[\s\S]*发送后弹窗选择范围和方式/)
  assert.equal(await options.nth(0).isVisible(), true)
  assert.equal(await options.nth(1).isVisible(), true)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 900 })

  await input.fill('保留的草稿 /压缩')
  await menu.getByText('压缩', { exact: true }).waitFor()
  await input.press('Enter')
  const tag = page.locator('.compose .chips .command-tag')
  await tag.waitFor()
  assert.match(await tag.innerText(), /压缩[\s\S]*发送后直接压缩全部对话/)
  assert.equal(await input.inputValue(), '保留的草稿 ')
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)

  await input.press('Enter')
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base + 1)
  const [material] = materials(provider.packets.slice(base))
  assert.deepEqual(
    material.selection,
    before.map((r) => r.id),
  )
  assert.deepEqual(
    material.records.map((r) => r.record),
    before.map((r) => r.id),
  )
  const after = await session.history({ current: a })
  assert.equal(after.length, 1)
  assert.equal(after[0].kind, 'summary')
  assert.equal((await session.replacements(a)).length, 1)
  assert.equal(await input.inputValue(), '保留的草稿 ')
  assert.equal(await tag.count(), 0)

  const dialog = page.getByRole('dialog')
  await page.locator('.entry.replaced-entry').getByRole('button', { name: '查看原文' }).click()
  await dialog.getByRole('heading', { name: '选区原文' }).waitFor()
  await dialog.locator('[data-record]').first().waitFor()
  const shown = await dialog
    .locator('[data-record]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-record')))
  assert.deepEqual(
    shown,
    before.map((r) => r.id),
  )
  await page.keyboard.press('Escape')
})

test('自定义压缩每次默认全选，取消和关闭不提交，局部选区可改方式与摘要重点', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '自定义压缩' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const segments = before.map((r) => r.segment).filter((id, i, rows) => i === 0 || id !== rows[i - 1])
  assert.equal(segments.length, 3)
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const dialog = page.getByRole('dialog')
  const menu = page.locator('.suggestions')

  async function openWithPlus() {
    await button(page, '添加引用、命令或技能').click()
    const search = page.getByRole('textbox', { name: '筛选候选项' })
    await search.fill('压缩')
    await menu.getByText('自定义压缩', { exact: true }).click()
    await page.locator('.compose .chips .command-tag').waitFor()
    await button(page, '发送消息').click()
    await dialog.getByRole('heading', { name: '压缩上下文' }).waitFor()
  }
  async function openWithSlash() {
    await input.fill('保留的草稿 /自定义压缩')
    await menu.getByText('自定义压缩', { exact: true }).waitFor()
    await input.press('Enter')
    await page.locator('.compose .chips .command-tag').waitFor()
    await input.press('Enter')
    await dialog.getByRole('heading', { name: '压缩上下文' }).waitFor()
  }
  async function expectWholeRange() {
    const first = dialog.getByLabel('开始位置')
    const last = dialog.getByLabel('结束位置')
    await first.waitFor()
    assert.equal(await first.inputValue(), segments[0])
    assert.equal(await last.inputValue(), segments.at(-1))
    await dialog.getByText('已选 6 条记录', { exact: true }).waitFor()
  }

  await input.fill('保留的草稿')
  await openWithPlus()
  assert.equal(await input.inputValue(), '保留的草稿')
  await expectWholeRange()
  await click(page, '主动省略')
  assert.equal(await dialog.getByLabel('摘要重点（可选）').count(), 0)
  await click(page, '摘要压缩')
  await dialog.getByLabel('摘要重点（可选）').waitFor()
  await expectWholeRange()
  assert.equal(provider.packets.length, base)
  assert.equal((await session.history({ current: a })).length, 6)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.compose .chips .command-tag').count(), 0)
  assert.equal(await input.inputValue(), '保留的草稿')
  assert.equal(provider.packets.length, base)
  assert.equal((await session.history({ current: a })).length, 6)

  await openWithSlash()
  await expectWholeRange()
  const first = dialog.getByLabel('开始位置')
  const last = dialog.getByLabel('结束位置')
  await first.selectOption(segments[1])
  await last.selectOption(segments[1])
  await dialog.getByText('已选 2 条记录', { exact: true }).waitFor()
  await click(page, '取消')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(provider.packets.length, base)
  assert.equal((await session.history({ current: a })).length, 6)

  await openWithSlash()
  await expectWholeRange()
  const first2 = dialog.getByLabel('开始位置')
  const last2 = dialog.getByLabel('结束位置')
  await first2.selectOption(segments[1])
  await last2.selectOption(segments[1])
  await dialog.getByLabel('摘要重点（可选）').fill('保留错误码')
  await click(page, '确认压缩')
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal(provider.packets.length, base + 1)
  const [material] = materials(provider.packets.slice(base))
  assert.deepEqual(
    material.selection,
    before.slice(2, 4).map((r) => r.id),
  )
  assert.equal(material.focus, '保留错误码')
  const after = await session.history({ current: a })
  assert.equal(after.length, 5)
  assert.equal(after[2].kind, 'summary')
  assert.equal((await session.replacements(a)).length, 1)

  await page.locator('.entry.replaced-entry').getByRole('button', { name: '查看原文' }).click()
  await dialog.getByRole('heading', { name: '选区原文' }).waitFor()
  await dialog.locator('[data-record]').first().waitFor()
  const shown = await dialog
    .locator('[data-record]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-record')))
  assert.deepEqual(
    shown,
    before.slice(2, 4).map((r) => r.id),
  )
  await page.keyboard.press('Escape')
})

test('空分支不进入压缩命令，切换分支保留待发送标签且不自动执行', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '分支命令' })
  const a = session.initialBranchId
  for (const text of ['保留在起始分支', '第二轮']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  await session.fork({ from: { start: a }, name: '空分支' })
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('草稿 /自定义压缩')
  await page.locator('.suggestions').getByText('自定义压缩', { exact: true }).waitFor()
  await input.press('Enter')
  const tag = page.locator('.compose .chips .command-tag')
  await tag.waitFor()
  assert.match(await tag.innerText(), /自定义压缩/)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)

  await click(page, '空分支')
  await page.getByRole('heading', { name: '空分支', exact: true }).waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(await tag.count(), 0)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)

  await button(page, '添加引用、命令或技能').click()
  await page.getByRole('textbox', { name: '筛选候选项' }).fill('压缩')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await page.getByText('当前分支还没有可选内容，请先发送消息。').waitFor()
  assert.equal(await tag.count(), 0)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)
  assert.equal(
    (
      await session.history({
        current: (await session.snapshot()).branches.find((b) => b.name === '空分支')?.id ?? '',
      })
    ).length,
    0,
  )
  await page.keyboard.press('Escape')

  await click(page, '起始分支')
  await page.getByRole('heading', { name: '起始分支', exact: true }).waitFor()
  assert.equal(await input.inputValue(), '草稿 ')
  await tag.waitFor()
  assert.match(await tag.innerText(), /自定义压缩[\s\S]*发送后弹窗选择范围和方式/)
  await page.getByRole('button', { name: '移除命令 自定义压缩' }).click()
  assert.equal(await tag.count(), 0)
  assert.equal(await input.inputValue(), '草稿 ')
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)
})

test('压缩命令跨历史分页覆盖当前分支全部上下文', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '分页全选' })
  const a = session.initialBranchId
  for (let i = 0; i < 41; i++) {
    await session.send({ to: a, text: '第 ' + i + ' 段内容' })
    await session.idle()
  }
  const before = await session.history({ current: a })
  assert.equal(before.length, 82)
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('/压缩')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).waitFor()
  await input.press('Enter')
  await page.locator('.compose .chips .command-tag').waitFor()
  await input.press('Enter')
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal(provider.packets.length, base + 1)
  const [material] = materials(provider.packets.slice(base))
  assert.equal(material.selection.length, 82)
  assert.deepEqual(
    material.selection,
    before.map((r) => r.id),
  )
  const after = await session.history({ current: a })
  assert.equal(after.length, 1)
  assert.equal(after[0].kind, 'summary')
  const original = await session.read({ range: { originalOf: after[0].id } })
  assert.deepEqual(
    (original.lines ?? []).map((r) => r.id),
    before.map((r) => r.id),
  )
})
