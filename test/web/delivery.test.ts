import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, button, click, shot } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

test('连续相同错误只提示分支暂停，可以直接继续原工作', async (t) => {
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
  await page.getByText(/同一操作连续 3 次返回相同错误/).waitFor()
  assert.equal(await button(page, '追加额度').count(), 0)
  await shot(page, 'repeated-failure')
  await click(page, '继续原工作')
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
  await click(page, '先处理前几条')
  await page.getByText('剩余 1 条仍排队，后面的补充要求不会进入本轮。').waitFor()
  await shot(page, 'batch')
  const second = await window()
  await click(second, '接收方')
  const compose = second.getByLabel('消息', { exact: true })
  await compose.fill('补')
  await compose.press('Enter')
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
