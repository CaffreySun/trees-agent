import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, click } from '../support/browser.ts'
import { frames, pauseStream } from '../support/completions.ts'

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
