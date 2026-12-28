import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Locator } from 'playwright-core'
import { bench, button, click, shot } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

for (const action of ['新建分支', '分叉', '发送摘要', '分支发消息', '修改消息']) {
  test(`${action}回执和查询都丢失，原弹窗重试只执行一次，修改后才创建新操作`, async (t) => {
    const { app, window, provider } = await bench(t, (packet) =>
      frames(packet.tools ? '任务结束' : '只有一份'),
    )
    const session = await app.sessions.create({ name: '操作核对' })
    const branch = session.initialBranchId
    await session.send({ to: branch, text: '段落' })
    await session.idle()
    const { branchId: to } = await session.fork({ from: { start: branch }, name: '收信人' })
    const page = await window()
    const changed = action === '修改消息'
    const kind = changed ? '分支发消息' : action
    await click(page, '分支操作')
    await click(page, kind)
    const message = page.getByRole('textbox', { name: '消息正文' })
    const fork = kind === '新建分支' || kind === '分叉'
    if (fork) {
      await page.getByLabel('分支名称').fill('分派')
      await page.getByRole('textbox', { name: '首条任务（可选）' }).fill('只有一份')
    } else {
      await page.getByLabel('接收分支').selectOption(to)
      if (kind === '分支发消息') await message.fill('只有一份')
    }
    const label = fork ? '创建分支' : kind === '发送摘要' ? '生成并投递' : '确认投递'
    const ids: string[] = []
    await page.route('**/commands', async (route) => {
      ids.push(route.request().postDataJSON().operationId)
      if (ids.length > 1) return route.continue()
      assert.ok((await route.fetch()).ok())
      await route.abort()
    })
    await page.route('**/operations/*', (route) => route.abort(), { times: 1 })
    await click(page, label)
    const error = page.locator('dialog [role="alert"]')
    await error.waitFor()
    assert.match(await error.innerText(), /核对/)
    await session.idle()
    if (changed) await message.fill('另一份')
    await click(page, label)
    await page.locator('dialog').waitFor({ state: 'hidden' })
    await session.idle()
    const { branches } = await session.snapshot()
    assert.equal(branches.length, fork ? 3 : 2)
    const lines = (await Promise.all(branches.map((b) => session.history({ current: b.id })))).flat()
    assert.equal(lines.filter((r) => r.text === '只有一份').length, 1)
    assert.equal(lines.filter((r) => r.text === '另一份').length, changed ? 1 : 0)
    assert.equal(new Set(ids).size, changed ? 2 : 1)
    assert.equal(provider.packets.length, kind === '发送摘要' || changed ? 3 : 2)
  })
}

test('连续相同错误只提示分支暂停，可以直接点继续', async (t) => {
  const { app, window, provider } = await bench(t, (_, i) =>
    i < 3
      ? frames('', [{ name: 'read', id: 'missing-' + i, args: { path: 'missing.txt' } }])
      : frames('换个办法完成了'),
  )
  const session = await app.sessions.create({ name: '错误恢复' })
  await session.send({ to: session.initialBranchId, text: '读文件' })
  await session.idle()
  assert.equal(provider.packets.length, 3)
  const page = await window()
  const notice = page.getByRole('status').filter({ hasText: '同一操作连续 3 次返回相同错误' })
  await notice.waitFor()
  const hint = await notice.boundingBox()
  const action = await button(page, '继续').boundingBox()
  assert.ok(hint && action)
  assert.ok(action.x >= hint.x + hint.width)
  assert.ok(action.y < hint.y + hint.height && hint.y < action.y + action.height)
  assert.equal(await button(page, '追加额度').count(), 0)
  await shot(page, 'repeated-failure')
  await click(page, '继续')
  await page.getByText('换个办法完成了').first().waitFor()
  assert.equal(provider.packets.length, 4)
  assert.equal(await page.getByText(/同一操作连续 3 次返回相同错误/).count(), 0)
})

