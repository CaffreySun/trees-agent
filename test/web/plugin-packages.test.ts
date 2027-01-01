import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Page, Request } from 'playwright-core'
import { bench, branchHeading, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'
import { dialog, enable, inDialog, install, message, settings, todo } from './plugin-ui.ts'

const single = join(todo, 'index.mjs')
const operation = (page: Page) => page.getByLabel('操作（留空查看）')
const location = (r: Request) => new URL(r.url()).pathname

test('无项目时管理共享副本，发现项目插件不自动导入、启用或加入共享库', async (t) => {
  const { window, workspace, app, server } = await bench(t, undefined, { projectAccess: 'trusted' })
  const directory = join(workspace, '.trees', 'plugins')
  mkdirSync(directory, { recursive: true })
  const local = join(directory, 'private.mjs')
  copyFileSync(single, local)
  const page = await window()
  const posts: Request[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && ['/v1/global/plugins', '/v1/plugins'].includes(location(r)))
      posts.push(r)
  })
  await settings(page)
  await dialog(page, '项目设置').getByText(local, { exact: true }).waitFor()
  assert.equal(await button(page, '启用').count(), 0)
  await button(page, '导入为项目私有').last().click()
  assert.equal(
    await dialog(page, '导入为项目私有').getByLabel('单文件、目录或 npm 包').inputValue(),
    local,
  )
  await inDialog(page, '导入')
  await button(page, '启用').waitFor()
  await inDialog(page, '关闭')
  assert.equal(posts.length, 1)
  const [priv] = posts
  assert.equal(location(priv), '/v1/plugins')
  assert.equal(priv.headers()['x-trees-workspace'], (await app.workspace()).id)
  assert.ok(priv.headers()['x-trees-grant'])
  assert.equal(priv.postDataJSON().scope, 'project')
  await click(page, '项目设置 Atlas Web')
  await click(page, '关闭项目')
  await click(page, '确认关闭项目')
  await button(page, '重新打开 Atlas Web').waitFor()
  await install(page, single)
  await click(page, '设置')
  await click(page, '插件')
  await button(page, '移除版本').click()
  await dialog(page, '移除 index.mjs 的这个版本').getByText('有 0 个项目使用此版本').waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes('private.mjs'))
  await inDialog(page, '移除版本')
  await page.getByText('还没有导入插件。').waitFor()
  assert.deepEqual(
    posts.slice(1).map((r) => r.postDataJSON().kind),
    ['import', 'remove'],
  )
  const grant = (await server.desktop()).global?.grant
  assert.ok(grant)
  assert.notEqual(grant, priv.headers()['x-trees-grant'])
  for (const p of posts.slice(1)) {
    assert.equal(location(p), '/v1/global/plugins')
    assert.equal(p.headers()['x-trees-workspace'], undefined)
    assert.equal(p.headers()['x-trees-grant'], grant)
    assert.equal(p.postDataJSON().scope, 'global')
  }
})

async function add(page: Page, label: string, index: number) {
  await operation(page).fill('add ' + label)
  await click(page, '执行命令')
  await page.getByText('已新增第 ' + index + ' 项。', { exact: true }).waitFor()
}
async function board(page: Page) {
  await click(page, '选择面板')
  await click(page, '当前清单 · todo')
  const board = page.locator('.plugin-panel .todo-columns')
  await board.waitFor()
  return board
}
async function fork(page: Page, name: string, index: number) {
  await click(page, '版本记录')
  const list = dialog(page, '版本记录')
  await list.getByRole('radio').nth(index).check()
  await list.getByRole('textbox', { name: '新分支名称（可选）' }).fill(name)
  await inDialog(page, '从此版本分叉')
  await branchHeading(page, name).waitFor()
}

