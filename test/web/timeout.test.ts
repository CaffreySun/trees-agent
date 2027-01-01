import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Page } from 'playwright-core'
import { bench, button, click, shot } from '../support/browser.ts'
import { frames, pauseStream } from '../support/completions.ts'
import { command, goal, timeoutProject } from '../support/timeout.ts'

async function send(page: Page, text: string) {
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.fill(text)
  await input.press('Enter')
}
async function fork(page: Page, name: string, task?: string) {
  await click(page, '分支操作')
  await click(page, '分叉')
  await page.getByLabel('分支名称').fill(name)
  if (task) await page.getByLabel('首条任务（可选）').fill(task)
  await click(page, '创建分支')
  await page.getByRole('heading', { name, exact: true }).waitFor()
}
const implement = '核对 client.mjs 和 policy.mjs，等待授权'
const inspect = '查阅日志并运行现有测试，保存依据'
const handover = '测试侧复现了 150ms 边界与重试次数问题，继续等授权。'
const allow = '同意只修改 policy.mjs，完成后复测。'
const done = '运行了 5 个检查，均已通过。'

test('超时排查 · 人工从工作台分工，共享执行中止隔离，忙时收摘要，核对后授权修改与真实复测', async (t) => {
  // Commands inherit the user's full environment, so the outer runner's
  // NODE_TEST_CONTEXT would make the workspace's `node --test` skip its files.
  const context = process.env.NODE_TEST_CONTEXT
  delete process.env.NODE_TEST_CONTEXT
  t.after(() => {
    if (context !== undefined) process.env.NODE_TEST_CONTEXT = context
  })
  const sample = timeoutProject(t, 'manual')
  const log = Promise.withResolvers<void>(),
    wait = Promise.withResolvers<void>(),
    pending = Promise.withResolvers<void>()
  const { app, window, provider } = await bench(
    t,
    (p) => {
      const last = p.messages.at(-1)
      if (!last) throw Error('empty task')
      if (last.content.startsWith('[Trees resume]')) return frames('原任务仍在等授权。')
      const { text, focus } = JSON.parse(last.content)
      if (!p.tools?.length)
        return frames(focus === '通知实现，仍需授权' ? handover : '测试记录压缩，错误码留在原始日志中。')
      if (last.role === 'user') {
        if (text === goal) return frames('实现核对代码，测试复现请求。最多重试三次，不改公共接口。')
        if (text === implement)
          return frames('查实现。', [
            { id: 'implementation', name: 'read', args: { path: 'client.mjs' } },
            { id: 'policy', name: 'read', args: { path: 'policy.mjs' } },
          ])
        if (text === inspect)
          return pauseStream(
            frames('正在复核原始日志。', [
              { id: 'log', name: 'read', args: { path: 'request.log' } },
              { id: 'test', name: 'bash', args: { command } },
            ]),
            log.promise,
          )
        if (text === '检查未决问题') return pauseStream(frames('正在检查已有证据。'), pending.promise)
        if (text === '先别改文件') return frames('补充已收到。')
        if (text === handover) return frames('已收到测试依据，等待修改授权。')
        if (text === allow)
          return frames('调整策略。', [
            {
              id: 'update',
              name: 'edit',
              args: {
                path: 'policy.mjs',
                edits: [
                  { oldText: 'timeoutMs = 15', newText: 'timeoutMs = 150' },
                  { oldText: 'retryLimit = 5', newText: 'retryLimit = 3' },
                ],
              },
            },
          ])
      } else {
        if (last.tool_call_id === 'policy')
          return pauseStream(frames('读到 15ms 和 5 次重试。'), wait.promise)
        if (last.tool_call_id === 'test') return frames('两项未通过，我保留了原始日志与测试输出。')
        if (last.tool_call_id === 'update')
          return frames('复测。', [{ id: 'again', name: 'bash', args: { command } }])
        if (last.tool_call_id === 'again') return frames(done)
      }
      return frames('意外调用')
    },
    { allowShell: true },
    sample.workspace,
  )
  const page = await window()
  const opening = page.getByRole('textbox', { name: '消息', exact: true })
  await opening.waitFor()
  await opening.fill(goal)
  await opening.press('Enter')
  await page.getByText(/实现核对代码/).waitFor()
  const session = await app.sessions.open((await app.sessions.list()).items[0].id)
  const branch = async (name: string) => {
    const b = (await session.snapshot()).branches.find((b) => b.name === name)
    assert.ok(b)
    return b
  }
  const entries = async (name: string) => session.history({ current: (await branch(name)).id })
  try {
    await fork(page, '实现', implement)
    await page.getByText('读到 15ms 和 5 次重试。').waitFor()
    await click(page, '起始分支')
    await fork(page, '接口测试')
    await click(page, '起始分支')
    await fork(page, '接口验证', inspect)
    await page.getByText('正在复核原始日志。', { exact: true }).waitFor()
    await fork(page, '复核样本')
    await page.getByText(/正在等「接口验证」/).waitFor()
    await shot(page, 'shared')
    await click(page, '停止分支')
    await page.getByText(/仅暂停本分支/).waitFor()
    await click(page, '确认停止')
    await button(page, '解除停止').waitFor()
    assert.equal((await branch('接口验证')).state, 'running')
    log.resolve()
    await click(page, '接口验证')
    await page.getByText('两项未通过，我保留了原始日志与测试输出。').waitFor()
    const logs = await entries('接口验证')
    const shared = await entries('复核样本')
    assert.equal(shared.at(-1)?.id, logs.at(-2)?.id)
    const results = shared.at(-1)?.calls
    assert.match(results?.[0].text ?? '', /case2.*code=E104/)
    assert.match(results?.[1].text ?? '', /退出码 1/)
    assert.match(results?.[1].text ?? '', /fail 2/)
    assert.equal(results?.[1].state, 'error')
    assert.equal((await branch('复核样本')).state, 'stopped')
    assert.equal((await entries('接口测试')).length, 2)
    const target = await branch('实现')
    await click(page, '分支操作')
    await click(page, '发送摘要')
    await page.getByLabel('接收分支').selectOption(target.id)
    await page.getByLabel('摘要重点（可选）').fill('通知实现，仍需授权')
    await click(page, '生成并投递')
    await click(page, '实现')
    await page.locator('.queue-row').getByText(handover, { exact: true }).first().waitFor()
    const [key] = (await branch('实现')).queue
    const queued = await session.delivery(key)
    assert.equal(queued.state, 'queued')
    assert.equal(queued.sentAt?.record, logs.at(-1)?.id)
    assert.equal(queued.reference?.first, logs[2].node)
    assert.ok(!queued.receivedAt)
    await page.locator('.queue-row summary').click()
    await page
      .locator('.queue-row')
      .getByRole('button', { name: /查看来源/ })
      .click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: '发送位置' }).waitFor()
    assert.equal(await dialog.getByRole('button', { name: '首次接收位置' }).count(), 0)
    await dialog.getByRole('button', { name: '摘要选区原文' }).click()
    const source = page.locator('dialog[open]').last()
    await source.getByRole('heading', { name: '选区原文' }).waitFor()
    await source.getByText(inspect, { exact: true }).first().waitFor()
    assert.equal(await source.getByText(goal, { exact: true }).count(), 0)
    await source.locator('.tools summary').filter({ hasText: 'request.log' }).click()
    await source.getByText(/case2.*code=E104/).waitFor()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    assert.equal((await session.delivery(key)).state, 'queued')
    assert.deepEqual(sample.changed(), [])
    wait.resolve()
    await page.getByText('已收到测试依据，等待修改授权。').waitFor()
    await session.idle()
    const received = await session.delivery(key)
    assert.ok(received.receivedAt?.record)
    assert.equal((await entries('实现')).filter((r) => r.id === received.receivedAt?.record).length, 1)
    await click(page, '接口验证')
    await click(page, '分支操作')
    await click(page, '压缩')
    await click(page, '确认压缩')
    await page.getByText('测试记录压缩，错误码留在原始日志中。').waitFor()
    await click(page, '查看原文')
    const original = page.getByRole('dialog')
    await original.getByRole('heading', { name: '选区原文' }).waitFor()
    await original.locator('.tools summary').filter({ hasText: 'request.log' }).click()
    await page
      .getByRole('dialog')
      .getByText(/case2.*code=E104/)
      .waitFor()
    await shot(page, 'deadline')
    await page.keyboard.press('Escape')
    await click(page, '上下文')
    await page.locator('.context-view').getByText('压缩摘要', { exact: true }).waitFor()
    await page.locator('.context-view').getByRole('checkbox').first().check()
    await click(page, '压缩')
    await click(page, '主动省略')
    await click(page, '确认省略')
    await page
      .getByText(/已主动省略/)
      .first()
      .waitFor()
    await click(page, '对话')
    await page.keyboard.press('Control+k')
    await page.getByLabel('关键词或记录编号').fill('E104')
    await page.locator('.hit-text').first().click()
    await page
      .locator('dialog[open]')
      .last()
      .locator('.places button')
      .filter({ hasText: '接口验证' })
      .first()
      .click()
    await page
      .locator('.found')
      .getByText(/case2.*code=E104/)
      .waitFor()
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape')
    assert.equal(provider.packets.filter((p) => !p.tools?.length).length, 2)
    assert.deepEqual(sample.changed(), [])
    await click(page, '实现')
    await send(page, '检查未决问题')
    await page.getByText('正在检查已有证据。').waitFor()
    await send(page, '先别改文件')
    await button(page, '取消排队').waitFor()
    await click(page, '停止分支')
    await click(page, '确认停止')
    await button(page, '恢复处理队列').waitFor()
    pending.resolve()
    const count = provider.packets.length
    await click(page, '继续')
    await page.getByText('补充已收到。').waitFor()
    assert.doesNotMatch(JSON.stringify(provider.packets[count]), /先别改文件/)
    assert.match(JSON.stringify(provider.packets[count + 1]), /先别改文件/)
    assert.deepEqual(sample.changed(), [])
    await send(page, allow)
    await page.getByText(done).waitFor()
    await session.idle()
    const repaired = await entries('实现')
    const calls = repaired.flatMap((r) => r.calls ?? [])
    assert.deepEqual(
      calls.map((c) => [c.name, c.state]),
      [
        ['read', 'done'],
        ['read', 'done'],
        ['edit', 'done'],
        ['bash', 'done'],
      ],
    )
    assert.match(calls.at(-1)?.text ?? '', /pass 5/)
    assert.match(calls.at(-1)?.text ?? '', /退出码 0/)
    assert.equal(
      provider.packets.filter((p) => p.messages.some((m) => m.tool_call_id === 'test')).length,
      1,
    )
    for (const p of provider.packets.filter((p) => p.tools?.length))
      assert.match(p.messages[0].content, /最多重试三次/)
    sample.checked()
  } finally {
    log.resolve()
    wait.resolve()
    pending.resolve()
  }
})
