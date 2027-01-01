import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, branchHeading, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

async function settle(session: { idle: () => Promise<void> }) {
  await session.idle()
}

type SummaryMaterial = {
  selection: string[]
  focus?: string
  purpose?: string
  records: { record: string; text: string }[]
}

function materials(packets: { tools?: unknown[]; messages: { content: string }[] }[]) {
  return packets
    .filter((p) => !p.tools?.length)
    .map((p) => JSON.parse(p.messages.at(-1)?.content ?? '{}') as SummaryMaterial)
}

for (const action of ['压缩', '自定义压缩', '主动省略', '按原范围重新提交', '确认前增长']) {
  test(`${action}只包含确认时选中段内已有的记录`, async (t) => {
    const started = Promise.withResolvers<void>(),
      reply = Promise.withResolvers<void>()
    const sent = Promise.withResolvers<void>(),
      accept = Promise.withResolvers<void>()
    const { app, window, provider } = await bench(t, async (packet, index) => {
      if (!index) {
        started.resolve()
        await reply.promise
      }
      return frames(packet.tools ? '刚到的回答' : '选区摘要')
    })
    const session = await app.sessions.create({ name: '边界测试' }),
      to = session.initialBranchId
    await session.send({ to, text: '第一个问题' })
    await started.promise
    const page = await window()
    const retry = action === '按原范围重新提交'
    const before = action === '确认前增长'
    const command = retry || action === '压缩' ? '压缩' : '自定义压缩'
    if (retry) await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
    await page.route(
      '**/commands',
      async (route) => {
        sent.resolve()
        if (retry) return route.abort()
        await accept.promise
        await route.continue()
      },
      { times: 1 },
    )
    try {
      await page.getByRole('textbox', { name: '消息', exact: true }).fill('/' + command)
      await page.locator('.suggestions').getByText(command, { exact: true }).click()
      await click(page, '发送消息')
      if (command === '自定义压缩') {
        await page.getByText('已选 1 条记录', { exact: true }).waitFor()
        if (before) {
          reply.resolve()
          await session.idle()
          await session.send({ to, text: '不在选区的新段' })
          await session.idle()
          await page.getByText('已选 2 条记录', { exact: true }).waitFor()
        }
        if (action === '主动省略') await click(page, '主动省略')
        await click(page, action === '主动省略' ? '确认省略' : '确认压缩')
      }
      await sent.promise
      if (retry) {
        await click(page, '查询压缩结果')
        await button(page, '按原范围重新提交').waitFor()
      }
      reply.resolve()
      await session.idle()
    } finally {
      reply.resolve()
      accept.resolve()
    }
    if (retry) await click(page, '按原范围重新提交')
    await page.locator('.entry.replaced-entry').waitFor()
    await session.idle()
    const [first, ...rest] = await session.history({ current: to })
    const expected = before ? ['第一个问题', '刚到的回答'] : ['第一个问题']
    const original = await session.read({ range: { originalOf: first.id } })
    assert.deepEqual(
      original.lines?.map((x) => x.text),
      expected,
    )
    assert.deepEqual(
      rest.map((x) => x.text),
      before ? ['不在选区的新段', '刚到的回答'] : ['刚到的回答'],
    )
    assert.equal(first.kind, action === '主动省略' ? 'omit' : 'summary')
    if (first.kind === 'summary')
      assert.equal(materials(provider.packets)[0].selection.length, expected.length)
  })
}

test('压缩命令选中只保留可移除标签，再次发送一次摘要压缩全部对话并核对原文', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '压缩命令' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  assert.equal(before.length, 6)
  assert.equal(new Set(before.map((r) => r.segment)).size, 3)
  const base = provider.packets.length
  const page = await window()

  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('/')
  const menu = page.locator('.suggestions')
  await menu.getByText('自定义压缩', { exact: true }).waitFor()
  const top = await menu.locator('.option').allTextContents()
  assert.match(top[0], /压缩.*发送后直接压缩全部对话/)
  assert.match(top[1], /自定义压缩.*发送后弹窗选择范围和方式/)
  await input.press('Escape')

  await page.setViewportSize({ width: 360, height: 760 })
  await button(page, '添加引用、命令或技能').click()
  const search = page.getByRole('textbox', { name: '筛选候选项' })
  await search.fill('压缩')
  await menu.getByText('自定义压缩', { exact: true }).waitFor()
  const options = menu.locator('.option')
  assert.equal(await options.count(), 2)
  assert.match(await options.nth(0).innerText(), /压缩[\s\S]*发送后直接压缩全部对话/)
  assert.match(await options.nth(1).innerText(), /自定义压缩[\s\S]*发送后弹窗选择范围和方式/)
  assert.equal(await options.nth(0).isVisible(), true)
  assert.equal(await options.nth(1).isVisible(), true)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 900 })

  await input.fill('保留的草稿 /压缩')
  await menu.getByText('压缩', { exact: true }).waitFor()
  await input.press('Enter')
  const tag = page.locator('.compose .chips .command-tag')
  await tag.waitFor()
  assert.match(await tag.innerText(), /压缩[\s\S]*发送后直接压缩全部对话/)
  assert.equal(await input.inputValue(), '保留的草稿 ')
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)

  await input.press('Enter')
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base + 1)
  const [material] = materials(provider.packets.slice(base))
  assert.deepEqual(
    material.selection,
    before.map((r) => r.id),
  )
  assert.deepEqual(
    material.records.map((r) => r.record),
    before.map((r) => r.id),
  )
  const after = await session.history({ current: a })
  assert.equal(after.length, 1)
  assert.equal(after[0].kind, 'summary')
  assert.equal((await session.replacements(a)).length, 1)
  assert.equal(await input.inputValue(), '保留的草稿 ')
  assert.equal(await tag.count(), 0)

  const dialog = page.getByRole('dialog')
  await page.locator('.entry.replaced-entry').getByRole('button', { name: '查看原文' }).click()
  await dialog.getByRole('heading', { name: '选区原文' }).waitFor()
  await dialog.locator('[data-record]').first().waitFor()
  const shown = await dialog
    .locator('[data-record]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-record')))
  assert.deepEqual(
    shown,
    before.map((r) => r.id),
  )
  await page.keyboard.press('Escape')
})

