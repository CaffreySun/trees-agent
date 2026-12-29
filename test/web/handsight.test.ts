import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { type TestContext, test } from 'node:test'
import type { Page } from 'playwright-core'
import { bench, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'
import { dialog, enable, inDialog, install, message, settings } from './plugin-ui.ts'

const source = resolve('examples/plugins/handsight')
// A normal working installation is never a test target. Opt in with an
// explicit, trusted service build. Even then only a temporary database is used.
const entry = process.env.TREES_HANDSIGHT_TEST_ENTRY
const real = { skip: entry ? false : '指定 TREES_HANDSIGHT_TEST_ENTRY 可验证真实 Handsight 服务' }

async function memoryPage(page: Page, project = 'Atlas Web') {
  await page
    .locator('.project')
    .filter({ has: button(page, project) })
    .getByRole('button', { name: '扩展' })
    .click()
  await click(page, '项目记忆 · handsight')
  await page.getByRole('heading', { name: '项目记忆', level: 1 }).waitFor()
}
async function prepare(t: TestContext, page: Page, home: string, path: string) {
  const root = join(home, 'memories')
  const env = ['TREES_HANDSIGHT_HOME', 'TREES_HANDSIGHT_ENTRY'].map(
    (name) => [name, process.env[name]] as const,
  )
  process.env.TREES_HANDSIGHT_HOME = root
  process.env.TREES_HANDSIGHT_ENTRY = path
  t.after(() => {
    for (const [name, value] of env) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  await install(page, source)
  await enable(page)
  await memoryPage(page)
  await button(page, '连接 Handsight').waitFor()
  assert.equal(existsSync(root), false)
  return () =>
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((p) => p.endsWith('hindsight.lock'))
      .map((p) => {
        const { pid } = JSON.parse(readFileSync(join(root, p), 'utf8'))
        return pid as number
      })
      .sort()
}
async function connect(page: Page, accept = true) {
  await click(page, '连接 Handsight')
  await dialog(page, 'Handsight 安装目录').waitFor()
  await inDialog(page, '确认')
  await dialog(page, '连接本机 Handsight？').waitFor()
  await inDialog(page, accept ? '确认' : '取消')
  if (accept) await button(page, '断开 Handsight').waitFor()
  else await button(page, '连接 Handsight').waitFor()
}
async function fill(page: Page, name: string, value: string) {
  const prompt = dialog(page, name)
  await prompt.getByRole('textbox').fill(value)
  await prompt.getByRole('button', { name: '确认', exact: true }).click()
}
async function add(page: Page, text: string) {
  await click(page, '新增记忆')
  await inDialog(page, '决策')
  await fill(page, '收藏为决策', text)
  await page.getByText('已核对 #1 · 决策\n' + text, { exact: true }).waitFor()
  await page.locator('.plugin-list li').filter({ hasText: text }).waitFor()
}
test('Handsight 在用户确认前不加载服务代码，路径无效或取消时不创建数据', async (t) => {
  const { home, window, provider } = await bench(t, undefined, { projectAccess: 'trusted' })
  const page = await window()
  const file = join(home, 'local.mjs')
  const marker = join(home, 'started')
  writeFileSync(
    file,
    `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'started')`,
  )
  await prepare(t, page, home, file)
  await click(page, '连接 Handsight')
  await fill(page, 'Handsight 安装目录', join(home, 'missing'))
  await page.getByText(/找不到服务入口/).waitFor()
  await connect(page, false)
  await page.getByText(/连接前不会启动服务/).waitFor()
  assert.equal(existsSync(marker), false)
  assert.equal(existsSync(join(home, 'memories')), false)
  assert.deepEqual(provider.packets, [])
})

test('Handsight 只收藏选区，工具仅检索匹配项，命令插入保留草稿和附件', real, async (t) => {
  const { home, window, app, provider } = await bench(
    t,
    (packet, index) => {
      if (index === 0) return frames('只选 **中间的记录**，尾部不要。')
      if (index === 1) {
        const tools = packet.tools?.filter((t) => t.function.name.startsWith('plugin_')) ?? []
        assert.equal(tools.length, 1)
        const name = tools[0].function.name
        assert.match(name, /_recall$/)
        return frames('', [{ name, args: { query: '冬青' } }])
      }
      return frames('核对完成')
    },
    { projectAccess: 'trusted' },
  )
  const page = await window()
  const active = await prepare(t, page, home, entry ?? '')
  await connect(page)
  await add(page, '隔离标记 709')
  const session = await app.sessions.create({ name: '资料' })
  await click(page, '返回')
  await click(page, '资料')
  const draft = message(page)
  await draft.fill('查看文档')
  await click(page, '发送消息')
  const selected = page.getByText('中间的记录', { exact: true }).first()
  await selected.waitFor()
  await session.idle()
  await selected.selectText()
  await click(page, '选区存入记忆 · handsight')
  await dialog(page, '记忆类型').getByRole('button', { name: '背景' }).click()
  assert.equal(await dialog(page, '收藏为背景').getByRole('textbox').inputValue(), '中间的记录')
  await fill(page, '收藏为背景', '冬青的记忆')
  await page
    .getByText(/已核对 #2/)
    .first()
    .waitFor()
  await click(page, '关闭预览')
  await draft.fill('找回项目决策')
  await click(page, '发送消息')
  await page.getByText('核对完成', { exact: true }).waitFor()
  await session.idle()
  assert.equal(provider.packets.length, 3)
  assert.doesNotMatch(JSON.stringify(provider.packets), /隔离标记 709/)
  assert.doesNotMatch(JSON.stringify(provider.packets.slice(0, 2)), /冬青的记忆/)
  assert.match(JSON.stringify(provider.packets[2].messages), /冬青的记忆/)
  await draft.fill('前后')
  await draft.evaluate((el) => {
    const data = new DataTransfer()
    data.items.add(new File(['draft'], '附件.txt', { type: 'text/plain' }))
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    )
  })
  const attached = page
    .locator('.compose .attachment-item:not([data-status])')
    .filter({ hasText: '附件.txt' })
  await attached.waitFor()
  await draft.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 1))
  await click(page, '记忆 · handsight')
  await page.getByLabel('关键词（留空查看最近记录）').fill('冬青')
  await click(page, '执行命令')
  await inDialog(page, '#2 · 背景 · 冬青的记忆')
  await inDialog(page, '插入当前草稿')
  await page.getByText('已插入草稿，尚未发送。', { exact: true }).waitFor()
  assert.equal(await draft.inputValue(), '前冬青的记忆后')
  assert.equal(await attached.count(), 1)
  assert.equal(provider.packets.length, 3)
  await settings(page)
  await click(page, '停用')
  await button(page, '启用').waitFor()
  assert.deepEqual(active(), [])
})

test('Handsight 项目独立，同一项目多窗口共用服务，旧编辑不覆盖新记录', real, async (t) => {
  const { home, window, app, provider } = await bench(t, undefined, { projectAccess: 'trusted' })
  await app.sessions.create({ name: '复核' })
  const page = await window()
  const active = await prepare(t, page, home, entry ?? '')
  await connect(page)
  const first = active()
  assert.equal(first.length, 1)
  await add(page, '芦苇项目的记忆')
  await add(page, '芦苇项目的记忆')
  assert.equal(await page.locator('.plugin-list li').count(), 1)
  await click(page, '断开 Handsight')
  await page.getByText(/服务已断开/).waitFor()
  assert.deepEqual(active(), [])
  assert.throws(() => process.kill(first[0], 0), { code: 'ESRCH' })
  await connect(page)
  await page.locator('.plugin-list li').filter({ hasText: '芦苇项目的记忆' }).waitFor()
  const stock = join(home, 'Stock')
  mkdirSync(stock)
  await click(page, '添加项目')
  await page.getByLabel('项目目录').fill(stock)
  await click(page, '核对目录')
  await click(page, '信任并打开')
  await enable(page, 'Stock')
  await memoryPage(page, 'Stock')
  await connect(page)
  await page.getByText(/没有找到记忆/).waitFor()
  const pair = active()
  assert.equal(new Set(pair).size, 2)
  await add(page, '荷叶项目的记忆')
  await memoryPage(page)
  await page.locator('.plugin-list li').filter({ hasText: '芦苇项目的记忆' }).waitFor()
  assert.equal(await page.locator('.plugin-list li').count(), 1)
  const other = await window()
  await memoryPage(other)
  await other.locator('.plugin-list li').filter({ hasText: '芦苇项目的记忆' }).waitFor()
  assert.deepEqual(active(), pair)
  await click(page, '编辑')
  await dialog(page, '编辑 #1 · 决策').waitFor()
  await click(other, '编辑')
  await fill(other, '编辑 #1 · 决策', '芦苇新版')
  await other.locator('.plugin-list li').filter({ hasText: '芦苇新版' }).waitFor()
  const taskData = async () => {
    const card = (await app.plugins.views({})).plugins[0].views.find((v) => v.id === 'library')?.card
    return card?.items?.[0].actions?.find((a) => a.id === 'task')?.data
  }
  const current = await taskData()
  assert.ok(current)
  await fill(page, '编辑 #1 · 决策', '芦苇旧版')
  await page.getByText('记忆已变化，请刷新后核对。').waitFor()
  await page.locator('.plugin-list li').filter({ hasText: '芦苇新版' }).waitFor()
  assert.deepEqual(await taskData(), current)
  await click(page, '准备任务')
  const task = dialog(page, '准备任务')
  assert.equal(await task.getByRole('textbox', { name: '任务正文' }).inputValue(), '芦苇新版')
  await inDialog(page, '取消')
  await page.getByText('已取消。', { exact: true }).waitFor()
  await click(page, '删除')
  await inDialog(page, '取消')
  await page.locator('.plugin-list li').filter({ hasText: '芦苇新版' }).waitFor()
  await click(page, '删除')
  await inDialog(page, '确认')
  await page.getByText('已删除 #1 · 决策', { exact: true }).waitFor()
  await page.locator('.plugin-list li').waitFor({ state: 'detached' })
  await settings(page)
  await click(page, '停用')
  await button(page, '启用').waitFor()
  await inDialog(page, '关闭')
  assert.equal(active().length, 1)
  await memoryPage(page, 'Stock')
  await page.locator('.plugin-list li').filter({ hasText: '荷叶项目的记忆' }).waitFor()
  await click(page, '断开 Handsight')
  await page.getByText(/服务已断开/).waitFor()
  assert.deepEqual(active(), [])
  assert.deepEqual(provider.packets, [])
})
