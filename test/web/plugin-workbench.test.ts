import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, branchHeading, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'
import { dialog, inDialog, message, settings, usePlugin } from './plugin-ui.ts'

test('第十一条分支也有独立标记和操作，折叠后仍可查找，预览保留原分支与草稿', async (t) => {
  const { app, home, window } = await bench(t, undefined, { projectAccess: 'trusted' })
  const session = await app.sessions.create({ name: '检查' })
  const first = session.initialBranchId
  for (let i = 0; i < 10; i++) await session.fork({ from: { start: first }, name: '候选 ' + i })
  const single = await app.sessions.create({ name: '单分支' })
  const page = await window()
  await usePlugin(
    page,
    home,
    `
 api.registerView({id:'branch',slot:'branchRow',title:'报告',action:'read',
 render:ctx=>({title:ctx.branch.slice(0,6),text:'分支检查结果'}),
 actions:{read:(_,ctx)=>'报告 '+ctx.branch}})
 api.registerView({id:'session',slot:'sessionRow',title:'汇总',
 render:ctx=>api.branches(ctx.session).length>1?{title:api.branches(ctx.session).length+'项',text:'包含隐藏分支'}:undefined})
 `,
  )
  await click(page, '检查')
  await click(page, '候选 9')
  await message(page).fill('不改目标')
  const badge = page.getByRole('button', { name: /汇总 · review.mjs · 11项/ })
  await badge.waitFor()
  await badge.hover()
  await badge.focus()
  assert.equal(await badge.getAttribute('title'), '汇总 · review.mjs · 11项 · 包含隐藏分支')
  assert.equal(await button(page, '起始分支').count(), 0)
  await click(page, '折叠会话「检查」的分支')
  await badge.waitFor()
  await click(page, '检查 的更多操作')
  const details = dialog(page, '检查 的更多操作')
  const report = button(page, '报告 · review.mjs')
  await report.nth(10).waitFor()
  await details.getByRole('searchbox').fill('起始')
  await report.click()
  await details.getByText('报告 ' + first, { exact: true }).waitFor()
  await click(page, '关闭预览')
  await click(page, '单分支 的更多操作')
  await report.click()
  await page.getByText('报告 ' + single.initialBranchId, { exact: true }).waitFor()
  await click(page, '关闭预览')
  await branchHeading(page, '候选 9').waitFor()
  assert.equal(await message(page).inputValue(), '不改目标')
})

test('切换分支按新基准打开会话标签，停用后两个窗口各回最近内置标签', async (t) => {
  const { app, home, window } = await bench(t, undefined, { projectAccess: 'trusted' })
  const session = await app.sessions.create({ name: '对比验证' })
  const first = session.initialBranchId
  const { branchId } = await session.fork({ from: { start: first }, name: '复核' })
  const page = await window()
  await usePlugin(
    page,
    home,
    `
 api.registerView({id:'compare',slot:'session',title:'对比',render:ctx=>({text:ctx.branch})})
 `,
  )
  const other = await window()
  for (const p of [page, other]) await click(p, '对比验证')
  await message(page).fill('请保留')
  await click(page, '对比 · review.mjs')
  await page.getByText(first, { exact: true }).waitFor()
  assert.equal(await message(page).count(), 0)
  await message(other).waitFor()
  await click(other, '上下文')
  await click(other, '对比 · review.mjs')
  await other.getByText(first, { exact: true }).waitFor()
  await click(page, '复核')
  await message(page).waitFor()
  await click(page, '对比 · review.mjs')
  await page.getByText(branchId, { exact: true }).waitFor()
  await settings(page)
  await click(page, '停用')
  await button(page, '启用').waitFor()
  await inDialog(page, '关闭')
  await message(page).waitFor()
  await button(other, '对比 · review.mjs').waitFor({ state: 'hidden' })
  assert.equal(await button(other, '上下文').getAttribute('aria-pressed'), 'true')
  assert.equal(await message(other).count(), 0)
  await click(page, '起始分支')
  await message(page).waitFor()
  assert.equal(await message(page).inputValue(), '请保留')
})