test('自定义压缩每次默认全选，取消和关闭不提交，局部选区可改方式与摘要重点', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '自定义压缩' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const segments = before.map((r) => r.segment).filter((id, i, rows) => i === 0 || id !== rows[i - 1])
  assert.equal(segments.length, 3)
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const dialog = page.getByRole('dialog')
  const menu = page.locator('.suggestions')

  async function openWithPlus() {
    await button(page, '添加引用、命令或技能').click()
    const search = page.getByRole('textbox', { name: '筛选候选项' })
    await search.fill('压缩')
    await menu.getByText('自定义压缩', { exact: true }).click()
    await page.locator('.compose .chips .command-tag').waitFor()
    await button(page, '发送消息').click()
    await dialog.getByRole('heading', { name: '压缩上下文' }).waitFor()
  }
  async function openWithSlash() {
    await input.fill('保留的草稿 /自定义压缩')
    await menu.getByText('自定义压缩', { exact: true }).waitFor()
    await input.press('Enter')
    await page.locator('.compose .chips .command-tag').waitFor()
    await input.press('Enter')
    await dialog.getByRole('heading', { name: '压缩上下文' }).waitFor()
  }
  async function expectWholeRange() {
    const first = dialog.getByLabel('开始位置')
    const last = dialog.getByLabel('结束位置')
    await first.waitFor()
    assert.equal(await first.inputValue(), segments[0])
    assert.equal(await last.inputValue(), segments.at(-1))
    await dialog.getByText('已选 6 条记录', { exact: true }).waitFor()
  }

  await input.fill('保留的草稿')
  await openWithPlus()
  assert.equal(await input.inputValue(), '保留的草稿')
  await expectWholeRange()
  await click(page, '主动省略')
  assert.equal(await dialog.getByLabel('摘要重点（可选）').count(), 0)
  await click(page, '摘要压缩')
  await dialog.getByLabel('摘要重点（可选）').waitFor()
  await expectWholeRange()
  assert.equal(provider.packets.length, base)
  assert.equal((await session.history({ current: a })).length, 6)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.compose .chips .command-tag').count(), 0)
  assert.equal(await input.inputValue(), '保留的草稿')
  assert.equal(provider.packets.length, base)
  assert.equal((await session.history({ current: a })).length, 6)

  await openWithSlash()
  await expectWholeRange()
  const first = dialog.getByLabel('开始位置')
  const last = dialog.getByLabel('结束位置')
  await first.selectOption(segments[1])
  await last.selectOption(segments[1])
  await dialog.getByText('已选 2 条记录', { exact: true }).waitFor()
  await click(page, '取消')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(provider.packets.length, base)
  assert.equal((await session.history({ current: a })).length, 6)

  await openWithSlash()
  await expectWholeRange()
  const first2 = dialog.getByLabel('开始位置')
  const last2 = dialog.getByLabel('结束位置')
  await first2.selectOption(segments[1])
  await last2.selectOption(segments[1])
  await dialog.getByLabel('摘要重点（可选）').fill('保留错误码')
  await click(page, '确认压缩')
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal(provider.packets.length, base + 1)
  const [material] = materials(provider.packets.slice(base))
  assert.deepEqual(
    material.selection,
    before.slice(2, 4).map((r) => r.id),
  )
  assert.equal(material.focus, '保留错误码')
  const after = await session.history({ current: a })
  assert.equal(after.length, 5)
  assert.equal(after[2].kind, 'summary')
  assert.equal((await session.replacements(a)).length, 1)

  await page.locator('.entry.replaced-entry').getByRole('button', { name: '查看原文' }).click()
  await dialog.getByRole('heading', { name: '选区原文' }).waitFor()
  await dialog.locator('[data-record]').first().waitFor()
  const shown = await dialog
    .locator('[data-record]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-record')))
  assert.deepEqual(
    shown,
    before.slice(2, 4).map((r) => r.id),
  )
  await page.keyboard.press('Escape')
})

test('空分支不进入压缩命令，切换分支保留待发送标签且不自动执行', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '分支命令' })
  const a = session.initialBranchId
  for (const text of ['保留在起始分支', '第二轮']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  await session.fork({ from: { start: a }, name: '空分支' })
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('草稿 /自定义压缩')
  await page.locator('.suggestions').getByText('自定义压缩', { exact: true }).waitFor()
  await input.press('Enter')
  const tag = page.locator('.compose .chips .command-tag')
  await tag.waitFor()
  assert.match(await tag.innerText(), /自定义压缩/)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)

  await click(page, '空分支')
  await branchHeading(page, '空分支').waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(await tag.count(), 0)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)

  await button(page, '添加引用、命令或技能').click()
  await page.getByRole('textbox', { name: '筛选候选项' }).fill('压缩')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await page.getByText('当前分支还没有可选内容，请先发送消息。').waitFor()
  assert.equal(await tag.count(), 0)
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)
  assert.equal(
    (
      await session.history({
        current: (await session.snapshot()).branches.find((b) => b.name === '空分支')?.id ?? '',
      })
    ).length,
    0,
  )
  await page.keyboard.press('Escape')

  await click(page, '起始分支')
  await branchHeading(page, '起始分支').waitFor()
  assert.equal(await input.inputValue(), '草稿 ')
  await tag.waitFor()
  assert.match(await tag.innerText(), /自定义压缩[\s\S]*发送后弹窗选择范围和方式/)
  await page.getByRole('button', { name: '移除命令 自定义压缩' }).click()
  assert.equal(await tag.count(), 0)
  assert.equal(await input.inputValue(), '草稿 ')
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.equal(provider.packets.length, base)
})

test('压缩命令跨历史分页覆盖当前分支全部上下文', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '分页全选' })
  const a = session.initialBranchId
  for (let i = 0; i < 41; i++) {
    await session.send({ to: a, text: '第 ' + i + ' 段内容' })
    await session.idle()
  }
  const before = await session.history({ current: a })
  assert.equal(before.length, 82)
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill('/压缩')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).waitFor()
  await input.press('Enter')
  await page.locator('.compose .chips .command-tag').waitFor()
  await input.press('Enter')
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal(provider.packets.length, base + 1)
  const [material] = materials(provider.packets.slice(base))
  assert.equal(material.selection.length, 82)
  assert.deepEqual(
    material.selection,
    before.map((r) => r.id),
  )
  const after = await session.history({ current: a })
  assert.equal(after.length, 1)
  assert.equal(after[0].kind, 'summary')
  const original = await session.read({ range: { originalOf: after[0].id } })
  assert.deepEqual(
    (original.lines ?? []).map((r) => r.id),
    before.map((r) => r.id),
  )
})

test('保留草稿双击压缩只提交一次，普通消息未发送，移除标签后仍可正常发送', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '双击压缩' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const bodies: { kind: string }[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) bodies.push(r.postDataJSON().body)
  })
  await input.fill('尚未准备发送的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.dblclick({ delay: 80 })
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.deepEqual(
    bodies.map((b) => b.kind),
    ['replace'],
  )
  assert.equal(await input.inputValue(), '尚未准备发送的草稿')
  assert.equal(await tag.count(), 0)
  assert.equal((await session.replacements(a)).length, 1)
  assert.deepEqual(
    materials(provider.packets).map((m) => m.selection),
    [before.map((r) => r.id)],
  )
  const compressed = await session.history({ current: a })
  assert.equal(compressed.length, 1)
  assert.equal(compressed[0].kind, 'summary')

  await input.fill('移除标签后的普通消息')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await click(page, '移除命令 压缩')
  assert.equal(await tag.count(), 0)
  const sent = page.waitForResponse(
    (r) => r.url().endsWith('/commands') && r.request().postDataJSON().body?.kind === 'send',
  )
  await send.click()
  await sent
  await settle(session)
  assert.deepEqual(
    bodies.map((b) => b.kind),
    ['replace', 'send'],
  )
  assert.equal(
    (await session.history({ current: a })).filter((r) => r.kind === 'message').at(-1)?.text,
    '移除标签后的普通消息',
  )
})

