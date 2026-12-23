import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, button, click } from '../support/browser.ts'
import { frames, pauseStream } from '../support/completions.ts'

const topOf = (chat: import('playwright-core').Locator) =>
  chat.evaluate((e) => {
    const top = e.getBoundingClientRect().top
    const first = Array.from(e.querySelectorAll('[data-record]')).find(
      (x) => x.getBoundingClientRect().bottom > top,
    )
    return {
      record: first?.getAttribute('data-record'),
      offset: Math.round((first?.getBoundingClientRect().top ?? 0) - top),
    }
  })
const scrollTo = async (chat: import('playwright-core').Locator, fraction: number) =>
  chat.evaluate(async (e, fraction) => {
    e.scrollTop = (e.scrollHeight - e.clientHeight) * fraction
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  }, fraction)
const atBottom = (chat: import('playwright-core').Locator) =>
  chat.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 2)

test('上方阅读时新问答不挤走首条可见记录，跳到最新后继续跟随', async (t) => {
  const { app, window } = await bench(t, () => frames('简单回复'))
  const session = await app.sessions.create({ name: '跨页阅读' })
  async function append(n: number) {
    await session.send({ to: session.initialBranchId, text: '问题' + n })
    await session.idle()
  }
  for (let i = 1; i <= 40; i++) await append(i)
  const page = await window()
  const chat = page.locator('.chat-scroll')
  await page.getByText('问题40', { exact: true }).waitFor()
  assert.equal(await chat.locator('.paging').count(), 0)
  await scrollTo(chat, 0)
  const first = await topOf(chat)
  assert.ok(first.record)
  assert.equal(first.record, (await session.history({ current: session.initialBranchId }))[0].id)
  await append(41)
  const more = button(page, '查看新消息')
  await more.waitFor()
  await chat.getByText('问题41', { exact: true }).waitFor()
  assert.equal(await chat.locator('.paging').count(), 0)
  assert.deepEqual(await topOf(chat), first)
  await append(42)
  await chat.getByText('问题42', { exact: true }).waitFor()
  assert.deepEqual(await topOf(chat), first)
  await more.click()
  await page.getByText('问题42', { exact: true }).waitFor()
  await append(43)
  await page.getByText('问题43', { exact: true }).waitFor()
  assert.ok(await atBottom(chat))
  assert.equal(await more.count(), 0)
  await scrollTo(chat, 0.5)
  const middle = await topOf(chat)
  await append(44)
  await chat.getByText('问题44', { exact: true }).waitFor()
  await more.waitFor()
  assert.deepEqual(await topOf(chat), middle)
  await more.click()
  await page.getByText('问题44', { exact: true }).waitFor()

  // A read of the newest rows may already be in flight when the user scrolls up.
  const requested = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await page.route('**/read', async (route) => {
    if (route.request().postDataJSON().kind === 'history') {
      requested.resolve()
      await release.promise
    }
    await route.continue()
  })
  try {
    await append(45)
    await requested.promise
    await scrollTo(chat, 0)
    const anchor = await topOf(chat)
    release.resolve()
    await more.waitFor()
    await chat.getByText('问题45', { exact: true }).waitFor()
    assert.equal(await chat.locator('.paging').count(), 0)
    assert.deepEqual(await topOf(chat), anchor)
  } finally {
    release.resolve()
  }
})

