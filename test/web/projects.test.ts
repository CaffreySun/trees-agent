import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { projectPath } from '../../src/server/projects.ts'
import { bench, button, click, shot } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

test('同名项目能辨认，在侧栏管理其他项目不会切换对话或串权限', async (t) => {
  const { home, window, server, app } = await bench(t, undefined, { projectAccess: 'locked' })
  await app.sessions.create({ name: '正在讨论' })
  const page = await window()
  await button(page, '正在讨论').waitFor()
  for (const label of ['red', 'blue']) {
    const root = join(home, label, 'app')
    mkdirSync(root, { recursive: true })
    await server.terminal(projectPath(root))
  }
  await button(page, 'red/app').waitFor()
  await click(page, 'blue/app 项目权限')
  await click(page, '允许写入')
  await click(page, '确认允许写入')
  await button(page, '改为只读').waitFor()
  await page.keyboard.press('Escape')
  assert.equal((await server.desktop()).spaces.find((x) => x.root.endsWith('/red/app'))?.access, 'read')
  assert.equal(
    (await server.desktop()).spaces.find((x) => x.root.endsWith('/blue/app'))?.access,
    'write',
  )
  await page.locator('.top').getByText('正在讨论').waitFor()
  await shot(page, 'same-name')
})
test('同一窗口切换目录保留原草稿，授权不串用，确认时不抢走窗口', async (t) => {
  const { app, home, server, window } = await bench(t, undefined, { projectAccess: 'locked' })
  await app.sessions.create({ name: '原来的对话' })
  const second = join(home, '第二个项目')
  mkdirSync(second)
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('只在第一个项目的草稿')
  const other = await server.terminal(projectPath(second))
  assert.equal(await server.activate(other.id), 'switched')
  await page.locator('.welcome-project').getByText('第二个项目').waitFor()
  await shot(page, 'projects')
  await click(page, '项目只读')
  await click(page, '允许写入')
  await page.getByRole('dialog').last().getByText(realpathSync(second), { exact: true }).waitFor()
  const first = (await server.desktop()).spaces.find((s) => s.id !== other.id)
  assert.ok(first)
  assert.equal(await server.activate(first.id), 'busy')
  await click(page, '确认允许写入')
  await button(page, '项目可读写').waitFor()
  await click(page, '原来的对话')
  assert.equal(await input.inputValue(), '只在第一个项目的草稿')
  await click(page, '项目只读')
  await page.getByText(/终端已锁定/).waitFor()
  assert.equal(await button(page, '允许写入').count(), 0)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await click(page, '第二个项目')
  await click(page, '项目可读写')
  await click(page, '关闭项目')
  await click(page, '确认关闭项目')
  await button(page, '第二个项目').waitFor({ state: 'hidden' })
  await click(page, '打开工作区')
  await click(page, '重新打开 第二个项目')
  await click(page, '信任并只读打开')
  await page.locator('.welcome-project').getByText('第二个项目').waitFor()
  await button(page, '项目只读').waitFor()
  assert.equal((await server.desktop()).spaces.find((x) => x.id === other.id)?.readOnly, true)
})
test('最后一个项目关闭后可从最近项目重开，也可核对实际路径添加，窄屏不横向滚动', async (t) => {
  const { home, window } = await bench(t, undefined, { projectAccess: 'read' })
  const other = join(home, '另一个项目')
  mkdirSync(other)
  const page = await window(360)
  await click(page, '项目只读')
  await click(page, '关闭项目')
  await click(page, '确认关闭项目')
  await page.getByRole('heading', { name: '打开一个项目' }).waitFor()
  await shot(page, 'recent-mobile')
  await click(page, '重新打开 Atlas Web')
  await click(page, '信任并只读打开')
  await button(page, '项目只读').waitFor()
  await click(page, '切换导航')
  await click(page, '打开工作区')
  await page.getByLabel('项目目录').fill(other)
  await click(page, '核对目录')
  await page.getByText(realpathSync(other), { exact: true }).waitFor()
  await shot(page, 'confirm-mobile')
  await click(page, '信任并只读打开')
  await page.locator('.welcome-project').getByText('另一个项目').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})
test('命令逐条确认，拒绝不执行，同一命令再次发起要重新确认', async (t) => {
  const command = 'printf verified > approved.txt'
  const { app, workspace, window } = await bench(
    t,
    (_, i) => (i % 2 === 0 ? frames('', [{ name: 'bash', args: { command } }]) : frames('完成')),
    { projectAccess: 'shell' },
  )
  const s = await app.sessions.create({ name: '命令复核' })
  const file = join(workspace, 'approved.txt')
  const page = await window()
  await button(page, '已启用本机命令').waitFor()
  for (const decision of ['拒绝执行', '仅允许这一次']) {
    await s.send({ to: s.initialBranchId, text: '执行受控示例' })
    await click(page, '检查待确认命令')
    await page.getByRole('dialog').getByText(command, { exact: true }).waitFor()
    await page.getByRole('dialog').getByText(realpathSync(workspace), { exact: true }).waitFor()
    assert.equal(existsSync(file), false)
    await shot(page, 'command-review')
    await click(page, decision)
    await s.idle()
    await button(page, '检查待确认命令').waitFor({ state: 'hidden' })
    if (decision === '拒绝执行') assert.equal(existsSync(file), false)
  }
  assert.equal(readFileSync(file, 'utf8'), 'verified')
})