test('Todo 旧窗口的编辑不能覆盖新值，换版继承清单，拖动、点击与分叉各作用于指定分支', async (t) => {
  const { app, window, provider } = await bench(t, undefined, { projectAccess: 'trusted' })
  await app.sessions.create({ name: '发布' })
  const page = await window()
  await install(page, single)
  await enable(page)
  await click(page, '发布')
  const other = await window()
  await click(other, '发布')
  await click(other, '待办 · index.mjs')
  await operation(other).fill('add 迟到')
  await button(page, '待办 · index.mjs').waitFor()
  await message(page).fill('前文 /todo')
  await page.getByRole('button', { name: /todo · 当前清单/ }).waitFor()
  await page.keyboard.press('Enter')
  await add(page, '核对需求', 1)
  await add(page, '窗口隔离', 2)
  assert.equal((await message(page).inputValue()).trim(), '前文')
  await click(other, '执行命令')
  await other.getByRole('alert').filter({ hasText: '编辑期间数据已变化' }).waitFor()
  assert.equal(await operation(other).inputValue(), 'add 迟到')
  await install(page, todo, true)
  await button(other, '待办 · index.mjs').waitFor()
  await settings(page)
  const versions = page.getByRole('combobox', { name: '版本' })
  const update = versions.locator('option').filter({ hasText: /^todo ·/ })
  await versions.selectOption({ value: await update.evaluate((o: HTMLOptionElement) => o.value) })
  await click(page, '换版')
  const trust = dialog(page, '更换 todo 的版本')
  await trust.getByText(single, { exact: true }).waitFor()
  await trust.getByText(todo, { exact: true }).waitFor()
  await inDialog(page, '信任并换版')
  await button(page, '重载').waitFor()
  await inDialog(page, '关闭')
  await button(other, '待办 · todo').waitFor()
  assert.equal(await operation(other).count(), 0)
  const shared = await board(other)
  const custom = await board(page)
  assert.equal(await custom.locator('[draggable]').count(), 2)
  await custom.locator('[draggable]').first().dragTo(custom.locator('section:last-child'))
  for (const b of [custom, shared]) {
    await b.locator('section:last-child').getByText('1 · 核对需求', { exact: true }).waitFor()
    assert.equal(await b.count(), 1)
    assert.equal(await b.locator('[draggable]').count(), 1)
    assert.match(await b.locator('[draggable]').innerText(), /2 · 窗口隔离/)
  }
  await fork(page, '只要第一项', 2)
  await board(page)
  await custom.getByText('1 · 核对需求').waitFor()
  assert.equal(await custom.locator('[draggable]').count(), 1)
  await custom.getByRole('button', { name: '完成' }).click()
  await custom.locator('section:last-child').getByText('1 · 核对需求', { exact: true }).waitFor()
  assert.equal(await custom.count(), 1)
  await click(page, '版本记录')
  const list = dialog(page, '版本记录')
  await list.getByRole('radio').nth(1).waitFor()
  assert.equal(await list.getByRole('radio').count(), 2)
  await inDialog(page, '取消')
  assert.equal(await shared.locator('section:first-child div').count(), 1)
  await page.setViewportSize({ width: 390, height: 780 })
  await page.locator('.plugin-panel').getByRole('button', { name: '分支关系' }).click()
  await custom.waitFor({ state: 'hidden' })
  await page.locator('.relations').waitFor()
  assert.deepEqual(provider.packets, [])
})

test('Todo 命令结果可继续操作，关闭工具与关闭命令分别生效，资源失败保留可读清单', async (t) => {
  const { app, window, provider } = await bench(t, undefined, { projectAccess: 'trusted' })
  await app.sessions.create({ name: '独立开关' })
  const page = await window()
  await install(page, todo)
  await enable(page)
  await click(page, '独立开关')
  async function disable(name: string) {
    await settings(page)
    // These controlled switches reflect only the accepted project binding.
    const saved = page.waitForResponse(
      (r) => r.url().endsWith('/v1/plugins') && r.request().method() === 'POST',
    )
    await page.getByRole('checkbox', { name, checked: true }).click()
    assert.equal((await saved).status(), 200)
    await page.getByRole('checkbox', { name, checked: false }).waitFor()
    await inDialog(page, '关闭')
  }
  await disable('模型工具')
  await click(page, '待办 · todo')
  await add(page, '核对需求', 1)
  const result = page.locator('.plugin-command .todo-columns')
  await result.getByRole('button', { name: '完成' }).click()
  await page.getByText('已完成第 1 项。', { exact: true }).waitFor()
  await add(page, '本地标记', 2)
  await result.getByText(/2 · 本地标记/).waitFor()
  assert.equal(await result.count(), 1)
  await click(page, '关闭')
  await message(page).fill('请确认')
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.doesNotMatch(JSON.stringify(provider.packets), /本地标记|plugin_[a-f0-9]+_add/)
  const custom = await board(page)
  await disable('用户命令')
  await page.getByText('此命令已关闭。', { exact: true }).waitFor()
  assert.equal(await custom.getByRole('button').count(), 0)
  assert.equal(await button(page, '待办 · todo').count(), 0)
  await click(page, '关闭面板')
  await page.route('**/v1/plugins/asset', (r) => r.abort())
  await click(page, '选择面板')
  await click(page, '当前清单 · todo')
  await page.getByRole('alert').filter({ hasText: '插件界面加载失败' }).waitFor()
  await page.getByRole('listitem').filter({ hasText: '2 · 本地标记' }).waitFor()
  assert.equal(provider.packets.length, 1)
})

