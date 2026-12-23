import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, button, click } from '../support/browser.ts'
import { frames, pauseStream } from '../support/completions.ts'

test('满页上方阅读时新问答不挤走首条可见记录，跳到最新后继续跟随', async (t) => {
  const { app, window } = await bench(t, () => frames('简单回复'))
  const session = await app.sessions.create({ name: '跨页阅读' })
  async function append(n: number) {
    await session.send({ to: session.initialBranchId, text: '问题' + n })
    await session.idle()
  }
  for (let i = 1; i <= 40; i++) await append(i)
  const page = await window()
  const chat = page.locator('.chat-scroll')
  const atTop = () =>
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
  const scrollTo = async (fraction: number) =>
    chat.evaluate(async (e, fraction) => {
      e.scrollTop = (e.scrollHeight - e.clientHeight) * fraction
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    }, fraction)
  await page.getByText('问题40', { exact: true }).waitFor()
  await scrollTo(0)
  const first = await atTop()
  assert.ok(first.record)
  assert.equal(first.record, (await session.history({ current: session.initialBranchId }))[0].id)
  await append(41)
  const more = button(page, '查看新消息')
  await more.waitFor()
  await page.locator('.paging small').first().filter({ hasText: '/ 82' }).waitFor()
  assert.deepEqual(await atTop(), first)
  await append(42)
  await page.locator('.paging small').first().filter({ hasText: '/ 84' }).waitFor()
  assert.deepEqual(await atTop(), first)
  await more.click()
  await page.getByText('问题42', { exact: true }).waitFor()
  await append(43)
  await page.getByText('问题43', { exact: true }).waitFor()
  await page.locator('.paging small').first().filter({ hasText: '/ 86' }).waitFor()
  assert.ok(await chat.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 2))
  assert.equal(await more.count(), 0)
  await scrollTo(0.5)
  const middle = await atTop()
  await append(44)
  await more.waitFor()
  await page.locator('.paging small').first().filter({ hasText: '/ 88' }).waitFor()
  assert.deepEqual(await atTop(), middle)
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
    await scrollTo(0)
    const anchor = await atTop()
    release.resolve()
    await more.waitFor()
    await page.locator('.paging small').first().filter({ hasText: '/ 90' }).waitFor()
    assert.deepEqual(await atTop(), anchor)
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
  const paging = chat.locator('.paging small').first()
  const first = chat.getByText('问题1', { exact: true })
  await chat.getByText('问题40', { exact: true }).waitFor()
  await chat.evaluate(async (host) => {
    host.scrollTop = 0
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
  for (let i = 41; i <= 44; i++) await append(i)
  await paging.filter({ hasText: '1 – 80 / 88' }).waitFor()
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
  await paging.filter({ hasText: '/ 87' }).waitFor()
  assert.equal(await first.count(), 1)
  const updated = await first.boundingBox()
  assert.ok(updated && Math.abs(updated.y - top) < 1)
  await chat.getByText('中部摘要', { exact: true }).waitFor()
  await append(45)
  await paging.filter({ hasText: '1 – 80 / 89' }).waitFor()
  assert.equal(await first.count(), 1)
  await button(page, '查看新消息').click()
  await chat.getByText('问题45', { exact: true }).waitFor()
})

test('开始阅读时未满半页，积压的消息一次跨页后仍能看到第一条', async (t) => {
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
  await page.locator('.paging small').first().filter({ hasText: '1 – 80 / 84' }).waitFor()
  assert.equal(await first.count(), 1)
  const updated = await first.boundingBox()
  // The paging controls have a fractional height. Chrome rounds scrollTop.
  assert.ok(updated && Math.abs(updated.y - offset) < 1)
  await button(page, '查看新消息').click()
  await page.getByText('问题42', { exact: true }).waitFor()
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
