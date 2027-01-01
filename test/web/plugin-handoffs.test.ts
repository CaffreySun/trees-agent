import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Page } from 'playwright-core'
import { bench, branchHeading, button, click, createSession } from '../support/browser.ts'
import { dialog, enable, inDialog, message, openOverview, settings, usePlugin } from './plugin-ui.ts'

async function draft(page: Page, text: string) {
  await message(page).fill(text)
  await message(page).evaluate((el, name) => {
    const data = new DataTransfer()
    data.items.add(new File(['private attachment'], name, { type: 'text/plain' }))
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    )
  }, text + '.txt')
  await retained(page, text)
}
async function retained(page: Page, text: string) {
  await page
    .locator('.compose .attachment-item:not([data-status])')
    .filter({ hasText: text + '.txt' })
    .waitFor()
  assert.equal(await message(page).inputValue(), text)
}

test('刷新等待输入的窗口只取消自己的交互，另一分支能继续，随后可以重载插件', async (t) => {
  const { window, home, app } = await bench(t, undefined, { projectAccess: 'trusted' })
  const session = await app.sessions.create({ name: '排程' })
  const first = session.initialBranchId
  const { branchId } = await session.fork({ from: { start: first }, name: '复核' })
  const page = await window()
  await usePlugin(
    page,
    home,
    `
  api.registerCommand({name:'pause',title:'排程',run:async(_,ctx)=>{
    const title=await ctx.input('等待确认','初稿')
    return title?'已采用 '+title:'已取消'
  }})
  api.registerView({id:'pause',slot:'toolbar',title:'准备',command:'pause'})
  `,
  )
  const other = await window()
  await click(page, '排程')
  await click(other, '排程')
  await click(other, '复核')
  await branchHeading(other, '复核').waitFor()
  // Edge can omit a keepalive request from the old document's network events.
  // Observe the real SDK calls at the server, without replacing their behavior.
  const observed = t.mock.method(app.plugins, 'action')
  for (const current of [page, other]) {
    await click(current, '准备 · review.mjs')
    await click(current, '执行命令')
    await dialog(current, '等待确认').waitFor()
  }
  assert.ok(await app.busy())
  await page.reload()
  await button(page, '准备 · review.mjs').waitFor()
  assert.equal(await dialog(page, '等待确认').count(), 0)
  assert.ok(await app.busy())
  await dialog(other, '等待确认').getByRole('textbox').fill('保留')
  await inDialog(other, '确认')
  await other.getByText('已采用 保留', { exact: true }).waitFor()
  assert.equal(await app.busy(), false)
  const calls = observed.mock.calls.map((call) => call.arguments[0])
  assert.deepEqual(
    calls.map((c) => [c.kind, c.branch]),
    [
      ['command', first],
      ['command', branchId],
      ['cancel', first],
      ['reply', branchId],
    ],
  )
  assert.equal(calls[2].requestId, calls[0].requestId)
  assert.equal(calls[3].requestId, calls[1].requestId)
  await settings(page)
  await click(page, '重载')
  const reload = page.waitForResponse(
    (r) => r.url().endsWith('/v1/plugins') && r.request().method() === 'POST',
  )
  await inDialog(page, '重载')
  assert.equal((await reload).status(), 200)
})

