import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { bench, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

test('手动展开只读分支目录，跨工作区跳转、搜索和重排后仍展开，主动折叠后恢复默认行为', async (t) => {
  const { app, window, home } = await bench(t)
  const a = await app.sessions.create({ name: '多线验证' })
  const from = { start: a.initialBranchId }
  const { branchId } = await a.fork({ from, name: '复核' })
  await app.sessions.create({ name: '当前项目' })
  const p = await window()
  const rows = p.locator('.nav .branch-row')
  const expand = button(p, '展开会话「多线验证」的分支')
  const collapse = button(p, '折叠会话「多线验证」的分支')
  const draft = p.locator('textarea').first()
  await draft.fill('保留这份未发送的草稿')
  assert.equal(await expand.getAttribute('aria-expanded'), 'false')
  assert.equal(await rows.count(), 0)
  assert.equal(await button(p, '展开会话「当前项目」的分支').count(), 0)
  const snapshots: string[] = []
  p.on('request', (request) => {
    if (request.url().includes('/sessions/' + a.id + '/snapshot')) snapshots.push(request.url())
  })
  await expand.press('Space')
  await collapse.waitFor()
  assert.deepEqual(await rows.allTextContents(), ['复核', '起始分支'])
  await a.control({
    kind: 'rename',
    branch: branchId,
    name: '细节复核',
    guard: await a.guard(branchId, 'rename'),
  })
  await rows.filter({ hasText: '细节复核' }).waitFor()
  await a.fork({ from, name: '交付' })
  await rows.first().filter({ hasText: '交付' }).waitFor()
  await p.locator('.nav .session-row').first().filter({ hasText: '多线验证' }).waitFor()
  await click(p, '置顶分支「起始分支」')
  await rows.first().filter({ hasText: '起始分支' }).waitFor()
  const filter = p.getByRole('searchbox', { name: '查找会话' })
  await filter.fill('当前')
  await collapse.waitFor({ state: 'hidden' })
  await filter.clear()
  await collapse.waitFor()
  assert.equal(await draft.inputValue(), '保留这份未发送的草稿')
  assert.equal(await p.locator('.session-row.here').innerText(), '当前项目')
  const next = join(home, 'Atlas API')
  mkdirSync(next)
  await click(p, '打开工作区')
  await p.getByLabel('项目目录').fill(next)
  await click(p, '信任并打开')
  await p.locator('.project.here').filter({ hasText: 'Atlas API' }).waitFor()
  await collapse.waitFor()
  assert.deepEqual(snapshots, [])
  await rows.filter({ hasText: '细节复核' }).click()
  await p.getByRole('heading', { name: '细节复核', exact: true, level: 1 }).waitFor()
  assert.equal(await p.locator('.project.here').innerText(), 'Atlas Web')
  await click(p, '当前项目')
  await collapse.waitFor()
  await draft.waitFor()
  assert.equal(await draft.inputValue(), '保留这份未发送的草稿')
  await collapse.press('Enter')
  await expand.waitFor()
  await click(p, '多线验证')
  await collapse.waitFor()
  await click(p, '当前项目')
  await expand.waitFor()
  assert.equal(await rows.count(), 0)
})

test('未选中会话同时提示执行和异常，包含隐藏分支，完成、用户停止与排队分别刷新', async (t) => {
  const hold = Promise.withResolvers<Response>()
  const { app, window } = await bench(t, (_, i) =>
    i === 0 ? new Response('bad', { status: 400 }) : hold.promise,
  )
  const a = await app.sessions.create({ name: '多线验证' })
  const from = { start: a.initialBranchId }
  for (let i = 0; i < 9; i++) await a.fork({ from, name: '备选' + i })
  const { branchId } = await a.fork({ from, name: '复核' })
  const b = await app.sessions.create({ name: '当前项目' })
  const p = await window()
  await p.emulateMedia({ reducedMotion: 'reduce' })
  const row = button(p, '多线验证')
  const current = button(p, '当前项目')
  await row.waitFor()
  try {
    await a.send({ to: from.start, text: '模拟失败' })
    await a.idle()
    await row.getByRole('img', { name: '1 个分支需要处理', exact: true }).waitFor()
    await a.send({ to: branchId, text: '等待回复' })
    const both = '1 个分支执行中 · 1 个分支需要处理'
    const icon = row.getByRole('img', { name: both, exact: true })
    await icon.waitFor()
    assert.equal(await row.getAttribute('aria-description'), both)
    assert.equal(await row.getAttribute('title'), both)
    assert.equal(await icon.locator('svg').count(), 2)
    assert.equal(
      await icon.locator('.spin').evaluate((el) => getComputedStyle(el).animationName),
      'none',
    )
    await click(p, '展开会话「多线验证」的分支')
    assert.equal(await p.locator('.nav .branch-row').count(), 10)
    assert.equal(await p.locator('.nav .branch-row').filter({ hasText: '起始分支' }).count(), 0)
    await p.locator('.nav .branch-row').getByRole('img', { name: '执行中' }).waitFor()
    await app.sessions.create({ name: '新任务' })
    await p.locator('.nav .session-row').first().filter({ hasText: '新任务' }).waitFor()
  } finally {
    hold.resolve(frames('完成'))
  }
  await a.idle()
  await row.getByRole('img', { name: '1 个分支需要处理', exact: true }).waitFor()
  assert.deepEqual(await p.locator('.nav .session-row').allTextContents(), [
    '新任务',
    '多线验证',
    '当前项目',
  ])
  assert.equal(await p.locator('.session-row.here').innerText(), '当前项目')
  const branch = b.initialBranchId
  await b.control({ kind: 'stop', branch, guard: await b.guard(branch, 'stop') })
  await click(p, '置顶会话「当前项目」')
  await button(p, '取消置顶会话「当前项目」').waitFor()
  assert.equal(await current.getByRole('img').count(), 0)
  await b.send({ to: branch, text: '排队' })
  await current.getByRole('img', { name: '1 个分支等待中', exact: true }).waitFor()
})

test('未选中会话的手动压缩从等待转为失败，重试成功后清除会话警示', async (t) => {
  const hold = Promise.withResolvers<Response>()
  const { app, window } = await bench(t, (_, i) => (i === 1 ? hold.promise : frames('正常回执')))
  const a = await app.sessions.create({ name: '后台压缩' })
  const branch = a.initialBranchId
  await a.send({ to: branch, text: '检查材料' })
  await a.idle()
  const [first] = await a.history({ current: branch })
  await app.sessions.create({ name: '正在编辑' })
  const p = await window()
  const row = button(p, '后台压缩')
  await row.waitFor()
  const { operationId } = await a.control({
    kind: 'replace',
    branch,
    mode: 'summary',
    range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
    guard: await a.guard(branch, 'replace'),
  })
  try {
    await row.getByRole('img', { name: '1 个分支等待中', exact: true }).waitFor()
  } finally {
    hold.resolve(new Response('bad', { status: 400 }))
  }
  await a.idle()
  await row.getByRole('img', { name: '1 个分支需要处理', exact: true }).waitFor()
  await a.control({
    kind: 'retryJob',
    branch,
    jobId: operationId,
    guard: await a.guard(branch, 'retryJob', operationId),
  })
  await a.idle()
  await row.getByRole('img').waitFor({ state: 'hidden' })
  assert.equal(await p.locator('.session-row.here').innerText(), '正在编辑')
})

test('键盘置顶跨窗口与刷新同步，不切换会话，取消后按原顺序排列', async (t) => {
  const { app, window } = await bench(t)
  for (const name of ['方案甲', '方案乙', '项目丙']) await app.sessions.create({ name })
  const p = await window()
  const q = await window()
  const rows = q.locator('.nav .session-row')
  await rows.first().filter({ hasText: '项目丙' }).waitFor()
  await button(p, '置顶会话「方案乙」').press('Enter')
  await button(q, '取消置顶会话「方案乙」').waitFor()
  await button(p, '置顶会话「方案甲」').press('Space')
  await button(q, '取消置顶会话「方案甲」').waitFor()
  assert.deepEqual(await rows.allTextContents(), ['方案乙', '方案甲', '项目丙'])
  assert.equal(await p.locator('.session-row.here').innerText(), '项目丙')
  await q.reload()
  await button(q, '取消置顶会话「方案乙」').waitFor()
  assert.equal(await q.locator('.session-row.here').innerText(), '项目丙')
  await q.getByRole('searchbox', { name: '查找会话' }).fill('方案')
  await rows.filter({ hasText: '项目丙' }).waitFor({ state: 'hidden' })
  await click(q, '取消置顶会话「方案乙」')
  await rows.first().filter({ hasText: '方案甲' }).waitFor()
  assert.deepEqual(await rows.allTextContents(), ['方案甲', '方案乙'])
  await click(q, '取消置顶会话「方案甲」')
  await button(p, '置顶会话「方案甲」').waitFor()
  assert.deepEqual(await p.locator('.nav .session-row').allTextContents(), [
    '项目丙',
    '方案乙',
    '方案甲',
  ])
})

test('归档和服务重启保留两级置顶，新窗口重置手动展开，恢复会话仍保留置顶', async (t) => {
  const { app, window, server, boot } = await bench(t)
  const plan = await app.sessions.create({ name: '计划' })
  await plan.fork({ from: { start: plan.initialBranchId }, name: '检查' })
  const other = await app.sessions.create({ name: '归档对照' })
  await app.sessions.create({ name: '当前' })
  const p = await window()
  await click(p, '置顶会话「计划」')
  await button(p, '取消置顶会话「计划」').waitFor()
  await click(p, '展开会话「计划」的分支')
  await click(p, '置顶分支「起始分支」')
  await button(p, '取消置顶分支「起始分支」').waitFor()
  const archived = await app.sessions.archive(await app.sessions.preview(plan.id, 'archive'))
  await app.sessions.archive(await app.sessions.preview(other.id, 'archive'))
  await click(p, '已归档')
  await button(p, '归档对照').waitFor()
  await button(p, '取消置顶分支「起始分支」').waitFor()
  assert.deepEqual(await p.locator('.nav .session-row').allTextContents(), ['计划', '归档对照'])
  await p.close()
  await server.close()
  const restarted = await boot()
  try {
    const q = await window(1400, restarted.issue())
    await button(q, '当前').waitFor()
    await click(q, '已归档')
    await button(q, '取消置顶会话「计划」').waitFor()
    assert.deepEqual(await q.locator('.nav .session-row').allTextContents(), ['计划', '归档对照'])
    await click(q, '展开会话「计划」的分支')
    await button(q, '取消置顶分支「起始分支」').waitFor()
    assert.deepEqual(await q.locator('.nav .branch-row').allTextContents(), ['起始分支', '检查'])
    await restarted.app.sessions.restore(archived)
    await click(q, '返回会话')
    await button(q, '取消置顶会话「计划」').waitFor()
    await button(q, '取消置顶分支「起始分支」').waitFor()
    await q.close()
  } finally {
    await restarted.close()
  }
})

test('在分支菜单置顶第十一条分支，先分组再截断，不改变当前分支或默认入口', async (t) => {
  const { app, window } = await bench(t)
  const s = await app.sessions.create({ name: '设计评审' })
  const names = Array.from({ length: 10 }, (_, i) => '备选' + i)
  for (const name of names) await s.fork({ from: { start: s.initialBranchId }, name })
  const p = await window()
  const q = await window()
  const rows = q.locator('.nav .branch-row')
  await rows.first().waitFor()
  assert.deepEqual(await rows.allTextContents(), [...names].reverse())
  await click(q, '备选5')
  const heading = q.getByRole('heading', { level: 1, name: '备选5', exact: true })
  await heading.waitFor()
  await click(p, '分支操作')
  await click(p, '置顶分支「起始分支」')
  await rows.first().filter({ hasText: '起始分支' }).waitFor()
  assert.deepEqual(await rows.allTextContents(), ['起始分支', ...names.slice(1).reverse()])
  assert.ok(await heading.isVisible())
  await button(q, '取消置顶分支「起始分支」').press('Space')
  await rows.first().filter({ hasText: '备选9' }).waitFor()
  assert.deepEqual(await rows.allTextContents(), [...names].reverse())
  assert.ok(await heading.isVisible())
  await button(q, '置顶分支「备选6」').press('Enter')
  await rows.first().filter({ hasText: '备选6' }).waitFor()
  await q.reload()
  await heading.waitFor()
  await rows.first().filter({ hasText: '备选6' }).waitFor()
})