test('压缩回执迟到时切页返回不重复提交，受理后重新选择命令可以再次压缩', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '切页压缩' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const bodies: { body: { kind: string; branch: string }; operationId: string }[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) bodies.push(r.postDataJSON())
  })
  const gate = Promise.withResolvers<void>()
  await page.route(
    '**/commands',
    async (route) => {
      const response = await route.fetch()
      await gate.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await input.fill('保留的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.click()
  await page.locator('.entry.replaced-entry').waitFor()
  assert.equal((await session.history({ current: a })).length, 1)
  await click(page, '上下文')
  await page.locator('.context-view').waitFor()
  await click(page, '对话')
  await page.locator('.entry.replaced-entry').waitFor()
  assert.equal(await tag.count(), 1)
  assert.equal(await send.isDisabled(), true)
  gate.resolve()
  await tag.waitFor({ state: 'hidden' })
  await page.locator('.toast').filter({ hasText: '已提交摘要压缩' }).waitFor()
  await settle(session)
  assert.equal(new Set(bodies.map((b) => b.operationId)).size, 1)
  assert.deepEqual(
    bodies.map((b) => b.body.kind),
    ['replace'],
  )
  assert.equal((await session.replacements(a)).length, 1)
  assert.deepEqual(
    materials(provider.packets.slice(base)).map((m) => m.selection),
    [before.map((r) => r.id)],
  )

  const second = page.waitForResponse(
    (r) => r.url().endsWith('/commands') && r.request().postDataJSON().body?.kind === 'replace',
  )
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.click()
  assert.equal((await second).status(), 202)
  await settle(session)
  await page.locator('.timeline .entry[aria-label="压缩摘要"]').waitFor()
  assert.equal((await session.replacements(a)).length, 2)
  assert.equal(materials(provider.packets).length, 2)
  assert.equal(materials(provider.packets)[1].selection.length, 1)
  assert.deepEqual(
    bodies.map((b) => b.body.kind),
    ['replace', 'replace'],
  )
})

test('压缩回执与首次核对都丢失时保留待核对命令，核对原操作后只清理原命令', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '核对压缩' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const keys: string[] = []
  let checks = 0
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) keys.push(r.postDataJSON().operationId)
  })
  await page.route(
    '**/commands',
    async (route) => {
      await route.fetch()
      await route.abort()
    },
    { times: 1 },
  )
  await page.route(
    '**/operations/*',
    async (route) => {
      checks++
      await route.abort()
    },
    { times: 1 },
  )
  await input.fill('保留的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.click()
  await page.locator('.toast').filter({ hasText: '连接中断' }).waitFor()
  await page.locator('.entry.replaced-entry').waitFor()
  assert.equal(checks, 1)
  assert.equal(keys.length, 1)
  assert.equal(await tag.count(), 1)
  assert.equal(await send.isDisabled(), true)
  await button(page, '查询压缩结果').waitFor()
  await click(page, '查询压缩结果')
  await tag.waitFor({ state: 'hidden' })
  await page.locator('.toast').filter({ hasText: '已提交摘要压缩' }).waitFor()
  await settle(session)
  assert.equal(keys.length, 1)
  assert.equal((await session.replacements(a)).length, 1)
  assert.deepEqual(
    materials(provider.packets).map((m) => m.selection),
    [before.map((r) => r.id)],
  )
  assert.equal(await input.inputValue(), '保留的草稿')
})

test('迟到回执保留分支新草稿与新选命令，普通发送失败不覆盖刚选的压缩标签', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '迟到回执' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const b = (
    await session.fork({ from: { source: before[0].source, record: before[3].id }, name: '对照分支' })
  ).branchId
  const shared = await session.history({ current: b })
  assert.equal(shared.length, 4)
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const gate = Promise.withResolvers<void>(),
    fetched = Promise.withResolvers<void>()
  await page.route(
    '**/commands',
    async (route) => {
      const response = await route.fetch()
      fetched.resolve()
      await gate.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await input.fill('甲分支草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.click()
  await fetched.promise
  await click(page, '对照分支')
  await branchHeading(page, '对照分支').waitFor()
  await input.fill('乙分支草稿')
  await click(page, '起始分支')
  await branchHeading(page, '起始分支').waitFor()
  await input.fill('甲分支重返后新写的内容')
  gate.resolve()
  await tag.waitFor({ state: 'hidden' })
  await page.locator('.toast').filter({ hasText: '已提交摘要压缩' }).waitFor()
  await settle(session)
  assert.equal(await input.inputValue(), '甲分支重返后新写的内容')
  await click(page, '对照分支')
  assert.equal(await input.inputValue(), '乙分支草稿')
  assert.deepEqual(
    (await session.history({ current: b })).map((r) => r.id),
    shared.map((r) => r.id),
  )
  assert.equal(await page.locator('.toast').count(), 0)

  const gate2 = Promise.withResolvers<void>(),
    fetched2 = Promise.withResolvers<void>(),
    fulfilled2 = Promise.withResolvers<void>()
  await page.route(
    '**/commands',
    async (route) => {
      const response = await route.fetch()
      fetched2.resolve()
      await gate2.promise
      await route.fulfill({ response })
      fulfilled2.resolve()
    },
    { times: 1 },
  )
  await click(page, '起始分支')
  await click(page, '关闭提示')
  await input.fill('新草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.click()
  await fetched2.promise
  await input.fill('收到回执前的新草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('自定义压缩', { exact: true }).click()
  assert.match(await tag.innerText(), /自定义压缩/)
  gate2.resolve()
  await fulfilled2.promise
  await page.locator('.toast').filter({ hasText: '已提交摘要压缩' }).waitFor()
  await settle(session)
  assert.equal(await input.inputValue(), '收到回执前的新草稿')
  assert.equal(await button(page, '移除命令 自定义压缩').count(), 1)

  await page.getByRole('button', { name: '移除命令 自定义压缩' }).click()
  await input.fill('应由用户决定是否重送的普通消息')
  const seen = Promise.withResolvers<void>(),
    hold = Promise.withResolvers<void>()
  await page.route(
    '**/commands',
    async (route) => {
      seen.resolve()
      await hold.promise
      await route.fulfill({ status: 409, json: { code: 'model_changed' } })
    },
    { times: 1 },
  )
  await send.click()
  await seen.promise
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  assert.equal(await input.inputValue(), '')
  hold.resolve()
  await page.locator('.toast').filter({ hasText: '消息未发送' }).waitFor()
  assert.equal(await tag.count(), 1)
  assert.equal(await input.inputValue(), '')
})

test('自定义压缩只改结束位置保留首段，只改开始位置保留末段', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '单端范围' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const segments = before.map((r) => r.segment).filter((id, i, rows) => i === 0 || id !== rows[i - 1])
  assert.equal(segments.length, 3)
  assert.equal(before.length, 6)
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const dialog = page.getByRole('dialog')
  const open = async () => {
    await input.fill('保留的草稿 /自定义压缩')
    await page.locator('.suggestions').getByText('自定义压缩', { exact: true }).waitFor()
    await input.press('Enter')
    await page.locator('.compose .chips .command-tag').waitFor()
    await input.press('Enter')
    await dialog.getByRole('heading', { name: '压缩上下文' }).waitFor()
    await dialog.getByText('已选 6 条记录', { exact: true }).waitFor()
  }
  await open()
  await dialog.getByLabel('开始位置').selectOption(segments[1])
  await dialog.getByText('已选 4 条记录', { exact: true }).waitFor()
  assert.equal(await dialog.getByLabel('结束位置').inputValue(), segments[2])
  await click(page, '取消')
  await dialog.waitFor({ state: 'hidden' })

  await open()
  await dialog.getByLabel('结束位置').selectOption(segments[1])
  await dialog.getByText('已选 4 条记录', { exact: true }).waitFor()
  assert.equal(await dialog.getByLabel('开始位置').inputValue(), segments[0])
  await click(page, '确认压缩')
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  const expected = before.slice(0, 4).map((r) => r.id)
  assert.deepEqual(materials(provider.packets).at(-1)?.selection, expected)
  await page.locator('.entry.replaced-entry').getByRole('button', { name: '查看原文' }).click()
  await dialog.locator('[data-record]').first().waitFor()
  const shown = await dialog
    .locator('[data-record]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-record')))
  assert.deepEqual(shown, expected)
  await page.keyboard.press('Escape')
})

test('未受理时查询只读不补发，明确按原范围重新提交才复用原操作执行一次，暂不提交可放弃', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '查询只读' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const tag = page.locator('.compose .chips .command-tag')
  const send = button(page, '发送消息')
  const posted: { operationId: string; body: unknown }[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted.push(r.postDataJSON())
  })
  const pick = async () => {
    await click(page, '添加引用、命令或技能')
    await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
    await tag.waitFor()
  }
  const row = page.locator('.queue-row').filter({ hasText: '压缩' })

  // 首次提交未抵达服务，回执和自动查询都丢失。
  await page.route('**/commands', (r) => r.abort(), { times: 1 })
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('保留的草稿')
  await pick()
  await send.click()
  await page.locator('.toast').filter({ hasText: '连接中断' }).waitFor()
  await button(page, '查询压缩结果').waitFor()
  assert.equal(posted.length, 1)
  assert.equal(await tag.count(), 1)
  assert.equal(await send.isDisabled(), true)
  assert.match(await tag.innerText(), /压缩结果待确认/)
  assert.equal((await session.history({ current: a })).length, 6)
  assert.equal(provider.packets.length, base)

  // 查询只读：真实 404 只提示未查到，不产生第二次提交。
  await click(page, '查询压缩结果')
  await row.filter({ hasText: '未查到这次压缩，原对话未变' }).waitFor()
  await button(page, '按原范围重新提交').waitFor()
  await button(page, '暂不提交').waitFor()
  assert.equal(posted.length, 1)
  assert.equal(provider.packets.length, base)
  assert.equal((await session.history({ current: a })).length, 6)

  // 用户明确选择后才复用原操作 ID 与原请求。
  await click(page, '按原范围重新提交')
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal(posted.length, 2)
  assert.deepEqual(posted[1], posted[0])
  assert.equal((await session.replacements(a)).length, 1)
  assert.deepEqual(
    materials(provider.packets.slice(base)).map((m) => m.selection),
    [before.map((r) => r.id)],
  )
  assert.equal(await tag.count(), 0)
  assert.equal(await input.inputValue(), '保留的草稿')
  await page.locator('.entry.replaced-entry').getByRole('button', { name: '查看原文' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('heading', { name: '选区原文' }).waitFor()
  await dialog.locator('[data-record]').first().waitFor()
  const shown = await dialog
    .locator('[data-record]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-record')))
  assert.deepEqual(
    shown,
    before.map((r) => r.id),
  )
  await page.keyboard.press('Escape')

  // 暂不提交：只放弃待查记录和命令标签，保留草稿，不产生任何新请求。
  await page.route('**/commands', (r) => r.abort(), { times: 1 })
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('放弃后保留的草稿')
  await pick()
  await send.click()
  await button(page, '查询压缩结果').waitFor()
  assert.equal(posted.length, 3)
  await click(page, '查询压缩结果')
  await button(page, '暂不提交').waitFor()
  await click(page, '暂不提交')
  await row.waitFor({ state: 'hidden' })
  assert.equal(await tag.count(), 0)
  assert.equal(await input.inputValue(), '放弃后保留的草稿')
  assert.equal(posted.length, 3)
})