test('分批接收先显示剩余消息，另一窗口动过队列后旧确认失效，确认后只写入有序前缀', async (t) => {
  let to = ''
  const words = ['先核对原文', '再检查接口', '最后请复测']
  const { app, window, provider } = await bench(t, (p, i) =>
    i === 0
      ? frames(
          '',
          words.map((text) => ({ name: 'send_to_trees_branch', args: { to, message: { text } } })),
        )
      : frames(p.model === 'small' ? '我看到了第一批。' : '已投递。'),
  )
  const session = await app.sessions.create({ name: '队列恢复' })
  const a = session.initialBranchId
  to = (await session.fork({ from: { start: a }, name: '接收方', model: 'B' })).branchId
  await session.control({ branch: to, kind: 'stop', guard: await session.guard(to, 'stop') })
  await session.send({ to: a, text: '通知接收方' })
  await session.idle()
  const page = await window()
  await click(page, '接收方')
  await page.getByText('消息队列 · 3 条', { exact: true }).waitFor()
  await click(page, '先处理前几条')
  await page.getByText('剩余 1 条仍排队，后面的补充要求不会进入本轮。').waitFor()
  await shot(page, 'batch')
  const second = await window()
  await click(second, '接收方')
  const compose = second.getByLabel('消息', { exact: true })
  await compose.fill('补')
  await compose.press('Enter')
  await second.getByText('消息队列 · 4 条', { exact: true }).waitFor()
  const stale = button(page, '确认处理前 2 条')
  await page.getByText(/请重新打开预览/).waitFor()
  assert.equal(await stale.isEnabled(), false)
  await click(page, '取消')
  await click(page, '先处理前几条')
  await click(page, '确认处理前 2 条')
  await page.getByText('我看到了第一批。').first().waitFor()
  const first = provider.packets.find((p) => p.model === 'small')
  assert.ok(first)
  const inputs = first.messages.filter((m) => m.role === 'user').map((m) => JSON.parse(m.content).text)
  assert.deepEqual(inputs, words.slice(0, 2))
  assert.equal((await session.snapshot()).relations.filter((x) => x.state === 'written').length, 3)
  assert.equal((await session.history({ current: to })).filter((x) => x.kind === 'message').length, 4)
})

test('正文按引用接收时，原件和引用在同一条来信中，模型直接收到文件', async (t) => {
  const raw = '核对这份文件并记录结果。额外验收条款在原文内。'
  const ids: string[] = []
  let to = ''
  const { app, window, provider } = await bench(t, (packet, index) =>
    index === 0
      ? frames('', [
          { name: 'send_to_trees_branch', args: { to, message: { text: raw, attachments: ids } } },
        ])
      : frames(packet.model === 'small' ? '收到附件' : '已转发'),
  )
  const s = await app.sessions.create({ name: '按引用转发' })
  const file = app.attachments.create({ name: '编号.txt', data: Buffer.from('T-417') })
  ids.push(file.id)
  const from = { start: s.initialBranchId }
  to = (await s.fork({ from, name: '验收方', model: 'B' })).branchId
  await s.send({ to: from.start, text: '转发', attachments: [file] })
  await s.idle()
  const page = await window()
  await click(page, '验收方')
  await click(page, '接收原文引用')
  const preview = page.getByRole('dialog', { name: '接收原文引用' })
  await preview
    .getByText(/编号\.txt/)
    .first()
    .waitFor()
  await click(page, '确认接收引用')
  await page.getByText('收到附件', { exact: true }).waitFor()
  const entry = page.locator('.from-entry')
  const quote = entry.getByRole('button', { name: /^原文引用/ })
  async function checkDownload(scope: Locator) {
    const download = scope.getByRole('button', { name: '下载 编号.txt', exact: true })
    await download.waitFor()
    const [saved] = await Promise.all([page.waitForEvent('download'), download.click()])
    assert.equal(saved.suggestedFilename(), '编号.txt')
    assert.deepEqual(readFileSync(await saved.path()), Buffer.from('T-417'))
  }
  await quote.waitFor()
  await checkDownload(entry)
  const input = JSON.stringify(provider.packets.find((packet) => packet.model === 'small')?.messages)
  assert.match(input, /T-417/)
  assert.match(input, /read_tree/)
  assert.doesNotMatch(input, /额外验收条款/)
  await page.reload()
  await page.getByRole('heading', { name: '验收方', exact: true }).waitFor()
  await quote.click()
  const details = page.getByRole('dialog', { name: '消息投递' })
  await details.getByText(raw, { exact: true }).waitFor()
  await checkDownload(details)
})

