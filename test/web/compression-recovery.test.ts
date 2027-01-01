import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import type { ElementHandle, Locator, Page } from 'playwright-core'
import { bench, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

const rejected = () => Response.json({ error: { message: 'unauthorized' } }, { status: 401 })

async function conversation(t: TestContext, summary = async () => frames('摘要正文'), touch = false) {
  const setup = await bench(t, (p) => (p.tools?.length ? frames('普通回复') : summary()))
  const session = await setup.app.sessions.create({ name: '核对压缩' })
  const branch = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: branch, text })
    await session.idle()
  }
  const before = await session.history({ current: branch })
  let page = await setup.window()
  if (touch) {
    const browser = page.context().browser()
    assert.ok(browser)
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      hasTouch: true,
      locale: 'zh-CN',
    })
    await page.close()
    page = await setup.window(1440, setup.server.issue(), context)
  }
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .command-tag')
  const query = button(page, '查询压缩结果')
  const resubmit = button(page, '按原范围重新提交')
  const posted: Array<{ operationId: string; body: { kind: string; mode?: string } }> = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted.push(r.postDataJSON())
  })
  await input.fill('保留的草稿')
  async function lose(accepted: boolean) {
    await page.route(
      '**/commands',
      async (r) => {
        if (accepted) assert.ok((await r.fetch()).ok())
        await r.abort()
      },
      { times: 1 },
    )
    await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  }
  async function start(name = '压缩') {
    await click(page, '添加引用、命令或技能')
    await page.locator('.suggestions').getByText(name, { exact: true }).click()
    await tag.waitFor()
    await send.click()
  }
  return {
    ...setup,
    session,
    branch,
    before,
    page,
    input,
    send,
    tag,
    query,
    resubmit,
    posted,
    lose,
    start,
  }
}

// Locator.waitFor waits up to 500 ms between retries, so a slow response can
// delay the second click by about half a second after the row moves, past the
// interval where both clicks still belong to one gesture. Resolve from inside
// the page as soon as the old element is hidden.
async function hiddenSoon(handle: ElementHandle<Element>) {
  await handle.evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        const hidden = () =>
          !el.isConnected ||
          el.getClientRects().length === 0 ||
          getComputedStyle(el).visibility === 'hidden'
        let observer: MutationObserver | undefined
        const check = () => {
          if (!hidden()) return
          observer?.disconnect()
          resolve()
        }
        observer = new MutationObserver(check)
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
        })
        check()
      }),
  )
}

// Button widths vary with the available fonts. Pick a point shared by both
// horizontal spans and verify which button moves under it before the second click.
async function doubleClick(
  page: Page,
  target: Locator,
  next: Locator,
  changed: Locator,
  gesture: 'touch' | 'double' | 'separate' = 'double',
) {
  const [rect, other, leaving] = await Promise.all([
    target.boundingBox(),
    next.boundingBox(),
    changed.elementHandle(),
  ])
  assert.ok(rect && other, '按钮没有可重叠的横向区域')
  assert.ok(leaving, '待移位的控件不存在')
  const left = Math.max(rect.x, other.x)
  const right = Math.min(rect.x + rect.width, other.x + other.width)
  assert.ok(right > left, '按钮没有可重叠的横向区域')
  const x = (left + right) / 2
  const y = rect.y + rect.height / 2
  const hit = (button: Locator) =>
    button.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), { x, y })
  assert.ok(await hit(target), `首次点击未命中 ${target}`)
  if (gesture === 'touch') await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
  await hiddenSoon(leaving)
  await leaving.dispose()
  assert.ok(await hit(next), `第二次点击位置未覆盖 ${next}`)
  if (gesture === 'touch') return page.touchscreen.tap(x, y)
  if (gesture === 'separate') return page.mouse.click(x, y)
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
}