test('独立任务保留分支与另一窗口的草稿和附件，换模型须二次确认，回执不含修改后的内容', async (t) => {
  const { window, home, app, provider } = await bench(t, undefined, { projectAccess: 'trusted' })
  const session = await app.sessions.create({ name: '发布' })
  const first = session.initialBranchId
  const fork = async () => (await session.fork({ from: { start: first }, name: '复核' })).branchId
  const b = await fork(),
    c = await fork()
  const label = (id: string) => '复核 · ' + id.slice(0, 6)
  const page = await window()
  await usePlugin(
    page,
    home,
    `
 const target=api.sessions()[0].id
 api.registerView({
   id:'overview',slot:'project',title:'总览',
   render:()=>({items:api.branches(target).map(b=>({
    text:b.name,actions:[{id:'prepare',label:'准备 '+b.id.slice(0,6),data:b.id}]
   }))}),
   actions:{prepare:async (branch,ctx)=>JSON.stringify(await ctx.task('处理条目 '+branch.slice(0,6),{session:target,branch}))}
 })
 `,
  )
  const replies: unknown[] = []
  page.on('request', (r) => {
    if (!r.url().endsWith('/plugins/action')) return
    const body = r.postDataJSON()
    if (body.kind === 'reply') replies.push(body.value)
  })
  await click(page, '发布')
  await draft(page, '起始草稿')
  await click(page, label(b))
  await draft(page, '一号草稿')
  await click(page, label(c))
  await draft(page, '二号草稿')
  const other = await window()
  await click(other, '发布')
  await draft(other, '另一窗口')
  await openOverview(page)
  const task = dialog(page, '准备任务')
  const field = task.getByRole('textbox', { name: '任务正文' })
  async function prepare(branch: string) {
    await click(page, '准备 ' + branch.slice(0, 6))
    await task.getByText(/目标模型/).waitFor()
    assert.equal(await task.getByRole('combobox', { name: '分支' }).inputValue(), branch)
    assert.equal(await field.inputValue(), '处理条目 ' + branch.slice(0, 6))
  }
  await prepare(b)
  await field.fill('人工改写')
  await task
    .locator('input[type=file]')
    .setInputFiles({ name: '任务.txt', mimeType: 'text/plain', buffer: Buffer.from('请核对') })
  await task.locator('.attachment-item:not([data-status])').waitFor()
  await session.control({ kind: 'model', model: 'B', branch: b, guard: await session.guard(b, 'model') })
  await inDialog(page, '发送')
  await task.getByText(/small/).waitFor()
  assert.ok(await button(page, '发送').isDisabled())
  assert.equal(provider.packets.length, 0)
  await inDialog(page, '确认使用此模型')
  await inDialog(page, '发送')
  await page.getByText(/"status":"written"/).waitFor()
  await session.idle()
  await prepare(c)
  await inDialog(page, '取消')
  await page.getByText(/"status":"cancelled"/).waitFor()
  assert.deepEqual(replies, [
    { session: session.id, branch: b, status: 'written' },
    { session: session.id, branch: c, status: 'cancelled' },
  ])
  assert.equal(provider.packets.length, 1)
  assert.equal(provider.packets[0].model, 'small')
  assert.doesNotMatch(JSON.stringify(provider.packets), /草稿|private attachment|处理条目/)
  assert.deepEqual(await session.history({ current: c }), [])
  const [sent] = await session.history({ current: b })
  assert.equal(sent.text, '人工改写')
  assert.deepEqual(
    sent.attachments?.map((a) => a.name),
    ['任务.txt'],
  )
  await click(page, '返回')
  await retained(page, '二号草稿')
  await click(page, label(b))
  await retained(page, '一号草稿')
  await click(page, '起始分支')
  await retained(page, '起始草稿')
  await retained(other, '另一窗口')
})

test('生成建议只送出核对过的材料，取消及重开页面不会重发', async (t) => {
  const { window, home, app, provider } = await bench(t, undefined, { projectAccess: 'trusted' })
  const session = await app.sessions.create({ name: '内容' })
  const page = await window()
  await usePlugin(
    page,
    home,
    `
 api.registerView({id:'writing',slot:'project',title:'总览',
 card:{text:'人工修订',actions:[{id:'suggest',label:'拟稿'}]},
 actions:{suggest:async(_,ctx)=>(await ctx.suggest('只翻译 dog')) ?? '未生成'}})
 `,
  )
  await click(page, '内容')
  await draft(page, '保留草稿')
  await openOverview(page)
  await click(page, '拟稿')
  const preview = dialog(page, '生成建议')
  await preview.getByText('local / fixture').waitFor()
  assert.equal(await preview.locator('pre').innerText(), '只翻译 dog')
  await inDialog(page, '取消')
  await page.getByText('未生成', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 0)
  await click(page, '拟稿')
  await inDialog(page, '生成建议')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  await click(page, '返回')
  await retained(page, '保留草稿')
  await openOverview(page)
  await page.getByText('人工修订', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 1)
  const [packet] = provider.packets
  assert.equal(packet.tools, undefined)
  assert.equal(packet.model, 'fixture')
  assert.deepEqual(packet.messages, [{ role: 'user', content: '只翻译 dog' }])
  assert.deepEqual(await session.history({ current: session.initialBranchId }), [])
})

