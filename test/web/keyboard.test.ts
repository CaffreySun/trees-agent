import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { bench, button } from '../support/browser.ts'

for (const [toggle, sidebar] of [
  ['切换导航', '.nav'],
  ['分支关系', '.relations'],
] as const) {
  test('窄屏打开' + toggle + '时键盘不能发送遮罩下的草稿', async (t) => {
    const { app, window, provider } = await bench(t)
    await app.sessions.create({ name: '保留草稿' })
    const page = await window(390)
    const draft = page.getByRole('textbox', { name: '消息', exact: true })
    await draft.fill('暂不发送')
    const opener = button(page, toggle)
    await opener.press('Enter')
    const panel = page.locator(sidebar)
    await panel.waitFor()
    assert.ok(await panel.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Enter')
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.ok(await panel.isVisible())
    await page.keyboard.press(sidebar === '.nav' ? 'Control+k' : 'Meta+k')
    const query = page.getByLabel('关键词或记录编号')
    await query.waitFor()
    await page.keyboard.type('test')
    assert.equal(await query.inputValue(), 'test')
    await query.clear()
    await page.keyboard.press('Escape')
    await query.waitFor({ state: 'hidden' })
    assert.ok(await panel.evaluate((el) => el === document.activeElement))
    const outside = new Set<string>()
    for (let i = 0; i < 28; i++) {
      await page.keyboard.press('Tab')
      const covered = await page.evaluate(() => {
        const el = document.activeElement
        if (el?.closest('main')) return el.getAttribute('aria-label') || el.tagName
        return ''
      })
      if (covered) outside.add(covered)
      if (covered === '发送消息') {
        await page.keyboard.press('Enter')
        await page.getByText('暂不发送', { exact: true }).first().waitFor()
        break
      }
    }
    assert.equal(provider.packets.length, 0)
    assert.deepEqual([...outside], [])
    await page.keyboard.press('Escape')
    await page.locator(sidebar).waitFor({ state: 'hidden' })
    assert.ok(await opener.evaluate((el) => el === document.activeElement))
    assert.equal(await draft.inputValue(), '暂不发送')
  })
}

test('分支关系覆盖时一并隔离导航，放宽窗口后恢复键盘访问', async (t) => {
  const { app, window } = await bench(t)
  await app.sessions.create({ name: '改变宽度' })
  const page = await window(1000)
  await button(page, '分支关系').press('Enter')
  await page.locator('.relations').waitFor()
  const nav = page.locator('.nav button:visible').first()
  const canFocus = () =>
    nav.evaluate((button) => {
      button.focus()
      return document.activeElement === button
    })
  assert.equal(await canFocus(), false)
  await button(page, '打开拓扑图').press('Enter')
  await page.getByRole('dialog').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await button(page, '关闭分支关系').waitFor()
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.locator('.nav:not([inert])').waitFor()
  assert.equal(await canFocus(), true)
  await button(page, '切换导航').focus()
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '切换导航')
  await page.setViewportSize({ width: 1000, height: 900 })
  await page.locator('.nav[inert]').waitFor()
  assert.equal(await canFocus(), false)
  await button(page, '关闭分支关系').press('Enter')
  assert.equal(await canFocus(), true)
})

test('Shift+Tab 移到候选按钮后，焦点、高亮、辅助功能和回车选中同一命令', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '焦点转移' })
  await session.send({ to: session.initialBranchId, text: '可以压缩' })
  await session.idle()
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('/')
  const menu = page.locator('.suggestions')
  await menu.getByText('自定义压缩', { exact: true }).waitFor()
  await input.press('ArrowDown')
  const rows = menu.getByRole('row')
  assert.equal(await rows.nth(1).getAttribute('aria-selected'), 'true')
  const direct = rows.first()
  for (let i = 0; i < (await rows.count()) + 3; i++) {
    await page.keyboard.press('Shift+Tab')
    if (await direct.locator('button:focus').count()) break
  }
  assert.equal(await direct.locator('button:focus').count(), 1)
  assert.equal(await direct.getAttribute('aria-selected'), 'true')
  assert.equal(await direct.locator('.option[data-active="true"]').count(), 1)
  assert.equal(await input.getAttribute('aria-activedescendant'), await direct.getAttribute('id'))
  assert.match(await menu.ariaSnapshot(), /压缩.*直接压缩.*\[selected\]/)
  await page.keyboard.press('Tab')
  assert.equal(await rows.nth(1).getAttribute('aria-selected'), 'true')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  await button(page, '移除命令 压缩').waitFor()
  assert.equal((await session.history({ current: session.initialBranchId })).length, 2)
  await button(page, '移除命令 压缩').click()
  await input.fill('@')
  const browse = button(page, '进入目录 src')
  await browse.focus()
  const folder = rows.filter({ has: browse })
  assert.equal(await folder.getAttribute('aria-selected'), 'true')
  assert.equal(await input.getAttribute('aria-activedescendant'), await folder.getAttribute('id'))
  await page.keyboard.press('Enter')
  await menu.getByText(join('src', 'index.ts'), { exact: true }).waitFor()
})

test('方向键、辅助功能树和回车选中的候选保持一致', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '键盘选择' })
  await session.send({ to: session.initialBranchId, text: '可压缩内容' })
  await session.idle()
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const compose = page.locator('.compose')
  await input.fill('/')
  await compose.getByText('自定义压缩', { exact: true }).waitFor()
  const before = await compose.ariaSnapshot()
  await input.press('ArrowDown')
  const after = await compose.ariaSnapshot()
  assert.notEqual(before, after)
  assert.match(before, /压缩.*直接压缩.*\[selected\]/)
  assert.match(after, /自定义压缩.*选择范围.*\[selected\]/)
  const active = compose.locator('[aria-selected="true"]')
  const selected = async (box: typeof input, label: string) => {
    assert.equal(await active.count(), 1)
    assert.equal(await active.locator('.option[data-active="true"]').count(), 1)
    await active.getByText(label, { exact: true }).waitFor()
    const id = await box.getAttribute('aria-activedescendant')
    assert.ok(id)
    assert.equal(id, await active.getAttribute('id'))
    assert.equal(
      await box.getAttribute('aria-controls'),
      await compose.getByRole('grid').getAttribute('id'),
    )
  }
  await selected(input, '自定义压缩')
  await input.press('Enter')
  await button(page, '移除命令 自定义压缩').click()
  assert.equal(await input.getAttribute('aria-activedescendant'), null)
  await input.fill('@src')
  await button(page, '进入目录 src').waitFor()
  await selected(input, 'src')
  await input.press('Escape')
  await button(page, '添加引用、命令或技能').click()
  const search = page.getByRole('textbox', { name: '筛选候选项' })
  await search.fill('压缩')
  await selected(search, '压缩')
  await search.press('ArrowDown')
  await selected(search, '自定义压缩')
  assert.equal(await input.getAttribute('aria-activedescendant'), null)
  await search.fill('零个候选')
  assert.equal(await search.getAttribute('aria-activedescendant'), null)
  assert.equal(await active.count(), 0)
})
