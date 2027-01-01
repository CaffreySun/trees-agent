import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { projectPath } from '../../src/server/projects.ts'
import { bench, button, click, projectBadge, shot } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

test('拒绝信任不添加，确认一次即可读写和执行命令，切换不重复授权', async (t) => {
  let selected: string | undefined
  const { home, server, window } = await bench(
    t,
    (_, i) =>
      i
        ? frames('已检查写入')
        : frames('', [{ name: 'bash', args: { command: 'printf example > example.txt' } }]),
    {
      projectAccess: 'write',
      chooseDirectory: async () => selected,
    },
  )
  const page = await window()
  await click(page, '添加项目')
  const input = page.getByLabel('项目目录')
  await input.fill('~/暂存的内容')
  await click(page, '选择文件夹')
  await button(page, '选择文件夹').waitFor()
  assert.equal(await input.inputValue(), '~/暂存的内容')
  selected = join(home, '本机项目')
  mkdirSync(selected)
  const root = realpathSync(selected)
  await click(page, '选择文件夹')
  await page.getByRole('dialog').getByText(realpathSync(selected), { exact: true }).waitFor()
  assert.equal((await server.desktop()).spaces.length, 1)
  await page.getByRole('heading', { name: '是否信任此项目？' }).waitFor()
  await click(page, '不信任')
  assert.equal((await server.desktop()).spaces.length, 1)
  assert.ok(!(await server.desktop()).recent.includes(root))
  await click(page, '添加项目')
  await click(page, '选择文件夹')
  await click(page, '信任并打开')
  await page.locator('.project.here').filter({ hasText: '本机项目' }).waitFor()
  const added = (await server.desktop()).spaces.find((s) => s.root === root)
  assert.equal(added?.readOnly, false)
  assert.equal(added?.allowShell, true)
  await projectBadge(page, '本机项目').filter({ hasText: '已信任' }).waitFor()
  await click(page, '添加项目')
  await click(page, '选择文件夹')
  await click(page, '切换到项目')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal((await server.desktop()).spaces.length, 2)
  assert.equal((await server.desktop()).spaces.find((s) => s.root === root)?.grant, added?.grant)
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('在临时项目里写入样例文件')
  await click(page, '发送消息')
  await page.getByText('已检查写入', { exact: true }).waitFor()
  assert.equal(readFileSync(join(root, 'example.txt'), 'utf8'), 'example')
  assert.equal(await button(page, '检查待确认命令').count(), 0)
  await shot(page, 'trusted-composer')
})
test('已信任项目从选择器、手输和最近列表均直接进入，移除记录后再次核对', async (t) => {
  let folder = ''
  const { home, window, server } = await bench(t, undefined, {
    projectAccess: 'read',
    chooseDirectory: async () => folder,
  })
  folder = join(home, '本机项目')
  mkdirSync(folder)
  const page = await window()
  const picker = () => click(page, '选择文件夹')
  await click(page, '添加项目')
  await picker()
  await click(page, '信任并打开')
  const close = async () => {
    await projectBadge(page, '本机项目').click()
    await click(page, '关闭项目')
    await click(page, '确认关闭项目')
    await projectBadge(page, '本机项目').waitFor({ state: 'hidden' })
    await click(page, '添加项目')
  }
  for (const source of ['picker', 'path', 'recent']) {
    await close()
    if (source === 'picker') await picker()
    else if (source === 'recent') await click(page, '重新打开 本机项目')
    else {
      await page.getByLabel('项目目录').fill(folder)
      await click(page, '核对目录')
    }
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await projectBadge(page, '本机项目').filter({ hasText: '已信任' }).waitFor()
    assert.equal(
      (await server.desktop()).spaces.find((s) => s.root === realpathSync(folder))?.access,
      'trusted',
    )
  }
  await close()
  await click(page, '移除最近记录 本机项目')
  await button(page, '重新打开 本机项目').waitFor({ state: 'hidden' })
  await picker()
  await click(page, '不信任')
  assert.equal((await server.desktop()).spaces.length, 1)
})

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
  await page
    .getByRole('dialog', { name: '项目设置', exact: true })
    .getByText('blue/app', { exact: true })
    .waitFor()
  await click(page, '允许写入')
  await click(page, '确认允许写入')
  await page.locator('dialog[open]').first().waitFor({ state: 'detached' })
  await page.getByRole('status').filter({ hasText: 'blue/app 已允许项目写入' }).waitFor()
  await click(page, '项目设置 blue/app')
  await button(page, '改为只读').waitFor()
  await page.keyboard.press('Escape')
  const { spaces } = await server.desktop()
  const access = (label: string) => {
    const root = realpathSync(join(home, label, 'app'))
    return spaces.find((x) => x.root === root)?.access
  }
  assert.equal(access('red'), 'read')
  assert.equal(access('blue'), 'write')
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
  await page.locator('.project.here').filter({ hasText: '第二个项目' }).waitFor()
  await shot(page, 'projects')
  await projectBadge(page, '第二个项目').click()
  await click(page, '允许写入')
  await page.getByRole('dialog').last().getByText(realpathSync(second), { exact: true }).waitFor()
  const first = (await server.desktop()).spaces.find((s) => s.id !== other.id)
  assert.ok(first)
  assert.equal(await server.activate(first.id), 'busy')
  await click(page, '确认允许写入')
  await projectBadge(page, '第二个项目').filter({ hasText: '可写' }).waitFor()
  await click(page, '原来的对话')
  assert.equal(await input.inputValue(), '只在第一个项目的草稿')
  await click(page, '项目只读')
  await page.getByText(/终端已锁定/).waitFor()
  assert.equal(await button(page, '允许写入').count(), 0)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await click(page, '第二个项目')
  await projectBadge(page, '第二个项目').click()
  await click(page, '关闭项目')
  await click(page, '确认关闭项目')
  await button(page, '第二个项目').waitFor({ state: 'hidden' })
  await click(page, '添加项目')
  await click(page, '重新打开 第二个项目')
  await click(page, '信任并打开')
  await page.locator('.project.here').filter({ hasText: '第二个项目' }).waitFor()
  await projectBadge(page, '第二个项目').filter({ hasText: '已信任' }).waitFor()
  assert.equal((await server.desktop()).spaces.find((x) => x.id === other.id)?.readOnly, false)
})
test('最后一个项目关闭后可从最近项目重开，也可核对实际路径添加，窄屏不横向滚动', async (t) => {
  const { home, window } = await bench(t, undefined, { projectAccess: 'read' })
  const other = join(home, '另一个项目')
  mkdirSync(other)
  const page = await window(360)
  await page.getByRole('textbox', { name: '消息', exact: true }).waitFor()
  await click(page, '切换导航')
  await projectBadge(page, 'Atlas Web').click()
  await click(page, '关闭项目')
  await click(page, '确认关闭项目')
  await click(page, '收起导航')
  await button(page, '重新打开 Atlas Web').waitFor()
  await button(page, '切换导航').waitFor()
  assert.equal(await page.getByRole('heading', { name: '打开一个项目' }).count(), 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot(page, 'recent-mobile')
  await click(page, '切换导航')
  await button(page, '收起导航').waitFor()
  await page.keyboard.press('Escape')
  await button(page, '收起导航').waitFor({ state: 'hidden' })
  await click(page, '重新打开 Atlas Web')
  await click(page, '信任并打开')
  await page.getByRole('textbox', { name: '消息', exact: true }).waitFor()
  await click(page, '切换导航')
  await projectBadge(page, 'Atlas Web').filter({ hasText: '已信任' }).waitFor()
  await click(page, '添加项目')
  await page.getByLabel('项目目录').fill(other)
  await click(page, '核对目录')
  await page.getByText(realpathSync(other), { exact: true }).waitFor()
  await shot(page, 'confirm-mobile')
  await click(page, '信任并打开')
  await page.getByRole('textbox', { name: '消息', exact: true }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await click(page, '切换导航')
  await page.locator('.project.here').filter({ hasText: '另一个项目' }).waitFor()
})
test('首次引导不会在项目全部关闭并清空最近记录后重现', async (t) => {
  const { window, server } = await bench(t, undefined, { projectAccess: 'read', connections: [] })
  const page = await window()
  await projectBadge(page, 'Atlas Web').click()
  await click(page, '关闭项目')
  await click(page, '确认关闭项目')
  await click(page, '移除最近记录 Atlas Web')
  await page.getByText('暂无最近项目').waitFor()
  await button(page, '添加项目').waitFor()
  assert.equal(await page.getByRole('heading', { name: '打开一个项目' }).count(), 0)
  assert.deepEqual((await server.desktop()).recent, [])
  await page.reload()
  await page.getByText('暂无最近项目').waitFor()
  await button(page, '配置模型').waitFor()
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