for (const [action, gesture, delay] of [
  ['重试', 'double', 0],
  ['重试', 'separate', 0],
  ['取消操作', 'double', 0],
  ['取消操作', 'touch', 0],
  ['重试', 'separate', 800],
  ['取消操作', 'touch', 800],
] as const) {
  const label = { touch: '连续触摸', double: '双击', separate: '两次快速单击' }[gesture]
  const prefix = delay ? '查询较慢时' : ''
  test(prefix + label + '查询失败的压缩，不能误点移到原位置的' + action, async (t) => {
    let attempts = 0
    const { page, session, branch, before, query, tag, start, posted, lose } = await conversation(
      t,
      async () => (++attempts === 1 ? rejected() : frames('主动重试')),
      gesture === 'touch',
    )
    // A skill keeps the chip row at the same height when the command clears.
    await click(page, '添加引用、命令或技能')
    await page.locator('.suggestions').getByText('复核', { exact: true }).click()
    // A slow status query moves the next action under the pointer well after
    // the first click; the same gesture must still not trigger it.
    if (delay)
      await page.route('**/operations/*', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, delay))
        await route.continue()
      })
    await lose(true)
    await start()
    await query.waitFor()
    await button(page, '重试').waitFor()
    await doubleClick(page, query, button(page, action), tag, gesture)
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    await session.idle()
    assert.deepEqual(
      posted.map((p) => p.body.kind),
      ['replace'],
    )
    assert.equal(attempts, 1)
    assert.deepEqual(await session.history({ current: branch }), before)
    assert.equal(await button(page, '重试').count(), 1)
    assert.equal(await button(page, '取消操作').count(), 1)
    assert.match(await page.locator('.toast').innerText(), /压缩失败/)
    // An intentional keyboard activation must still work immediately.
    await button(page, action).press('Enter')
    await button(page, '重试').waitFor({ state: 'hidden' })
    if (action === '重试') await page.locator('.entry.replaced-entry').waitFor()
    assert.doesNotMatch((await page.locator('.toast').allInnerTexts()).join(''), /压缩失败/)
    assert.deepEqual(
      posted.map((p) => p.body.kind),
      ['replace', action === '重试' ? 'retryJob' : 'cancelJob'],
    )
  })
}

test('连续触摸发送压缩时，第二次触摸不能把保留的草稿作为普通消息发出', async (t) => {
  const { page, input, send, tag, posted, session, branch } = await conversation(t, undefined, true)
  const accepted = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await page.route(
    '**/commands',
    async (route) => {
      accepted.resolve()
      await release.promise
      await route.continue()
    },
    { times: 1 },
  )
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  const rect = await send.boundingBox()
  assert.ok(rect)
  const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  const hit = () => send.evaluate((el, at) => el.contains(document.elementFromPoint(at.x, at.y)), point)
  assert.ok(await hit(), '首次触摸未命中发送按钮')
  await page.touchscreen.tap(point.x, point.y)
  await accepted.promise
  // Keep the command pending until the second tap of the same continuous
  // touch. Waiting for the receipt here would stretch the gap past the
  // browser's multi-click interval on a slow machine, turning the second tap
  // into a new single click after the tag has already cleared.
  assert.ok(await tag.isVisible(), '等待受理时命令标签应保持显示')
  assert.equal(await send.isDisabled(), true)
  assert.ok(await hit(), '第二次触摸未命中发送按钮')
  await page.touchscreen.tap(point.x, point.y)
  release.resolve()
  await page.locator('.entry.replaced-entry').waitFor()
  await session.idle()
  assert.deepEqual(
    posted.map((p) => p.body.kind),
    ['replace'],
  )
  assert.equal(await input.inputValue(), '保留的草稿')
  assert.equal((await session.history({ current: branch })).length, 1)
  // Deliver the follow-up click the browser reports for the second tap of a
  // multi-click sequence (detail > 1). It still cannot send the retained draft
  // after the receipt clears the command tag.
  assert.ok(await hit(), '回执后发送按钮位置变化')
  await page.mouse.move(point.x, point.y)
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
  assert.deepEqual(
    posted.map((p) => p.body.kind),
    ['replace'],
  )
  assert.equal(await input.inputValue(), '保留的草稿')
  await input.press('Enter')
  await page.locator('.entry').getByText('保留的草稿', { exact: true }).waitFor()
})