test('服务重启后查询未受理不补发，重新确认后才可提交', async (t) => {
  const { app, window, server, boot, provider } = await bench(t)
  const session = await app.sessions.create({ name: '重启核对' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const tag = page.locator('.compose .chips .command-tag')
  let posted = 0
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted++
  })
  await page.route('**/commands', (r) => r.abort(), { times: 1 })
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('重启前保留的新输入')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await button(page, '发送消息').click()
  await button(page, '查询压缩结果').waitFor()
  assert.equal(posted, 1)

  await server.close()
  await page.locator('.offline').waitFor()
  const restarted = await boot(Number(new URL(server.origin).port))
  try {
    await page.getByLabel('打开链接').fill(restarted.issue())
    await click(page, '连接')
    const restored = await restarted.app.sessions.open(session.id)
    await button(page, '查询压缩结果').waitFor()
    await page.locator('[data-record]').first().waitFor()
    assert.equal(await input.inputValue(), '重启前保留的新输入')
    assert.equal(await tag.count(), 1)

    // 重启后的只读查询返回 404：跨实例未受理，不自动补发也不换新 ID。
    await click(page, '查询压缩结果')
    const row = page.locator('.queue-row').filter({ hasText: '服务已重启' })
    await row.waitFor()
    await button(page, '重新确认').waitFor()
    await button(page, '暂不提交').waitFor()
    assert.equal(posted, 1)
    await restored.idle()
    assert.equal(provider.packets.length, base)
    assert.equal((await restored.replacements(a)).length, 0)
    assert.deepEqual(
      (await restored.history({ current: a })).map((r) => r.id),
      before.map((r) => r.id),
    )

    // 用户重新确认后，才按当前选区新建请求并压缩全部 6 条。
    await click(page, '重新确认')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('heading', { name: '压缩上下文' }).waitFor()
    await dialog.getByText('已选 6 条记录', { exact: true }).waitFor()
    await click(page, '确认压缩')
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.entry.replaced-entry').waitFor()
    await restored.idle()
    assert.equal(posted, 2)
    assert.deepEqual(
      materials(provider.packets.slice(base)).map((m) => m.selection),
      [before.map((r) => r.id)],
    )
    assert.equal((await restored.replacements(a)).length, 1)
    assert.equal(await input.inputValue(), '重启前保留的新输入')
  } finally {
    await restarted.close()
  }
})

test('自定义压缩回执不明时重复确认只登记一次、替换一次，后续消息不被阻塞', async (t) => {
  const gate = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  const { app, window, provider } = await bench(t, async (p) => {
    if (p.tools?.length) return frames('普通回复')
    started.resolve()
    await gate.promise
    return frames('仅此次压缩生成的摘要')
  })
  const session = await app.sessions.create({ name: '单次登记' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const dialog = page.getByRole('dialog')
  const posted: { operationId: string; body: unknown }[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted.push(r.postDataJSON())
  })
  await input.fill('保留的合成草稿 /自定义压缩')
  await page.locator('.suggestions').getByText('自定义压缩', { exact: true }).waitFor()
  await input.press('Enter')
  await page.locator('.compose .chips .command-tag').waitFor()
  await input.press('Enter')
  await dialog.getByRole('heading', { name: '压缩上下文' }).waitFor()
  await dialog.getByText('已选 6 条记录', { exact: true }).waitFor()
  await dialog.getByLabel('摘要重点（可选）').fill('仅保留方案')
  await page.route(
    '**/commands',
    async (r) => {
      await r.fetch()
      await r.abort()
    },
    { times: 1 },
  )
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  try {
    await click(page, '确认压缩')
    await started.promise
    await dialog.getByRole('alert').filter({ hasText: '连接中断' }).waitFor()
    assert.equal(posted.length, 1)
    // 回执不明时再次确认：复用同一操作 ID 和同一请求体，服务端只登记一次。
    await click(page, '确认压缩')
    await dialog.waitFor({ state: 'hidden' })
  } finally {
    gate.resolve()
  }
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal(posted.length, 2)
  assert.deepEqual(posted[1], posted[0])
  assert.equal(new Set(posted.map((x) => x.operationId)).size, 1)
  assert.equal((await session.replacements(a)).length, 1)
  assert.equal((await session.history({ current: a })).length, 1)
  assert.equal(provider.packets.filter((p) => !p.tools?.length).length, 1)
  const [material] = materials(provider.packets)
  assert.deepEqual(
    material.selection,
    before.map((r) => r.id),
  )
  assert.equal(material.focus, '仅保留方案')
  assert.equal(await input.inputValue(), '保留的合成草稿 ')
  const work = (await session.snapshot()).branches.find((x) => x.id === a)?.work ?? []
  assert.deepEqual(work, [])

  // 没有遗留任务，后续普通消息可以直接写入。
  await input.fill('后续新消息')
  const sent = page.waitForResponse(
    (r) => r.url().endsWith('/commands') && r.request().postDataJSON().body?.kind === 'send',
  )
  await input.press('Enter')
  assert.equal((await sent).ok(), true)
  await settle(session)
  assert.equal(
    (await session.history({ current: a })).filter((r) => r.kind === 'message').at(-1)?.text,
    '后续新消息',
  )
})

test('前次操作待核对时另选命令读取失败、切页和切换分支都不丢失旧查询入口与新标签', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '保留入口' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const b = (
    await session.fork({ from: { source: before[0].source, record: before[3].id }, name: '对照分支' })
  ).branchId
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const tag = page.locator('.compose .chips .command-tag')
  const send = button(page, '发送消息')
  let posted = 0
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted++
  })
  await page.route('**/commands', (r) => r.abort(), { times: 1 })
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('保留的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.click()
  await button(page, '查询压缩结果').waitFor()
  assert.equal(posted, 1)

  // 另选同名新命令后读取选区失败：旧查询入口与新标签都保留。
  await input.fill('新命令旁更新的草稿')
  await page.getByRole('button', { name: '移除命令 压缩' }).click()
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await page.route(
    '**/read',
    async (r) => {
      if (r.request().postDataJSON().kind === 'segments') return r.abort()
      return r.continue()
    },
    { times: 1 },
  )
  await send.click()
  await page.locator('.toast').filter({ hasText: '连接中断' }).waitFor()
  assert.equal(posted, 1)
  assert.equal(await button(page, '查询压缩结果').count(), 1)
  assert.equal(await tag.count(), 1)
  assert.equal(await input.inputValue(), '新命令旁更新的草稿')
  assert.equal(provider.packets.length, base)

  await click(page, '对照分支')
  await branchHeading(page, '对照分支').waitFor()
  assert.equal(await button(page, '查询压缩结果').count(), 0)
  await click(page, '起始分支')
  await branchHeading(page, '起始分支').waitFor()
  assert.equal(await button(page, '查询压缩结果').count(), 1)
  assert.equal(await tag.count(), 1)
  assert.equal(await input.inputValue(), '新命令旁更新的草稿')
  assert.equal(posted, 1)
  assert.equal(provider.packets.length, base)
  await session.idle()
  assert.equal((await session.history({ current: b })).length, 4)
})