test('单条 Agent 消息在工作台确认接收原文引用，Pi 工具按同一来源分页读取', async (t) => {
  let to = ''
  const raw = '测试说明📌\n禁止改动源文件。\n逐项核对分页与最后一条消息。'
  const pages: string[] = []
  const { app, window, provider } = await bench(
    t,
    (p, i) => {
      if (i === 0)
        return frames('', [{ name: 'send_to_trees_branch', args: { to, message: { text: raw } } }])
      if (p.model !== 'small') return frames('发送成功')
      const end = p.messages.at(-1)
      if (!end) throw Error('no request')
      const value = JSON.parse(end.content)
      const target = end.role === 'user' ? { message: value.messageId } : { cursor: value.page.cursor }
      if (end.role === 'tool') {
        pages.push(value.text)
        if (!value.page.cursor) return frames('原文页已核对。')
      }
      return frames('', [{ name: 'read_tree', id: 'p' + i, args: { target } }])
    },
    { pageChars: 8 },
  )
  const session = await app.sessions.create({ name: '原文引用' })
  const a = session.initialBranchId
  to = (await session.fork({ from: { start: a }, name: '复核', model: 'B' })).branchId
  await session.send({ to: a, text: '把复核任务交出去' })
  await session.idle()
  const page = await window()
  await click(page, '复核')
  await button(page, '接收原文引用').waitFor()
  assert.equal(await button(page, '取消排队').count(), 0)
  await click(page, '接收原文引用')
  await shot(page, 'accept')
  await click(page, '取消')
  assert.equal((await session.history({ current: to })).length, 0)
  await click(page, '接收原文引用')
  await click(page, '确认接收引用')
  await page.getByText('原文页已核对。', { exact: true }).waitFor()
  assert.equal(pages.join(''), raw)
  const first = provider.packets.find((p) => p.model === 'small')
  assert.doesNotMatch(JSON.stringify(first?.messages), /禁止改动源文件/)
  await click(page, '查看来源')
  await page
    .getByText(/已写入 · 原文引用/)
    .first()
    .waitFor()
  const length = Array.from(raw).length
  await page.getByText('工具已返回 ' + length + ' / ' + length + ' 字', { exact: true }).waitFor()
  await page.getByText('后续成功请求中已包含 ' + length + ' 字', { exact: true }).waitFor()
  await shot(page, 'source')
  await page.getByText('核对 4 次返回', { exact: true }).click()
  await click(page, '第 9–16 字 · 已包含')
  await page.getByRole('heading', { name: '已保存的工具结果' }).waitFor()
  const returned = page.getByRole('dialog').last().locator('pre.raw')
  await returned.waitFor()
  assert.equal(await returned.textContent(), pages[1])
  await page.keyboard.press('Escape')
  await click(page, '首次接收位置')
  await page.getByRole('heading', { name: '首次接收位置' }).waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await click(page, '分支关系')
  await click(page, '查看拓扑')
  await page.getByRole('heading', { name: '分支拓扑' }).waitFor()
  await shot(page, 'topology')
  await click(page, '放大')
  await click(page, '适应窗口')
  await page.keyboard.press('Escape')
  await click(page, '关闭分支关系')
  await page.setViewportSize({ width: 375, height: 780 })
  await button(page, '收起导航').waitFor({ state: 'hidden' })
  await shot(page, 'narrow')
  await click(page, '分支操作')
  const box = await button(page, '重命名分支').boundingBox()
  assert.ok(box && box.x >= 0 && box.x + box.width <= 375)
})