test('双击重提第 3 段摘要不会顺带提交第 1 段的主动省略', async (t) => {
  const { session, branch, before, query, resubmit, posted, lose, start, page } = await conversation(t)
  const dialog = page.getByRole('dialog')
  for (const index of [0, 2]) {
    await lose(false)
    await start('自定义压缩')
    await dialog.getByText('已选 6 条记录', { exact: true }).waitFor()
    await dialog.getByLabel('开始位置').selectOption({ index })
    await dialog.getByLabel('结束位置').selectOption({ index })
    if (index === 0) await click(page, '主动省略')
    await click(page, index === 0 ? '确认省略' : '确认压缩')
    await dialog.getByRole('alert').filter({ hasText: '连接中断' }).waitFor()
    await page.keyboard.press('Escape')
    await query.click()
    await resubmit.nth(index / 2).waitFor()
  }
  await doubleClick(page, resubmit.nth(1), resubmit.first(), resubmit.nth(1))
  await page.locator('.entry.replaced-entry').first().waitFor()
  await session.idle()
  assert.deepEqual(
    posted.map((p) => p.body.mode),
    ['omit', 'summary', 'summary'],
  )
  assert.deepEqual(posted[2], posted[1])
  const current = await session.history({ current: branch })
  assert.deepEqual(
    current.slice(0, 4).map((r) => r.id),
    before.slice(0, 4).map((r) => r.id),
  )
  assert.equal(current[4].kind, 'summary')
  assert.equal(await resubmit.count(), 1)
})

test('服务未重启时按原范围重提只压缩原来 6 条，新一轮原样保留', async (t) => {
  const { session, branch, before, lose, start, query, resubmit, page, posted } = await conversation(t)
  await lose(false)
  await start()
  await query.click()
  await resubmit.waitFor()
  await session.send({ to: branch, text: '原范围以外的新增消息' })
  await session.idle()
  await page.getByText('原范围以外的新增消息', { exact: true }).first().waitFor()
  const eight = await session.history({ current: branch })
  assert.equal(eight.length, 8)
  await resubmit.click()
  await page.locator('.entry.replaced-entry').waitFor()
  await session.idle()
  assert.deepEqual(posted, [posted[0], posted[0]])
  const current = await session.history({ current: branch })
  assert.equal(current[0].kind, 'summary')
  assert.deepEqual(
    current.slice(1).map((r) => r.id),
    eight.slice(6).map((r) => r.id),
  )
  const original = await session.read({ range: { originalOf: current[0].id } })
  assert.deepEqual(
    original.lines?.map((r) => r.id),
    before.map((r) => r.id),
  )
})

test('重提途中重启服务，旧登录被拒后必须重新确认范围，不能自动带上新增的一轮', async (t) => {
  const {
    page,
    session,
    branch,
    before,
    query,
    start,
    resubmit,
    send,
    input,
    server,
    boot,
    lose,
    posted,
  } = await conversation(t)
  await lose(false)
  await start()
  await query.click()
  await resubmit.waitFor()
  const held = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await page.route(
    '**/commands',
    async (route) => {
      held.resolve()
      await release.promise
      await route.continue()
    },
    { times: 1 },
  )
  await resubmit.click()
  await held.promise
  await server.close()
  await page.locator('.offline').waitFor()
  const next = await boot(Number(new URL(server.origin).port))
  try {
    await page.getByLabel('打开链接').fill(next.issue())
    await click(page, '连接')
    await page.locator('.offline').waitFor({ state: 'hidden' })
    const restored = await next.app.sessions.open(session.id)
    await restored.send({ to: branch, text: '新增的一轮第七条' })
    await restored.idle()
    await page.getByText('新增的一轮第七条', { exact: true }).first().waitFor()
    const eight = await restored.history({ current: branch })
    assert.equal(eight.length, 8)
    const denied = page.waitForResponse('**/commands')
    release.resolve()
    assert.equal((await denied).status(), 403)
    await button(page, '重新确认').waitFor()
    assert.match(await page.locator('.toast').innerText(), /原请求.*重新确认/)
    assert.equal(await send.isDisabled(), true)
    await input.press('Enter')
    assert.equal(await resubmit.count(), 0)
    assert.deepEqual(posted, [posted[0], posted[0]])
    assert.equal((await restored.replacements(branch)).length, 0)
    await click(page, '重新确认')
    const dialog = page.getByRole('dialog')
    await dialog.getByText('已选 8 条记录', { exact: true }).waitFor()
    await dialog.getByLabel('结束位置').selectOption({ index: 2 })
    await dialog.getByText('已选 6 条记录', { exact: true }).waitFor()
    await click(page, '确认压缩')
    await page.locator('.entry.replaced-entry').waitFor()
    await restored.idle()
    const current = await restored.history({ current: branch })
    assert.equal(current.length, 3)
    assert.equal(current[0].kind, 'summary')
    assert.deepEqual(
      current.slice(1).map((r) => r.id),
      eight.slice(6).map((r) => r.id),
    )
    assert.equal(posted.length, 3)
    assert.notEqual(posted[2].operationId, posted[0].operationId)
    await click(page, '查看原文')
    const records = dialog.locator('[data-record]')
    await records.first().waitFor()
    assert.deepEqual(
      await records.evaluateAll((els) => els.map((el) => el.getAttribute('data-record'))),
      before.map((r) => r.id),
    )
    assert.equal(await input.inputValue(), '保留的草稿')
  } finally {
    release.resolve()
    await next.close()
  }
})

