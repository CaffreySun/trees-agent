import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Page } from 'playwright-core'
import { button, click } from '../support/browser.ts'

export const todo = resolve('examples/plugins/todo')
export const message = (page: Page) => page.getByRole('textbox', { name: '消息', exact: true })
export const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })
export const inDialog = (page: Page, name: string) =>
  page.getByRole('dialog').last().getByRole('button', { name, exact: true }).click()

export async function install(page: Page, path: string, update = false) {
  await click(page, '设置')
  await click(page, '插件')
  const label = update ? '更新此插件' : '导入插件'
  await click(page, label)
  await dialog(page, label).getByLabel('单文件、目录或 npm 包').fill(path)
  await inDialog(page, update ? '更新此插件' : '导入')
  await dialog(page, label).waitFor({ state: 'hidden' })
  await inDialog(page, '关闭')
}

export async function settings(page: Page, project = 'Atlas Web') {
  await click(page, '项目设置 ' + project)
  await click(page, '插件')
}

export async function enable(page: Page, project = 'Atlas Web') {
  await settings(page, project)
  await click(page, '启用')
  const trust = page.getByRole('dialog').last()
  await trust.getByText(/可访问其他目录、网络和凭据/).waitFor()
  await inDialog(page, '信任并启用')
  await button(page, '重载').waitFor()
  await inDialog(page, '关闭')
}

export async function usePlugin(page: Page, home: string, body: string) {
  const source = join(home, 'review.mjs')
  writeFileSync(source, 'export default function register(api){\n' + body + '\n}')
  await install(page, source)
  await enable(page)
}

export async function openOverview(page: Page, project = 'Atlas Web') {
  await page
    .locator('.project')
    .filter({ has: button(page, project) })
    .getByRole('button', { name: '扩展' })
    .click()
  await click(page, '总览 · review.mjs')
  await page.getByRole('heading', { name: '总览', level: 1 }).waitFor()
  assert.equal(await page.locator('.project.here strong').innerText(), project)
}
