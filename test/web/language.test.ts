import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, click } from '../support/browser.ts'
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
  await page.getByRole('heading', { name: 'Start with a conversation' }).waitFor()
  await noRawKeys(page)

  // English chrome comes from the directory response, without saving a choice.
  await click(page, 'Settings')
  const english = page.locator('dialog[open]')
  await english.getByRole('heading', { name: 'Settings' }).waitFor()
  for (const name of ['Appearance', 'Language', 'Models', 'Project & skills'])
    await btn(english, name).waitFor()
  await tab(english, 'Language')
  await english.getByRole('heading', { name: 'Interface language' }).waitFor()
  assert.equal(await btn(english, 'Follow system').getAttribute('aria-pressed'), 'true')
  await english.getByText('Currently English', { exact: true }).waitFor()
  await noRawKeys(page)

  // Switching applies to the open page right away and is saved globally.
  await tab(english, '简体中文')
  await english.getByRole('heading', { name: '界面语言' }).waitFor()
  for (const name of ['外观', '语言', '模型', '项目与技能']) await btn(english, name).waitFor()
  assert.equal(await btn(english, '简体中文').getAttribute('aria-pressed'), 'true')
  // The follow-system hint only belongs to the auto option.
  assert.equal(await english.getByText('当前为 简体中文', { exact: true }).count(), 0)
  assert.deepEqual(await app.settings.language(), { revision: 1, value: 'zh-CN' })

  // The choice survives a reload and does not depend on the browser language.
  await page.reload()
  await page.getByRole('heading', { name: '从一个会话开始' }).waitFor()
  await click(page, '设置')
  const chinese = page.locator('dialog[open]')
  await chinese.getByRole('heading', { name: '设置' }).waitFor()
  for (const name of ['外观', '语言', '模型', '项目与技能']) await btn(chinese, name).waitFor()

  // English is listed in its own language, so a user can switch back.
  await tab(chinese, '语言')
  await tab(chinese, 'English')
  await chinese.getByRole('heading', { name: 'Interface language' }).waitFor()
  assert.deepEqual(await app.settings.language(), { revision: 2, value: 'en' })
  await chinese.locator('header button').click()
  await chinese.waitFor({ state: 'detached' })

  // A session started from the English workbench gets the English default name.
  await page.getByRole('textbox', { name: 'New session task' }).fill('Draft the release notes')
  await click(page, 'Start task')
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