test('同一响应两次调用 Todo 保留两份只读详情和一份汇总，重开不再运行', async (t) => {
  const { window, app, provider } = await bench(
    t,
    (packet, index) => {
      const tool = packet.tools?.find((t) => t.function.description.includes('Add a task'))?.function
        .name
      assert.ok(tool)
      return index
        ? frames('已完成两项')
        : frames(
            '',
            ['甲', '乙'].map((text) => ({ name: tool, args: { text } })),
          )
    },
    { projectAccess: 'trusted' },
  )
  await app.sessions.create({ name: '双调用' })
  const page = await window()
  await install(page, single)
  await enable(page)
  await click(page, '双调用')
  await button(page, '待办 · index.mjs').waitFor()
  await message(page).fill('添加两项')
  await click(page, '发送消息')
  for (const view of [page, await window()]) {
    if (view !== page) await click(view, '双调用')
    await view.getByText('已完成两项', { exact: true }).waitFor()
    const snapshots = view.getByRole('region', { name: 'index.mjs', exact: true })
    assert.equal(await snapshots.count(), 1)
    assert.match(await snapshots.innerText(), /待办 · 0 \/ 2/)
    for (const detail of await view.locator('article details').all()) {
      await detail.locator('summary').click()
      await detail.getByRole('region', { name: 'index.mjs' }).waitFor()
    }
    assert.equal(await snapshots.count(), 3)
    assert.match(await snapshots.first().innerText(), /1 · 甲/)
    assert.doesNotMatch(await snapshots.first().innerText(), /2 · 乙/)
    assert.match(await snapshots.nth(1).innerText(), /2 · 乙/)
    assert.equal(await snapshots.getByRole('button').count(), 0)
  }
  assert.equal(provider.packets.length, 2)
})

test('同名插件中只有一份失效，提醒指明对应插件的短编号', async (t) => {
  const { window, home, app } = await bench(t, undefined, { projectAccess: 'trusted' })
  const ids: string[] = []
  for (const part of ['ready', 'error']) {
    const dir = join(home, part)
    mkdirSync(dir)
    const source = join(dir, 'same.mjs')
    const render = part === 'ready' ? "return {text:'works'}" : "throw Error('unavailable')"
    writeFileSync(
      source,
      `export default api => {api.registerView({
      id:'screen',title:'入口',slot:'project',render(){${render}}
    })}`,
    )
    const result = await app.plugins.change({
      scope: 'project',
      kind: 'import',
      source,
      revision: app.plugins.view().revision,
      confirmed: true,
    })
    const pkg = result.packages.find((p) => !ids.includes(p.id))
    assert.ok(pkg)
    await app.plugins.change({
      scope: 'project',
      kind: 'enable',
      id: pkg.id,
      version: pkg.versions[0].version,
      revision: result.revision,
      confirmed: true,
    })
    ids.push(pkg.id)
  }
  const page = await window()
  const warning = page.getByText(/请核对插件状态。same\.mjs/).first()
  assert.equal(await warning.innerText(), '请核对插件状态。same.mjs · ' + ids[1].slice(0, 8))
  await click(page, '扩展')
  await button(page, '入口 · same.mjs · ' + ids[0].slice(0, 8)).waitFor()
})