test('查询结果按实际阶段提示，只有替换成功才提示查看原文，窄屏说明可换行完整可读', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '阶段提示' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const tag = page.locator('.compose .chips .command-tag')
  const send = button(page, '发送消息')
  const keys: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) keys.push(r.postDataJSON().operationId)
  })
  const loseReceipt = async () => {
    await page.route('**/commands', (r) => r.abort(), { times: 1 })
    await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
    await input.fill('保留草稿')
    await click(page, '添加引用、命令或技能')
    await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
    await tag.waitFor()
    await send.click()
    await button(page, '查询压缩结果').waitFor()
    return keys.at(-1)
  }
  const toast = (text: string) => page.locator('.toast').filter({ hasText: text }).waitFor()

  // 已取消：只有取消提示，不引导查看原文，原对话不变。
  const cancelled = await loseReceipt()
  await page.route('**/operations/*', (r) =>
    r.fulfill({ json: { operationId: cancelled, phase: 'cancelled' } }),
  )
  await click(page, '查询压缩结果')
  await toast('已取消压缩')
  await tag.waitFor({ state: 'hidden' })
  assert.equal((await session.history({ current: a })).length, 6)
  assert.equal((await page.locator('.toast').innerText()).includes('原文'), false)
  await page.unroute('**/operations/*')

  // 失败：提示压缩失败和原因，原对话不变，可重新选择命令。
  const failed = await loseReceipt()
  await page.route('**/operations/*', (r) =>
    r.fulfill({ json: { operationId: failed, phase: 'failed', error: 'provider_failed' } }),
  )
  await click(page, '查询压缩结果')
  await toast('压缩失败，原对话未变')
  await tag.waitFor({ state: 'hidden' })
  assert.equal((await page.locator('.toast').innerText()).includes('原文'), false)
  assert.deepEqual(
    (await session.history({ current: a })).map((r) => r.id),
    before.map((r) => r.id),
  )
  await page.unroute('**/operations/*')

  // 进行中：只提示正在生成和重新查询，不提示查看原文。
  const running = await loseReceipt()
  await page.route('**/operations/*', (r) =>
    r.fulfill({ json: { operationId: running, phase: 'running' } }),
  )
  await click(page, '查询压缩结果')
  const row = page.locator('.queue-row').filter({ hasText: '正在生成摘要' })
  await row.waitFor()
  await button(page, '重新查询').waitFor()
  assert.equal(await tag.count(), 1)
  assert.equal((await page.locator('.toast').innerText()).includes('原文'), false)

  // 窄屏：说明完整换行，不截断，按钮可点。
  await page.setViewportSize({ width: 360, height: 760 })
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await click(page, '重新查询')
  const problem = page.locator('.queue-row').filter({ hasText: '暂时查不到压缩结果' })
  await problem.waitFor()
  await button(page, '重新查询').waitFor()
  const clipped = await problem.locator('.compress-note').evaluate((el) => {
    const box = el.getBoundingClientRect()
    return el.scrollWidth > el.clientWidth + 1 || box.right > document.documentElement.clientWidth
  })
  assert.equal(clipped, false)
  const visible = await problem.locator('.compress-note').innerText()
  assert.match(visible, /连接中断/)
  await page.setViewportSize({ width: 1440, height: 900 })

  // 完成：此时才提示可以查看原文，并只清理对应命令。
  await page.unroute('**/operations/*')
  await page.route('**/operations/*', (r) =>
    r.fulfill({ json: { operationId: running, phase: 'done' } }),
  )
  await click(page, '重新查询')
  await toast('已提交摘要压缩')
  await tag.waitFor({ state: 'hidden' })
  assert.match(await page.locator('.toast').innerText(), /原文可从替换历史查看/)
  await page.unroute('**/operations/*')
})

for (const width of [320, 360, 390]) {
  test(`窄屏 ${width} 待查提示和重新提交按钮完整可读，触屏明确补发只执行一次`, async (t) => {
    const { app, window, provider, server } = await bench(t)
    const session = await app.sessions.create({ name: '窄屏待查' })
    const a = session.initialBranchId
    for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
      await session.send({ to: a, text })
      await session.idle()
    }
    const before = await session.history({ current: a })
    const base = provider.packets.length
    const init = await window()
    const browser = init.context().browser()
    assert.ok(browser)
    const context = await browser.newContext({
      viewport: { width, height: 760 },
      isMobile: true,
      hasTouch: true,
      locale: 'zh-CN',
    })
    const page = await window(width, server.issue(), context)
    await init.close()
    const input = page.getByRole('textbox', { name: '消息', exact: true })
    const tag = page.locator('.compose .chips .command-tag')
    const row = page.locator('.queue-row.compress-row')
    const posted: string[] = []
    page.on('request', (r) => {
      if (r.url().endsWith('/commands')) posted.push(r.postDataJSON().operationId)
    })
    const fit = (locator: ReturnType<typeof page.locator>) =>
      locator.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const center = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        return {
          inView:
            r.left >= 0 &&
            r.right <= document.documentElement.clientWidth &&
            r.top >= 0 &&
            r.bottom <= document.documentElement.clientHeight,
          clipped: el.scrollWidth > el.clientWidth + 1,
          hit: el.contains(center),
        }
      })
    await page.route('**/commands', (r) => r.abort(), { times: 1 })
    await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
    await input.fill('窄屏保留的草稿')
    await button(page, '添加引用、命令或技能').tap()
    await page.locator('.suggestions').getByText('压缩', { exact: true }).tap()
    await tag.waitFor()
    await button(page, '发送消息').tap()
    const check = button(page, '查询压缩结果')
    await check.waitFor()
    assert.match(await tag.innerText(), /压缩结果待确认/)
    assert.deepEqual(await fit(check), { inView: true, clipped: false, hit: true })
    const note = row.locator('.compress-note')
    assert.equal((await fit(note)).clipped, false)
    assert.equal((await fit(note)).inView, true)
    assert.equal(await input.inputValue(), '窄屏保留的草稿')
    assert.equal(posted.length, 1)

    // 查询只读：显示未查到与两个可选操作，均完整可点。
    await check.tap()
    const resend = button(page, '按原范围重新提交')
    await resend.waitFor()
    const drop = button(page, '暂不提交')
    await drop.waitFor()
    assert.deepEqual(await fit(resend), { inView: true, clipped: false, hit: true })
    assert.deepEqual(await fit(drop), { inView: true, clipped: false, hit: true })
    assert.equal((await fit(note)).clipped, false)
    assert.equal(posted.length, 1)
    assert.equal(provider.packets.length, base)

    // 明确按原范围重新提交：同一操作 ID 只执行一次，选区与实际替换一致。
    await resend.tap()
    await page.locator('.entry.replaced-entry').waitFor()
    await settle(session)
    assert.equal(posted.length, 2)
    assert.equal(posted[0], posted[1])
    assert.equal((await session.replacements(a)).length, 1)
    assert.deepEqual(
      materials(provider.packets.slice(base)).map((m) => m.selection),
      [before.map((r) => r.id)],
    )
    assert.equal(await input.inputValue(), '窄屏保留的草稿')
    await page.locator('.entry.replaced-entry').getByRole('button', { name: '查看原文' }).tap()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('heading', { name: '选区原文' }).waitFor()
    await dialog.locator('[data-record]').first().waitFor()
    const shown = await dialog
      .locator('[data-record]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-record')))
    assert.deepEqual(
      shown,
      before.map((r) => r.id),
    )
    await page.keyboard.press('Escape')
  })
}

