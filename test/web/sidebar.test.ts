import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Locator } from 'playwright-core'
import { bench, branchHeading, button, click } from '../support/browser.ts'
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
  await branchHeading(p, '细节复核').waitFor()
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

test('未选中会话同时提示执行和异常，展开后列出全部分支，完成、用户停止与排队分别刷新', async (t) => {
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
    assert.equal(await p.locator('.nav .branch-row').count(), 11)
    assert.equal(await p.locator('.nav .branch-row').filter({ hasText: '起始分支' }).count(), 1)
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

test('未选中会话和分支的长标题、活动图标与置顶按钮互不遮挡', async (t) => {
  const hold = Promise.withResolvers<Response>()
  const { app, window } = await bench(t, (_, i) =>
    i === 0 ? new Response('bad', { status: 400 }) : hold.promise,
  )
  const name = '次日出行安排与沿线餐厅筛选及候选车次逐项复核记录'
  const branch = 'ItineraryReviewForTheAutumnRailwayWeekend'
  const session = await app.sessions.create({ name })
  const from = { start: session.initialBranchId }
  const { branchId } = await session.fork({ from, name: branch })
  await app.sessions.create({ name: '当前项目' })
  const p = await window(1024)
  await p.emulateMedia({ reducedMotion: 'reduce' })
  const row = button(p, name)
  const child = button(p, branch)

  async function visibleBox(part: Locator) {
    const box = await part.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const nav = el.closest('.nav-items')?.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return {
        left: r.left,
        right: r.right,
        visible:
          r.width > 0 &&
          r.height > 0 &&
          el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        inside:
          nav &&
          r.left >= nav.left &&
          r.right <= nav.right &&
          r.top >= nav.top &&
          r.bottom <= nav.bottom,
        hit: el.closest('button')?.contains(hit),
      }
    })
    assert.ok(box.visible && box.inside && box.hit, `${part} ${JSON.stringify(box)}`)
    return box
  }

  async function checkLine(item: Locator, pin: Locator, count: number) {
    const title = item.locator('.cut')
    assert.ok(
      await title.evaluate(
        (el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX !== 'visible',
      ),
    )
    const text = await visibleBox(title)
    const action = await visibleBox(pin)
    await visibleBox(pin.locator('svg'))
    const icons = item.getByRole('img').locator('svg')
    assert.equal(await icons.count(), count)
    // 警示三角叠在执行图标右下角，可能超出状态容器。
    for (const icon of await icons.all()) {
      const glyph = await visibleBox(icon)
      assert.ok(text.right <= glyph.left, `${item} 标题遮挡活动图标`)
      assert.ok(glyph.right <= action.left, `${icon} 与置顶按钮重叠 ${glyph.right - action.left}px`)
    }
    assert.ok((await visibleBox(item)).right <= action.left, `${item} 与置顶按钮的点击区域重叠`)
  }

  await row.waitFor()
  await session.send({ to: from.start, text: '模拟失败' })
  await session.idle()
  try {
    await session.send({ to: branchId, text: '等待回复' })
    await row.getByRole('img', { name: '1 个分支执行中 · 1 个分支需要处理', exact: true }).waitFor()
    await button(p, `展开会话「${name}」的分支`).press('Enter')
    await child.getByRole('img', { name: '执行中', exact: true }).waitFor()
    await p.keyboard.press('Tab')
    assert.ok(await row.evaluate((el) => el === document.activeElement))
    await p.keyboard.press('Tab')
    const pin = button(p, `置顶会话「${name}」`)
    assert.ok(await pin.evaluate((el) => el === document.activeElement))
    await checkLine(row, pin, 2)
    await p.keyboard.press('Space')
    const pinned = button(p, `取消置顶会话「${name}」`)
    await pinned.waitFor()
    await child.hover()
    const pinBranch = button(p, `置顶分支「${branch}」`)
    await checkLine(child, pinBranch, 1)
    await pinBranch.click()
    const pinnedBranch = button(p, `取消置顶分支「${branch}」`)
    await pinnedBranch.waitFor()

    await p.setViewportSize({ width: 1440, height: 900 })
    await p.getByRole('searchbox', { name: '查找会话' }).click()
    await checkLine(row, pinned, 2)
    await checkLine(child, pinnedBranch, 1)
    assert.equal(await p.locator('.session-row.here').innerText(), '当前项目')
  } finally {
    hold.resolve(frames('完成'))
    await session.idle()
  }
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

test('展开后列出全部分支，置顶分支排到最前且不截断，不改变当前分支或默认入口', async (t) => {
  const { app, window } = await bench(t)
  const s = await app.sessions.create({ name: '设计评审' })
  const names = Array.from({ length: 10 }, (_, i) => '备选' + i)
  for (const name of names) await s.fork({ from: { start: s.initialBranchId }, name })
  const p = await window()
  const rows = p.locator('.nav .branch-row')
  await rows.first().waitFor()
  const listed = ['起始分支', ...names].reverse()
  assert.deepEqual(await rows.allTextContents(), listed)
  assert.equal(await rows.count(), 11)
  await click(p, '备选5')
  const heading = branchHeading(p, '备选5')
  await heading.waitFor()
  await button(p, '置顶分支「起始分支」').press('Space')
  await rows.first().filter({ hasText: '起始分支' }).waitFor()
  assert.deepEqual(await rows.allTextContents(), [
    '起始分支',
    ...listed.filter((name) => name !== '起始分支'),
  ])
  assert.equal(await rows.count(), 11)
  assert.ok(await heading.isVisible())
  await button(p, '取消置顶分支「起始分支」').press('Enter')
  await rows.first().filter({ hasText: '备选9' }).waitFor()
  assert.deepEqual(await rows.allTextContents(), listed)
  assert.ok(await heading.isVisible())
  await button(p, '置顶分支「备选6」').press('Enter')
  await rows.first().filter({ hasText: '备选6' }).waitFor()
  assert.equal(await rows.count(), 11)
  await p.reload()
  await heading.waitFor()
  await rows.first().filter({ hasText: '备选6' }).waitFor()
  assert.equal(await rows.count(), 11)
})