test('宽屏与窄屏共用一个插入操作，取消、等待期间改稿或切分支均不追加', async (t) => {
  const { app, home, window, provider } = await bench(t, undefined, { projectAccess: 'trusted' })
  const session = await app.sessions.create({ name: '编辑' })
  await session.fork({ from: { start: session.initialBranchId }, name: '复核' })
  const page = await window()
  await usePlugin(
    page,
    home,
    `
 api.registerCommand({name:'snippet',title:'插入片段',run:async(_,ctx)=>{
   const choice=await ctx.choose('选择片段',[{id:'a',label:'甲'}])
   return choice?JSON.stringify(await ctx.insert('这里')):'未选择'
 }})
 api.registerView({id:'quick',slot:'toolbar',title:'快捷片段',command:'snippet'})
 api.registerView({id:'status',slot:'status',title:'耗时',card:{text:'用时 2s'}})
 api.registerView({id:'above',slot:'above',title:'进度',card:{text:'正在编译',progress:{value:1,total:2}}})
 `,
  )
  await click(page, '编辑')
  const field = message(page),
    quick = button(page, '快捷片段 · review.mjs')
  await quick.waitFor()
  await page.getByText('用时 2s').waitFor()
  await page.getByRole('progressbar').waitFor()
  await field.fill('头部尾部')
  await field.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(2, 2))
  await quick.click()
  async function insert() {
    await click(page, '执行命令')
    await inDialog(page, '甲')
    await inDialog(page, '插入当前草稿')
    await page.getByText('{"inserted":true}').waitFor()
    await click(page, '关闭')
  }
  await insert()
  assert.equal(await field.inputValue(), '头部这里尾部')
  await page.setViewportSize({ width: 390, height: 780 })
  await field.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(2, 2))
  await click(page, '添加引用、命令或技能')
  await page.getByRole('button', { name: /snippet · 插入片段/ }).click()
  await insert()
  assert.equal(await field.inputValue(), '头部这里这里尾部')
  assert.ok(await button(page, '发送消息').isVisible())
  await page.setViewportSize({ width: 1440, height: 900 })
  await quick.click()
  await click(page, '执行命令')
  await inDialog(page, '关闭')
  await page.getByText('未选择', { exact: true }).waitFor()
  assert.equal(await field.inputValue(), '头部这里这里尾部')
  for (const navigate of [false, true]) {
    const release = Promise.withResolvers<void>()
    await page.route('**/v1/plugins/action', async (route) => {
      if (route.request().postDataJSON().value !== 'a') return route.continue()
      const response = await route.fetch()
      await release.promise
      await route.fulfill({ response })
    })
    await click(page, '执行命令')
    const requested = page.waitForRequest(
      (request) => request.url().endsWith('/plugins/action') && request.postDataJSON().value === 'a',
    )
    try {
      await inDialog(page, '甲')
      await requested
      if (navigate) await click(page, '复核')
      else await field.fill('刚修改')
    } finally {
      release.resolve()
    }
    if (!navigate) {
      await page.getByText(/"reason":"draft_changed"/).waitFor()
      assert.equal(await field.inputValue(), '刚修改')
    } else {
      await branchHeading(page, '复核').waitFor()
      assert.equal(await field.inputValue(), '')
      await click(page, '起始分支')
      await branchHeading(page, '起始分支').waitFor()
      assert.equal(await field.inputValue(), '刚修改')
    }
    await page.unrouteAll({ behavior: 'wait' })
  }
  assert.equal(provider.packets.length, 0)
})