for (const status of ['完成', '取消'] as const) {
  test('压缩已' + status + '后才收到进行中的查询结果，自动核对并恢复草稿发送', async (t) => {
    const model = Promise.withResolvers<void>(),
      started = Promise.withResolvers<void>()
    const { page, start, query, send, input, tag, lose, session, branch, posted } = await conversation(
      t,
      async () => {
        started.resolve()
        await model.promise
        return frames('摘要正文')
      },
    )
    const held = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>()
    let reads = 0
    page.on('request', (r) => {
      if (r.url().includes('/operations/')) reads++
    })
    try {
      await lose(true)
      await start()
      await query.waitFor()
      await started.promise
      await page.route(
        '**/operations/*',
        async (route) => {
          const response = await route.fetch()
          assert.equal((await response.json()).phase, 'running')
          held.resolve()
          await release.promise
          await route.fulfill({ response })
        },
        { times: 1 },
      )
      await query.click()
      await held.promise
      const cancel = button(page, '取消操作')
      await cancel.waitFor()
      if (status === '完成') {
        model.resolve()
        await page.locator('.entry.replaced-entry').waitFor()
      } else await cancel.click()
      await cancel.waitFor({ state: 'hidden' })
      // Don't release the generator until cancellation has actually committed.
      const operation = await session.operation(posted[0].operationId)
      assert.equal(operation?.phase, status === '完成' ? 'done' : 'cancelled')
      model.resolve()
      await session.idle()
      release.resolve()
      await tag.waitFor({ state: 'hidden' })
      await page
        .locator('.toast')
        .filter({ hasText: status === '完成' ? '原文可从替换历史查看' : '已取消压缩' })
        .waitFor()
      assert.equal(await page.locator('.compress-row').count(), 0)
      assert.equal(await send.isEnabled(), true)
      assert.equal(await input.inputValue(), '保留的草稿')
      assert.equal((await session.history({ current: branch })).length, status === '完成' ? 1 : 6)
      assert.equal(posted.filter((p) => p.body.kind === 'replace').length, 1)
      // Initial failed lookup, manual lookup and a single read of the final result.
      assert.equal(reads, 3)
      await send.click()
      await page.locator('.entry').getByText('保留的草稿', { exact: true }).waitFor()
    } finally {
      model.resolve()
      release.resolve()
    }
  })
}

test('压缩已受理后生成失败，提示与重试入口一致', async (t) => {
  const model = Promise.withResolvers<void>()
  const { page, start, tag, session, branch, before } = await conversation(t, async () => {
    await model.promise
    return rejected()
  })
  try {
    await start()
    await tag.waitFor({ state: 'hidden' })
    await button(page, '取消操作').waitFor()
    model.resolve()
    await button(page, '重试').waitFor()
    const notice = await page.locator('.toast').innerText()
    assert.doesNotMatch(notice, /正在生成|原文可从/)
    assert.match(notice, /压缩失败/)
    assert.deepEqual(await session.history({ current: branch }), before)
  } finally {
    model.resolve()
  }
})

test('另一窗口主动重试成功后，本窗口不再显示上次失败', async (t) => {
  let attempts = 0
  const { page, window, start, query, session, branch, lose } = await conversation(t, async () =>
    ++attempts === 1 ? rejected() : frames('重试成功'),
  )
  const other = await window()
  await lose(true)
  await start()
  await button(other, '重试').waitFor()
  await query.click()
  await page.locator('.toast').filter({ hasText: '压缩失败' }).waitFor()
  await click(other, '重试')
  await page.locator('.entry.replaced-entry').waitFor()
  assert.equal(attempts, 2)
  assert.equal((await session.replacements(branch)).length, 1)
  assert.doesNotMatch((await page.locator('.toast').allInnerTexts()).join(''), /压缩失败|正在生成/)
})