test('阅读第一问时页中部被压缩，原文仍在就保留阅读位置', async (t) => {
  const { app, window } = await bench(t, (packet) => frames(packet.tools ? '简单回复' : '中部摘要'))
  const session = await app.sessions.create({ name: '中部记录失效' })
  const branch = session.initialBranchId
  async function append(n: number) {
    await session.send({ to: branch, text: '问题' + n })
    await session.idle()
  }
  for (let i = 1; i <= 40; i++) await append(i)
  const page = await window()
  const chat = page.locator('.chat-scroll')
  const first = chat.getByText('问题1', { exact: true })
  await chat.getByText('问题40', { exact: true }).waitFor()
  await chat.evaluate(async (host) => {
    host.scrollTop = 0
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
  for (let i = 41; i <= 44; i++) await append(i)
  await chat.getByText('问题44', { exact: true }).waitFor()
  const top = (await first.boundingBox())?.y
  assert.ok(top)
  const middle = (await session.history({ current: branch }))[40]
  assert.equal(middle.text, '问题21')
  await session.control({
    branch,
    kind: 'replace',
    guard: await session.guard(branch, 'replace'),
    mode: 'summary',
    range: {
      view: middle.source,
      firstSegment: middle.segment,
      lastSegment: middle.segment,
      confirmed: true,
    },
  })
  await session.idle()
  await chat.getByText('中部摘要', { exact: true }).waitFor()
  assert.equal(await first.count(), 1)
  const updated = await first.boundingBox()
  assert.ok(updated && Math.abs(updated.y - top) < 1)
  await append(45)
  await chat.getByText('问题45', { exact: true }).waitFor()
  assert.equal(await chat.locator('.paging').count(), 0)
  assert.equal(await first.count(), 1)
  const still = await first.boundingBox()
  assert.ok(still && Math.abs(still.y - top) < 1)
  await button(page, '查看新消息').click()
  assert.ok(await atBottom(chat))
})

test('开始阅读时未满半页，积压的消息一次加载后仍能看到第一条', async (t) => {
  const { app, window } = await bench(t)
  const s = await app.sessions.create({ name: '从短对话开始' })
  const append = async (i: number) => {
    await s.send({ to: s.initialBranchId, text: '问题' + i })
    await s.idle()
  }
  for (let i = 1; i <= 12; i++) await append(i)
  const page = await window()
  const chat = page.locator('.chat-scroll')
  const first = chat.getByText('问题1', { exact: true })
  await first.waitFor()
  await chat.evaluate(async (e) => {
    e.scrollTop = 0
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
  const offset = (await first.boundingBox())?.y
  assert.ok(offset)
  const release = Promise.withResolvers<void>()
  await page.route('**/read', async (route) => {
    if (route.request().postDataJSON().kind === 'history') await release.promise
    await route.continue()
  })
  try {
    for (let i = 13; i <= 42; i++) await append(i)
  } finally {
    release.resolve()
  }
  await chat.getByText('问题42', { exact: true }).waitFor()
  assert.equal(await chat.locator('.paging').count(), 0)
  assert.equal(await first.count(), 1)
  const updated = await first.boundingBox()
  assert.ok(updated && Math.abs(updated.y - offset) < 2)
  const more = button(page, '查看新消息')
  await more.waitFor()
  await more.click()
  assert.ok(await atBottom(chat))
})

test('长对话滚动到顶部自动加载更早记录，新消息与生成中的输出不被分页截断', async (t) => {
  const end = Promise.withResolvers<void>()
  const { app, window } = await bench(t, (_, i) =>
    i === 60 ? pauseStream(frames('正在处理'), end.promise) : frames('简单回复'),
  )
  const session = await app.sessions.create({ name: '长对话自动加载' })
  const branch = session.initialBranchId
  async function append(n: number) {
    await session.send({ to: branch, text: '问题' + n })
    await session.idle()
  }
  for (let i = 1; i <= 60; i++) await append(i)
  const page = await window()
  const chat = page.locator('.chat-scroll')
  await page.getByText('问题60', { exact: true }).waitFor()
  assert.equal(await chat.locator('.paging').count(), 0)
  assert.equal(await button(page, '查看新消息').count(), 0)
  assert.equal(await chat.getByText('问题1', { exact: true }).count(), 0)
  await scrollTo(chat, 0)
  await chat.getByText('问题1', { exact: true }).waitFor()
  assert.equal(await chat.locator('.paging').count(), 0)
  try {
    await scrollTo(chat, 0.5)
    const anchor = await topOf(chat)
    await session.send({ to: branch, text: '新问题' })
    await chat.getByText('新问题', { exact: true }).waitFor()
    await chat.getByText('正在处理', { exact: true }).waitFor()
    assert.equal(await chat.locator('.paging').count(), 0)
    assert.deepEqual(await topOf(chat), anchor)
    const more = button(page, '查看新消息')
    await more.waitFor()
    await more.click()
    assert.ok(await atBottom(chat))
    end.resolve()
    await session.idle()
    await chat.getByText('正在处理', { exact: true }).waitFor()
    assert.ok(await atBottom(chat))
    await session.send({ to: branch, text: '第二条新问题' })
    await session.idle()
    await chat.getByText('第二条新问题', { exact: true }).waitFor()
    assert.equal(await chat.locator('.paging').count(), 0)
    assert.ok(await atBottom(chat))
  } finally {
    end.resolve()
  }
})

test('查看原文时滚动自动加载前后记录，不显示手动翻页', async (t) => {
  const { app, window } = await bench(t, () => frames('简单回复'))
  const session = await app.sessions.create({ name: '记录滚动加载' })
  const branch = session.initialBranchId
  const append = async (n: number) => {
    await session.send({ to: branch, text: '问题' + n })
    await session.idle()
  }
  for (let i = 1; i <= 50; i++) await append(i)
  const page = await window()
  await click(page, '搜索记录')
  const query = page.getByLabel('关键词或记录编号')
  await query.fill('问题25')
  const hit = page.locator('.hit-text').filter({ hasText: '问题25' })
  await hit.waitFor()
  await hit.click()
  const dialog = page.getByRole('dialog').last()
  const view = dialog.locator('.source-view')
  await view.locator('.entry.found').getByText('问题25', { exact: true }).waitFor()
  assert.equal(await dialog.locator('.paging').count(), 0)
  assert.equal(await view.getByText('问题1', { exact: true }).count(), 0)
  const content = dialog.locator('.modal-content')
  const scrollTo = (fraction: number) =>
    content.evaluate(async (e, fraction) => {
      e.scrollTop = (e.scrollHeight - e.clientHeight) * fraction
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    }, fraction)
  await scrollTo(0)
  await view.getByText('问题1', { exact: true }).waitFor()
  assert.equal(await dialog.locator('.paging').count(), 0)
  assert.equal(await view.getByText('问题50', { exact: true }).count(), 0)
  await scrollTo(1)
  await view.getByText('问题50', { exact: true }).waitFor()
  assert.equal(await dialog.locator('.paging').count(), 0)
})

test('回查长工具结果时滚动加载后续片段，不显示手动翻页', async (t) => {
  const command = "printf '%020000d' 0"
  const { app, window } = await bench(
    t,
    (_, i) => (i === 0 ? frames('', [{ name: 'bash', args: { command } }]) : frames('完成')),
    { allowShell: true, approveCommand: async () => true },
  )
  const session = await app.sessions.create({ name: '结果滚动加载' })
  await session.send({ to: session.initialBranchId, text: '输出长结果' })
  await session.idle()
  const page = await window()
  await page.locator('.timeline .tools summary').filter({ hasText: 'printf' }).click()
  await page.getByRole('button', { name: '回查原件' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('heading', { name: '已保存的工具结果' }).waitFor()
  const pre = dialog.locator('pre.raw')
  await pre.waitFor()
  assert.equal(await dialog.getByRole('button', { name: '下一页' }).count(), 0)
  assert.equal(await dialog.getByRole('button', { name: '上一页' }).count(), 0)
  const meta = await dialog.getByText(/已保存 \d+ 字/).innerText()
  const total = Number(meta.match(/已保存 (\d+) 字/)?.[1])
  assert.ok(total > 16000)
  const range = dialog.locator('.modal-content > .row.wrap > small')
  assert.equal((await range.innerText()).trim(), '1 – 8192')
  const content = pre
  const scrollBottom = () =>
    content.evaluate(async (e) => {
      e.scrollTop = e.scrollHeight
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    })
  await scrollBottom()
  await range.filter({ hasText: '– 16384' }).waitFor()
  await scrollBottom()
  await range.filter({ hasText: `– ${total}` }).waitFor()
  assert.equal((await pre.textContent())?.length, total)
})

for (const stop of [false, true]) {
  test(`上下文保持选区，${stop ? '手动停止' : '答复完成'}后移除响应中标记`, async (t) => {
    const end = Promise.withResolvers<void>()
    const { app, window } = await bench(t, () => pauseStream(frames('还在回复'), end.promise))
    const session = await app.sessions.create({ name: '段状态' })
    const branch = session.initialBranchId
    const page = await window()
    const row = page.locator('.segment-row')
    const running = row.getByText('响应中', { exact: true })
    try {
      await session.send({ to: branch, text: '开头' })
      await page.getByText('还在回复', { exact: true }).waitFor()
      await click(page, '上下文')
      await running.waitFor()
      await row.getByRole('checkbox').check()
      if (stop)
        await session.control({ kind: 'stop', branch, guard: await session.guard(branch, 'stop') })
    } finally {
      end.resolve()
    }
    await session.idle()
    await running.waitFor({ state: 'hidden' })
    assert.ok(await row.getByRole('checkbox').isChecked())
    assert.equal(await row.count(), 1)
    assert.match(await row.innerText(), /开头/)
  })
}