test('富文本选区只交付选中的句子，收藏继承消息仅写入子分支，原文和出处可回查', async (t) => {
  const answer = '- 开始\n- 只翻译这一句。\n\n```ts\nconst n=1\n```'
  const { app, home, window } = await bench(t, () => frames(answer), { projectAccess: 'trusted' })
  const session = await app.sessions.create({ name: '摘录' })
  const first = session.initialBranchId
  const page = await window()
  await usePlugin(
    page,
    home,
    `
 api.registerView({id:'excerpt',slot:'selection',title:'翻译',action:'read',
 actions:{read:(_,ctx)=>'翻译 '+ctx.message.text}})
 api.registerView({id:'collect',slot:'message',title:'收藏',action:'save',messages:['response'],
 actions:{save:async(_,ctx)=>{
   await ctx.save([ctx.message.origin])
   return ctx.message.text
 }}})
 api.registerView({id:'marks',slot:'panel',scope:'branch',title:'收藏夹',readOnly:true,
 render:ctx=>({text:ctx.state.value?'已收藏':'暂无收藏',
 actions:ctx.state.value?[{id:'read',label:'查看原文'}]:[]}),
 actions:{read:(_,ctx)=>ctx.source(ctx.state.value[0])}})
 `,
  )
  await click(page, '摘录')
  await message(page).fill('请复核')
  await click(page, '发送消息')
  const sentence = page.getByText('只翻译这一句。', { exact: true })
  await sentence.waitFor()
  await session.idle()
  const [, response] = await session.history({ current: first })
  await session.fork({ from: { current: first, record: response.id }, name: '继承' })
  await click(page, '继承')
  await branchHeading(page, '继承').waitFor()
  await message(page).fill('原有草稿')
  const calls: unknown[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/plugins/action')) calls.push(r.postDataJSON())
  })
  await sentence.selectText()
  const translate = button(page, '翻译 · review.mjs')
  await translate.waitFor()
  assert.equal(calls.length, 0)
  await translate.click()
  await page.getByText('翻译 只翻译这一句。', { exact: true }).waitFor()
  assert.equal(calls.length, 1)
  assert.doesNotMatch(JSON.stringify(calls), /const n=1|开始/)
  await click(page, '关闭预览')
  await click(page, '收藏 · review.mjs')
  const preview = dialog(page, '收藏 · review.mjs')
  await preview.getByText('const n=1').waitFor()
  assert.equal(await preview.locator('.plugin-plain').innerText(), answer)
  await click(page, '关闭预览')
  await click(page, '选择面板')
  await click(page, '收藏夹 · review.mjs')
  await click(page, '查看原文')
  const source = dialog(page, '查看出处')
  await source.getByText('摘录 · 继承').waitFor()
  await source.getByText(/写入分支 起始分支/).waitFor()
  assert.equal(await source.locator('pre').innerText(), answer)
  await inDialog(page, '进入分支')
  await source.waitFor({ state: 'hidden' })
  await branchHeading(page, '继承').waitFor()
  assert.equal(await message(page).inputValue(), '原有草稿')
  await click(page, '起始分支')
  await click(page, '选择面板')
  await click(page, '收藏夹 · review.mjs')
  await page.getByText('暂无收藏', { exact: true }).waitFor()
  await click(page, '关闭面板')
  await click(page, '继承')
  await branchHeading(page, '继承').waitFor()
  await app.sessions.archive(await app.sessions.preview(session.id, 'archive'))
  await click(page, '已归档')
  await click(page, '摘录')
  await page.getByText('归档会话只读，取消归档后可继续工作。').waitFor()
  assert.equal(await button(page, '收藏 · review.mjs').count(), 0)
  await click(page, '选择面板')
  await click(page, '收藏夹 · review.mjs')
  await click(page, '查看原文')
  await source.getByText('摘录 · 继承').waitFor()
  assert.equal(await source.locator('pre').innerText(), answer)
})

test('命令结果专用卡片沿用发起分支和用户实际操作的版本，后续命令读取最新结果', async (t) => {
  const { window, home, app } = await bench(t, undefined, { projectAccess: 'trusted' })
  const session = await app.sessions.create({ name: '统计' })
  const page = await window()
  await usePlugin(
    page,
    home,
    `
    const show=ctx=>({view:'result',card:{text:'总数 '+(ctx.state.value??0),actions:[{id:'tick',label:'增加'}]}})
    api.registerCommand({name:'counter',title:'计数器',run:(_,ctx)=>show(ctx)})
    api.registerView({id:'counterQuick',slot:'toolbar',title:'计数',command:'counter'})
    api.registerView({id:'result',slot:'result',title:'结果',actions:{tick:async(_,ctx)=>{
      await ctx.save((ctx.state.value??0)+1)
      return show(ctx)
    }}})
  `,
  )
  await click(page, '统计')
  await click(page, '计数 · review.mjs')
  let version: string | null = null
  for (const [name, count] of [
    ['执行命令', 0],
    ['增加', 1],
    ['增加', 2],
    ['执行命令', 2],
  ] as const) {
    const pending = page.waitForResponse((r) => r.url().endsWith('/plugins/action'))
    await click(page, name)
    const reply = await pending
    const body = reply.request().postDataJSON()
    assert.equal(body.session, session.id)
    assert.equal(body.branch, session.initialBranchId)
    assert.equal(body.version, version)
    assert.equal(reply.status(), 200)
    version = (await reply.json()).version
    await page.getByText('总数 ' + count, { exact: true }).waitFor()
    assert.equal(await button(page, '增加').count(), 1)
  }
})