test('从另一项目整页定位改名后的条目，重开时核对项目，返回恢复列表、草稿和附件', async (t) => {
  const { window, home, app, workspace, provider } = await bench(t, undefined, {
    projectAccess: 'trusted',
  })
  const session = await app.sessions.create({ name: '订单' })
  const branch = session.initialBranchId
  const destination = { project: (await app.workspace()).id, session: session.id, branch }
  const page = await window()
  await usePlugin(
    page,
    home,
    `
 api.registerView({id:'overview',slot:'project',title:'总览',
 render:()=>({title:api.name,text:'会话数量 '+api.sessions().length,actions:[{id:'order',label:'订单 C7'}]}),
 actions:{order:async(_,ctx)=>JSON.stringify(await ctx.enter(${JSON.stringify(destination)},{item:'C7',directory:${JSON.stringify(workspace)}}))}})
 api.registerView({id:'detail',slot:'panel',title:'明细',card:{text:'请选择条目'},
 locate:item=>item==='C7'?{text:'定位 '+item}:undefined})
 `,
  )
  const stock = join(home, 'Stock')
  mkdirSync(stock)
  await click(page, '添加项目')
  await page.getByLabel('项目目录').fill(stock)
  await click(page, '核对目录')
  await click(page, '信任并打开')
  await enable(page, 'Stock')
  await click(page, '订单')
  await draft(page, '订单草稿')
  await openOverview(page, 'Stock')
  await page.getByText('会话数量 0', { exact: true }).waitFor()
  await click(page, '返回')
  await retained(page, '订单草稿')
  await session.control({
    kind: 'rename',
    branch,
    name: '改名后',
    guard: await session.guard(branch, 'rename'),
  })
  await click(page, 'Stock')
  await page.locator('.project.here strong').filter({ hasText: 'Stock' }).waitFor()
  await createSession(page, '库存', 'Stock')
  const stockRow = page.locator('.nav .session-row').filter({ hasText: '库存' })
  await stockRow.waitFor()
  await stockRow.click()
  await page.locator('.top').getByText('库存', { exact: true }).waitFor()
  await draft(page, '库存草稿')
  async function enterOrder() {
    const response = page.waitForResponse(
      (r) =>
        r.url().endsWith('/v1/plugins/action') &&
        r.request().postDataJSON().kind === 'reply' &&
        r.request().postDataJSON().value?.opened === true,
    )
    await click(page, '订单 C7')
    const receipt = await response
    const expected = { opened: true, ...destination, readOnly: false }
    // Verify both what the workbench sent and what the plugin received.
    assert.deepEqual(receipt.request().postDataJSON().value, expected)
    assert.deepEqual(JSON.parse((await receipt.json()).text), expected)
  }
  async function verify() {
    await page.getByText('定位 C7', { exact: true }).waitFor()
    await branchHeading(page, '改名后').waitFor()
    await retained(page, '订单草稿')
    await click(page, '返回原列表')
    await page.getByText('会话数量 1', { exact: true }).waitFor()
    assert.equal(await page.locator('.project.here strong').innerText(), 'Stock')
    await click(page, '返回')
    await retained(page, '库存草稿')
  }
  await openOverview(page, 'Stock')
  await enterOrder()
  await verify()
  await click(page, 'Atlas Web 项目权限')
  await click(page, '关闭项目')
  await click(page, '确认关闭项目')
  await button(page, '项目设置 Atlas Web').waitFor({ state: 'hidden' })
  await openOverview(page, 'Stock')
  await click(page, '订单 C7')
  assert.equal(await page.getByLabel('项目目录').inputValue(), workspace)
  await click(page, '核对目录')
  await click(page, '信任并打开')
  await page.getByText('定位 C7', { exact: true }).waitFor()
  await click(page, '返回原列表')
  await settings(page)
  await click(page, '停用')
  await button(page, '启用').waitFor()
  await inDialog(page, '关闭')
  await click(page, '订单 C7')
  await page.getByText(/"opened":false/).waitFor()
  await page.getByText('会话数量 1', { exact: true }).waitFor()
  await click(page, '返回')
  await retained(page, '库存草稿')
  assert.equal(provider.packets.length, 0)
})

for (const slot of ['project', 'panel']) {
  const label = slot === 'project' ? '项目整页' : '项目面板'
  test(label + '的输入不因另一窗口创建首个会话而消失', async (t) => {
    const { window, home, provider } = await bench(t, undefined, { projectAccess: 'trusted' })
    const page = await window()
    await usePlugin(
      page,
      home,
      `api.registerView({
      id:'edit',title:'资料库',slot:'${slot}',card:{actions:[{id:'note',label:'新增备注'}]},
      actions:{ async note(_,ctx){return await ctx.input('填写备注')} }
    })`,
    )
    const other = await window()
    await click(page, '扩展')
    await click(page, '资料库 · review.mjs')
    const requests: string[] = []
    page.on('request', (request) => {
      if (request.url().endsWith('/plugins/action')) requests.push(request.postDataJSON().kind)
    })
    await click(page, '新增备注')
    const text = '请保留我的备注'
    const field = dialog(page, '填写备注').getByRole('textbox')
    await field.fill(text)
    await click(other, '新建会话')
    await createSession(other, '资料核对')
    await button(other, '资料核对').waitFor()
    await button(page, '资料核对').waitFor()
    assert.equal(await field.isVisible(), true)
    assert.equal(await field.inputValue(), text)
    await inDialog(page, '确认')
    await page.getByText(text, { exact: true }).waitFor()
    assert.deepEqual(requests, ['action', 'reply'])
    assert.deepEqual(provider.packets, [])
  })
}