test('自定义压缩回执不明后关闭并重开弹窗，以相同内容确认仍复用原操作', async (t) => {
  const gate = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  const { app, window, provider } = await bench(t, async (p) => {
    if (p.tools?.length) return frames('普通回复')
    started.resolve()
    await gate.promise
    return frames('重开后仍只生成一次')
  })
  const session = await app.sessions.create({ name: '重开确认' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const dialog = page.getByRole('dialog')
  const posted: { operationId: string; body: unknown }[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted.push(r.postDataJSON())
  })
  const open = async () => {
    await click(page, '添加引用、命令或技能')
    await page.locator('.suggestions').getByText('自定义压缩', { exact: true }).click()
    await page.locator('.compose .chips .command-tag').waitFor()
    await button(page, '发送消息').click()
    await dialog.getByRole('heading', { name: '压缩上下文' }).waitFor()
    await dialog.getByText('已选 6 条记录', { exact: true }).waitFor()
  }
  await page.route(
    '**/commands',
    async (r) => {
      await r.fetch()
      await r.abort()
    },
    { times: 1 },
  )
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  try {
    await input.fill('保留的草稿')
    await open()
    await click(page, '确认压缩')
    await started.promise
    await dialog.getByRole('alert').filter({ hasText: '连接中断' }).waitFor()
    assert.equal(posted.length, 1)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await button(page, '查询压缩结果').waitFor()

    // 关闭弹窗后重新打开，默认仍为全选；相同内容再次确认沿用原操作 ID。
    await open()
    await click(page, '确认压缩')
    await dialog.waitFor({ state: 'hidden' })
  } finally {
    gate.resolve()
  }
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal(posted.length, 2)
  assert.deepEqual(posted[1], posted[0])
  assert.equal(new Set(posted.map((x) => x.operationId)).size, 1)
  assert.equal((await session.replacements(a)).length, 1)
  assert.equal(provider.packets.filter((p) => !p.tools?.length).length, 1)
  assert.deepEqual(
    materials(provider.packets)[0].selection,
    before.map((r) => r.id),
  )
  assert.equal(await input.inputValue(), '保留的草稿')
})

test('查询按钮原位置双击只查状态，结果操作避开原点击位置', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '查询双击' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const posted: { operationId: string; body: { kind: string } }[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted.push(r.postDataJSON())
  })
  for (const point of ['first', 'center'] as const) {
    await page.route('**/commands', (r) => r.abort(), { times: 1 })
    await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
    await input.fill('保留的草稿')
    await click(page, '添加引用、命令或技能')
    await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
    await tag.waitFor()
    await send.click()
    const check = button(page, '查询压缩结果')
    await check.waitFor()
    const box = await check.boundingBox()
    assert.ok(box)
    const offset = {
      x: point === 'first' ? 12 : Math.floor(box.width / 2),
      y: Math.floor(box.height / 2),
    }
    const at = { x: box.x + offset.x, y: box.y + offset.y }
    const written = posted.length
    await check.dblclick({ position: offset, delay: 70 })
    await page.waitForTimeout(350)
    await button(page, '按原范围重新提交').waitFor()
    assert.equal(await button(page, '暂不提交').count(), 1)
    assert.equal(posted.length, written, '双击查询不应新增提交')
    assert.equal((await session.history({ current: a })).length, before.length)
    assert.equal((await session.replacements(a)).length, 0)
    assert.equal(await input.inputValue(), '保留的草稿')
    const rects = await page.locator('.compress-row button').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      }),
    )
    assert.equal(rects.length, 2)
    for (const r of rects)
      assert.ok(
        at.x < r.left || at.x > r.right || at.y < r.top || at.y > r.bottom,
        '结果操作不得出现在查询按钮的原点击位置',
      )
    await click(page, '暂不提交')
    await page.locator('.compress-row').waitFor({ state: 'hidden' })
  }
  assert.ok(posted.every((p) => p.body.kind === 'replace'))
})

