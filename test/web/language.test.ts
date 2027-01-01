import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, button, click } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

// The browser asks for English. Any visible raw key means a screen missed a
// translation entry.
const rawKey = /\b(?:app|common|composer|error|models|server|shell|cli)\.[a-zA-Z]+\.[a-zA-Z.]+/
async function noRawKeys(page: import('playwright-core').Page) {
  assert.doesNotMatch(await page.locator('body').innerText(), rawKey)
}
const btn = (scope: import('playwright-core').Locator, name: string) =>
  scope.getByRole('button', { name, exact: true })
const tab = (dialog: import('playwright-core').Locator, name: string) => btn(dialog, name).click()

test('英文界面：跟随系统即英文，设置里切到简体中文立即生效并保留，切回英文后新建任务生成英文默认名', async (t) => {
  const { window, app } = await bench(t, () => frames('Done.'), { browserLocale: 'en-US' })
  const page = await window()
  const input = page.getByRole('textbox', { name: 'Message', exact: true })
  await input.waitFor()
  await noRawKeys(page)

  // English chrome comes from the directory response, without saving a choice.
  await click(page, 'Settings')
  const english = page.locator('dialog[open]')
  await english.getByRole('heading', { name: 'Settings' }).waitFor()
  assert.equal(await btn(english, 'Project & skills').count(), 0)
  for (const name of ['Appearance', 'Language', 'Models', 'MCP']) await btn(english, name).waitFor()
  // Built-in providers have English names in the directory.
  await tab(english, 'Models')
  await click(page, 'Add model')
  await page.getByRole('button', { name: 'Qwen · Bailian', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Qwen Token Plan', exact: true }).waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /通义千问|千问 Token/)
  await btn(english, 'Added models').click()
  await btn(english, 'Add model').waitFor()
  await tab(english, 'Language')
  await english.getByRole('heading', { name: 'Interface language' }).waitFor()
  assert.equal(await btn(english, 'Follow system').getAttribute('aria-pressed'), 'true')
  await english.getByText('Currently English', { exact: true }).waitFor()
  await noRawKeys(page)

  // Switching applies to the open page right away and is saved globally.
  await tab(english, '简体中文')
  await english.getByRole('heading', { name: '界面语言' }).waitFor()
  assert.equal(await btn(english, '项目与技能').count(), 0)
  for (const name of ['外观', '语言', '模型', 'MCP']) await btn(english, name).waitFor()
  assert.equal(await btn(english, '简体中文').getAttribute('aria-pressed'), 'true')
  // The follow-system hint only belongs to the auto option.
  assert.equal(await english.getByText('当前为 简体中文', { exact: true }).count(), 0)
  assert.deepEqual(await app.settings.language(), { revision: 1, value: 'zh-CN' })
  await page.keyboard.press('Escape')
  await click(page, '项目设置 Atlas Web')
  const project = page.getByRole('dialog', { name: '项目设置', exact: true })
  for (const name of ['项目与技能', '模型', 'MCP']) await btn(project, name).waitFor()
  assert.equal(await btn(project, '语言').count(), 0)
  await noRawKeys(page)

  // The choice survives a reload and does not depend on the browser language.
  await page.reload()
  await page.getByRole('textbox', { name: '消息', exact: true }).waitFor()
  await click(page, '设置')
  const chinese = page.locator('dialog[open]')
  await chinese.getByRole('heading', { name: '设置' }).waitFor()
  assert.equal(await btn(chinese, '项目与技能').count(), 0)
  for (const name of ['外观', '语言', '模型', 'MCP']) await btn(chinese, name).waitFor()

  // English is listed in its own language, so a user can switch back.
  await tab(chinese, '语言')
  await tab(chinese, 'English')
  await chinese.getByRole('heading', { name: 'Interface language' }).waitFor()
  assert.deepEqual(await app.settings.language(), { revision: 2, value: 'en' })
  await chinese.locator('header button').click()
  await chinese.waitFor({ state: 'detached' })
  const trigger = button(page, 'Project settings Atlas Web')
  await trigger.press('Enter')
  const projectEn = page.getByRole('dialog', { name: 'Project settings', exact: true })
  for (const name of ['Project & skills', 'Models', 'MCP']) await btn(projectEn, name).waitFor()
  assert.equal(await btn(projectEn, 'Language').count(), 0)
  await noRawKeys(page)
  await page.keyboard.press('Escape')
  await projectEn.waitFor({ state: 'detached' })
  assert.ok(await trigger.evaluate((el) => document.activeElement === el))

  // A session started from the English workbench gets the English default name.
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Draft the release notes')
  await click(page, 'Send message')
  await page.getByText('Done.', { exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Start', exact: true }).waitFor()
  await page.getByText('Idle', { exact: true }).waitFor()
  const listed = await app.sessions.list({ term: '' })
  assert.deepEqual(
    listed.items.map((x) => x.name),
    ['Draft the release notes'],
  )
  await noRawKeys(page)
})

test('英文界面展开写入和编辑记录时显示英文回执，不显示模型可见的中文正文', async (t) => {
  const steps = [
    { name: 'write', args: { path: 'notes.txt', content: 'alpha\n' } },
    { name: 'edit', args: { path: 'notes.txt', edits: [{ oldText: 'alpha', newText: 'beta' }] } },
  ]
  const { app, window } = await bench(
    t,
    (_, i) =>
      steps[i] ? frames(i === 0 ? 'Updating the notes file.' : '', [steps[i]]) : frames('All done.'),
    { browserLocale: 'en-US' },
  )
  const session = await app.sessions.create({ name: 'Notes' })
  const page = await window()
  await session.send({ to: session.initialBranchId, text: 'Update notes.txt' })
  await page.getByText('All done.', { exact: true }).waitFor()
  const rows = page.locator('.timeline .tools summary')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 2)
  const outputs = page.locator('.timeline .tools .tool-output')
  await rows.nth(0).click()
  await outputs.nth(0).waitFor()
  assert.equal(await outputs.nth(0).innerText(), 'Wrote notes.txt')
  await rows.nth(1).click()
  await outputs.nth(1).waitFor()
  assert.equal(await outputs.nth(1).innerText(), 'Edited notes.txt')
  assert.doesNotMatch(await page.locator('main').innerText(), /已写入|已编辑/)
})

test('英文界面模型选择列表的分组标题显示英文服务商名，也能按英文名搜索', async (t) => {
  const { app, window } = await bench(t, () => frames('Done.'), {
    browserLocale: 'en-US',
    connections: [
      {
        id: 'qwen',
        model: 'qwen3-max',
        provider: '通义千问 · 百炼',
        apiKey: 'testing-only',
        baseUrl: 'http://127.0.0.1:9999/v1',
        maxTokens: 2048,
        contextWindow: 64000,
      },
    ],
  })
  await app.sessions.create({ name: 'Notes' })
  const page = await window()
  await button(page, 'Switch model').click()
  await button(page, 'Model').click()
  const list = page.locator('.picker-list')
  await list.getByText('Qwen · Bailian', { exact: true }).waitFor()
  assert.doesNotMatch(await list.innerText(), /通义千问/)
  // Searching by the English provider name still finds the model.
  await page.getByRole('searchbox', { name: 'Search models or providers' }).fill('Bailian')
  await list.locator('button[data-choice]').filter({ hasText: 'qwen3-max' }).waitFor()
  assert.equal(await list.locator('.picker-provider').innerText(), 'Qwen · Bailian')
})