test('窄屏触摸连续点查询只读，不触发重提或放弃', async (t) => {
  const { app, server, window } = await bench(t)
  const session = await app.sessions.create({ name: '触摸查询' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const init = await window()
  const browser = init.context().browser()
  assert.ok(browser)
  const context = await browser.newContext({
    viewport: { width: 320, height: 640 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
  })
  const page = await window(320, server.issue(), context)
  await init.close()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const tag = page.locator('.compose .chips .command-tag')
  const posted: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted.push(r.postDataJSON().operationId)
  })
  await page.route('**/commands', (r) => r.abort(), { times: 1 })
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('窄屏保留的草稿')
  await button(page, '添加引用、命令或技能').tap()
  await page.locator('.suggestions').getByText('压缩', { exact: true }).tap()
  await tag.waitFor()
  await button(page, '发送消息').tap()
  const check = button(page, '查询压缩结果')
  await check.waitFor()
  const box = await check.boundingBox()
  assert.ok(box)
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  await page.touchscreen.tap(x, y)
  await page.waitForTimeout(135)
  await page.touchscreen.tap(x, y)
  await page.waitForTimeout(350)
  await button(page, '按原范围重新提交').waitFor()
  assert.equal(await button(page, '暂不提交').count(), 1)
  assert.equal(posted.length, 1)
  assert.equal((await session.history({ current: a })).length, before.length)
  assert.equal((await session.replacements(a)).length, 0)
  assert.equal(await input.inputValue(), '窄屏保留的草稿')
})

test('主动重提受理回执在途时重开自定义压缩原样确认只登记一次', async (t) => {
  const model = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  const { app, window, provider } = await bench(t, async (p) => {
    if (p.tools?.length) return frames('普通回复')
    started.resolve()
    await model.promise
    return frames('中段摘要')
  })
  const session = await app.sessions.create({ name: '重提去重' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const dlg = page.getByRole('dialog')
  const posted: {
    operationId: string
    epoch: string
    body: { kind: string; branch: string }
  }[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted.push(r.postDataJSON())
  })
  const pick = async (name: string) => {
    await click(page, '添加引用、命令或技能')
    await page.locator('.suggestions').getByText(name, { exact: true }).click()
  }
  const fillPartial = async () => {
    await dlg.getByText('已选 6 条记录', { exact: true }).waitFor()
    await dlg.getByLabel('开始位置').selectOption({ index: 1 })
    await dlg.getByLabel('结束位置').selectOption({ index: 1 })
    await dlg.getByText('已选 2 条记录', { exact: true }).waitFor()
    await dlg.getByLabel('摘要重点（可选）').fill('保留第二段的依据')
  }
  await page.route('**/commands', (r) => r.abort(), { times: 1 })
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('保留此稿')
  await pick('自定义压缩')
  await page.locator('.compose .chips .command-tag').waitFor()
  await send.click()
  await dlg.getByRole('heading', { name: '压缩上下文' }).waitFor()
  await fillPartial()
  await click(page, '确认压缩')
  await dlg.getByRole('alert').filter({ hasText: '连接中断' }).waitFor()
  await page.keyboard.press('Escape')
  await dlg.waitFor({ state: 'hidden' })
  await button(page, '查询压缩结果').waitFor()
  await click(page, '查询压缩结果')
  await button(page, '按原范围重新提交').waitFor()
  assert.equal(posted.length, 1)
  const received = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await page.route(
    '**/commands',
    async (route) => {
      const response = await route.fetch()
      assert.ok(response.ok())
      received.resolve()
      await release.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  try {
    await click(page, '按原范围重新提交')
    await received.promise
    await started.promise
    await input.fill('保留此稿')
    await pick('自定义压缩')
    await send.click()
    await dlg.getByRole('heading', { name: '压缩上下文' }).waitFor()
    await fillPartial()
    const confirm = button(page, '确认压缩')
    assert.equal(await confirm.isEnabled(), true)
    await confirm.click()
    await dlg.waitFor({ state: 'hidden' })
    assert.equal(posted.length, 3)
    assert.equal(new Set(posted.map((p) => p.operationId)).size, 1)
    assert.ok(posted.every((p) => JSON.stringify(p) === JSON.stringify(posted[0])))
    const work = (await session.snapshot()).branches.find((x) => x.id === a)?.work ?? []
    assert.deepEqual(
      work.map((x) => x.id),
      [posted[0].operationId],
    )
  } finally {
    release.resolve()
    model.resolve()
  }
  await page.locator('.entry.replaced-entry').waitFor()
  await settle(session)
  assert.equal((await session.replacements(a)).length, 1)
  assert.equal(await input.inputValue(), '保留此稿')
  const summary = materials(provider.packets)
  assert.equal(summary.length, 1)
  const expected = before.slice(2, 4).map((r) => r.id)
  assert.deepEqual(summary[0].selection, expected)
  await page.locator('.entry.replaced-entry').getByRole('button', { name: '查看原文' }).click()
  await dlg.locator('[data-record]').first().waitFor()
  const shown = await dlg
    .locator('[data-record]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-record')))
  assert.deepEqual(shown, expected)
  await page.keyboard.press('Escape')
  const idle = (await session.snapshot()).branches.find((x) => x.id === a)
  assert.deepEqual([idle?.work ?? [], idle?.queue ?? []], [[], []])
  await input.fill('重开确认后的普通消息')
  const sent = page.waitForResponse(
    (r) => r.url().endsWith('/commands') && r.request().postDataJSON().body?.kind === 'send',
  )
  await input.press('Enter')
  assert.ok((await sent).ok())
  await settle(session)
  assert.equal(
    (await session.history({ current: a })).filter((r) => r.kind === 'message').at(-1)?.text,
    '重开确认后的普通消息',
  )
})

test('查询未受理后服务重启，旧重提入口失效且重新确认后使用新操作', async (t) => {
  const { app, window, server, boot, provider } = await bench(t)
  const session = await app.sessions.create({ name: '查询后重启' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const posted: { operationId: string; epoch: string; body: { kind: string } }[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) posted.push(r.postDataJSON())
  })
  await page.route('**/commands', (r) => r.abort(), { times: 1 })
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('查询后重启前的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await page.locator('.compose .chips .command-tag').waitFor()
  await button(page, '发送消息').click()
  await button(page, '查询压缩结果').waitFor()
  await click(page, '查询压缩结果')
  await button(page, '按原范围重新提交').waitFor()
  assert.equal(posted.length, 1)
  assert.equal(posted[0].body.kind, 'replace')
  await server.close()
  await page.locator('.offline').waitFor()
  const restarted = await boot(Number(new URL(server.origin).port))
  try {
    await page.getByLabel('打开链接').fill(restarted.issue())
    await click(page, '连接')
    const restored = await restarted.app.sessions.open(session.id)
    await page.locator('.offline').waitFor({ state: 'hidden' })
    await page.locator('[data-record]').first().waitFor()
    await button(page, '重新确认').waitFor()
    assert.equal(await button(page, '按原范围重新提交').count(), 0)
    assert.equal(await button(page, '暂不提交').count(), 1)
    assert.equal(posted.length, 1)
    await restored.idle()
    assert.equal((await restored.replacements(a)).length, 0)
    assert.deepEqual(
      (await restored.history({ current: a })).map((r) => r.id),
      before.map((r) => r.id),
    )
    assert.equal(await input.inputValue(), '查询后重启前的草稿')
    await click(page, '重新确认')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('heading', { name: '压缩上下文' }).waitFor()
    await dialog.getByText('已选 6 条记录', { exact: true }).waitFor()
    await click(page, '确认压缩')
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.entry.replaced-entry').waitFor()
    await restored.idle()
    assert.equal(posted.length, 2)
    assert.notEqual(posted[0].operationId, posted[1].operationId)
    assert.notEqual(posted[0].epoch, posted[1].epoch)
    assert.equal((await restored.replacements(a)).length, 1)
    assert.deepEqual(
      materials(provider.packets.slice(base)).map((m) => m.selection),
      [before.map((r) => r.id)],
    )
    const shown = await page
      .locator('.entry.replaced-entry')
      .getByRole('button', { name: '查看原文' })
      .click()
      .then(async () => {
        const records = dialog.locator('[data-record]')
        await records.first().waitFor()
        return records.evaluateAll((rows) => rows.map((r) => r.getAttribute('data-record')))
      })
    assert.deepEqual(
      shown,
      before.map((r) => r.id),
    )
    await page.keyboard.press('Escape')
    assert.equal(await input.inputValue(), '查询后重启前的草稿')
  } finally {
    await restarted.close()
  }
})

test('首次受理回执丢失后自动查询到失败，应按失败提示并保留原对话', async (t) => {
  const { app, window, provider } = await bench(t, (p) =>
    p.tools?.length
      ? frames('普通回复')
      : Response.json({ error: { message: 'unauthorized' } }, { status: 401 }),
  )
  const session = await app.sessions.create({ name: '自动失败' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const keys: string[] = []
  let checks = 0
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) keys.push(r.postDataJSON().operationId)
    if (r.url().includes('/operations/')) checks++
  })
  const received = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await page.route(
    '**/commands',
    async (route) => {
      const response = await route.fetch()
      assert.ok(response.ok())
      received.resolve()
      await release.promise
      await route.abort()
    },
    { times: 1 },
  )
  await input.fill('保留的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  const query = page.waitForRequest((r) => r.url().includes('/operations/'))
  await send.click()
  await received.promise
  await session.idle()
  release.resolve()
  // The automatic query is issued inside the failed command's fallback; the
  // UI can show its result before Playwright delivers the request event.
  await query
  await page.locator('.toast').filter({ hasText: '压缩失败' }).waitFor()
  await tag.waitFor({ state: 'hidden' })
  await button(page, '重试').waitFor()
  assert.equal(keys.length, 1)
  assert.equal(checks, 1)
  assert.equal(materials(provider.packets).length, 1)
  assert.equal((await session.replacements(a)).length, 0)
  assert.deepEqual(
    (await session.history({ current: a })).map((r) => r.id),
    before.map((r) => r.id),
  )
  assert.equal(await input.inputValue(), '保留的草稿')
  assert.equal(await send.isEnabled(), true)
  const toast = await page.locator('.toast').innerText()
  assert.doesNotMatch(toast, /正在生成|原文可从/)
})

test('首次受理回执丢失后自动查询到完成，才提示查看原文并核对选区', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '自动完成' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const base = provider.packets.length
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const keys: string[] = []
  let checks = 0
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) keys.push(r.postDataJSON().operationId)
    if (r.url().includes('/operations/')) checks++
  })
  const received = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await page.route(
    '**/commands',
    async (route) => {
      const response = await route.fetch()
      assert.ok(response.ok())
      received.resolve()
      await release.promise
      await route.abort()
    },
    { times: 1 },
  )
  await input.fill('保留的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  const query = page.waitForRequest((r) => r.url().includes('/operations/'))
  await send.click()
  await received.promise
  await session.idle()
  release.resolve()
  // The automatic query is issued inside the failed command's fallback; the
  // UI can show its result before Playwright delivers the request event.
  await query
  await page.locator('.toast').filter({ hasText: '原文可从替换历史查看' }).waitFor()
  await tag.waitFor({ state: 'hidden' })
  await page.locator('.entry.replaced-entry').waitFor()
  assert.equal(keys.length, 1)
  assert.equal(checks, 1)
  assert.equal((await session.replacements(a)).length, 1)
  const selection = materials(provider.packets.slice(base)).map((m) => m.selection)
  assert.deepEqual(selection, [before.map((r) => r.id)])
  await page.locator('.entry.replaced-entry').getByRole('button', { name: '查看原文' }).click()
  const dialog = page.getByRole('dialog')
  const records = dialog.locator('[data-record]')
  await records.first().waitFor()
  const shown = await records.evaluateAll((rows) => rows.map((r) => r.getAttribute('data-record')))
  assert.deepEqual(
    shown,
    before.map((r) => r.id),
  )
  await page.keyboard.press('Escape')
  assert.equal(await input.inputValue(), '保留的草稿')
  assert.equal(await send.isEnabled(), true)
})

test('查询到进行中后任务完成，无需再次查询即可更新提示并恢复发送', async (t) => {
  const gate = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  const { app, window, provider } = await bench(t, async (p) => {
    if (p.tools?.length) return frames('普通回复')
    started.resolve()
    await gate.promise
    return frames('完成摘要')
  })
  const session = await app.sessions.create({ name: '进行到完成' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const keys: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) keys.push(r.postDataJSON().operationId)
  })
  await page.route(
    '**/commands',
    async (route) => {
      const response = await route.fetch()
      assert.ok(response.ok())
      await route.abort()
    },
    { times: 1 },
  )
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('保留的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.click()
  await button(page, '查询压缩结果').waitFor()
  await started.promise
  await click(page, '查询压缩结果')
  await button(page, '重新查询').waitFor()
  assert.equal(await send.isDisabled(), true)
  gate.resolve()
  await page.locator('.entry.replaced-entry').waitFor()
  await page.locator('.toast').filter({ hasText: '原文可从替换历史查看' }).waitFor()
  await tag.waitFor({ state: 'hidden' })
  assert.equal(await send.isEnabled(), true)
  assert.equal(await page.locator('.compress-row').count(), 0)
  await settle(session)
  assert.equal(keys.length, 1)
  assert.equal((await session.replacements(a)).length, 1)
  assert.deepEqual(
    materials(provider.packets).map((m) => m.selection),
    [before.map((r) => r.id)],
  )
  assert.equal(await input.inputValue(), '保留的草稿')
})

test('查询到进行中后任务失败，无需再次查询即可按失败提示并恢复发送', async (t) => {
  const gate = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  const { app, window } = await bench(t, async (p) => {
    if (p.tools?.length) return frames('普通回复')
    started.resolve()
    await gate.promise
    return Response.json({ error: { message: 'unauthorized' } }, { status: 401 })
  })
  const session = await app.sessions.create({ name: '进行到失败' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const keys: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) keys.push(r.postDataJSON().operationId)
  })
  await page.route(
    '**/commands',
    async (route) => {
      const response = await route.fetch()
      assert.ok(response.ok())
      await route.abort()
    },
    { times: 1 },
  )
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('保留的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.click()
  await button(page, '查询压缩结果').waitFor()
  await started.promise
  await click(page, '查询压缩结果')
  await button(page, '重新查询').waitFor()
  gate.resolve()
  await button(page, '重试').waitFor()
  await page.locator('.toast').filter({ hasText: '压缩失败' }).waitFor()
  await tag.waitFor({ state: 'hidden' })
  assert.equal(await send.isEnabled(), true)
  assert.equal(await page.locator('.compress-row').count(), 0)
  await settle(session)
  assert.equal(keys.length, 1)
  assert.equal((await session.replacements(a)).length, 0)
  assert.deepEqual(
    (await session.history({ current: a })).map((r) => r.id),
    before.map((r) => r.id),
  )
  assert.doesNotMatch(await page.locator('.toast').innerText(), /原文可从|正在生成/)
  assert.equal(await input.inputValue(), '保留的草稿')
})

test('查询到进行中后取消任务，无需再次查询即可按取消提示并恢复发送', async (t) => {
  const gate = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  const { app, window } = await bench(t, async (p) => {
    if (p.tools?.length) return frames('普通回复')
    started.resolve()
    await gate.promise
    return frames('不应写入')
  })
  const session = await app.sessions.create({ name: '进行到取消' })
  const a = session.initialBranchId
  for (const text of ['第一段内容', '第二段内容', '第三段内容']) {
    await session.send({ to: a, text })
    await session.idle()
  }
  const before = await session.history({ current: a })
  const page = await window()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const send = button(page, '发送消息')
  const tag = page.locator('.compose .chips .command-tag')
  const keys: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/commands')) {
      const data = r.postDataJSON()
      if (data.body?.kind === 'replace') keys.push(data.operationId)
    }
  })
  await page.route(
    '**/commands',
    async (route) => {
      const response = await route.fetch()
      assert.ok(response.ok())
      await route.abort()
    },
    { times: 1 },
  )
  await page.route('**/operations/*', (r) => r.abort(), { times: 1 })
  await input.fill('保留的草稿')
  await click(page, '添加引用、命令或技能')
  await page.locator('.suggestions').getByText('压缩', { exact: true }).click()
  await tag.waitFor()
  await send.click()
  await button(page, '查询压缩结果').waitFor()
  await started.promise
  await click(page, '查询压缩结果')
  await button(page, '重新查询').waitFor()
  await click(page, '取消操作')
  await page.locator('.toast').filter({ hasText: '已取消压缩' }).waitFor()
  await tag.waitFor({ state: 'hidden' })
  assert.equal(await send.isEnabled(), true)
  assert.equal(await page.locator('.compress-row').count(), 0)
  assert.equal((await session.replacements(a)).length, 0)
  assert.deepEqual(
    (await session.history({ current: a })).map((r) => r.id),
    before.map((r) => r.id),
  )
  assert.doesNotMatch(await page.locator('.toast').innerText(), /原文可从|正在生成/)
  gate.resolve()
  await settle(session)
  assert.equal(keys.length, 1)
  assert.equal(await input.inputValue(), '保留的草稿')
})
