import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { button, click, createSession, launchBrowser } from '../support/browser.ts'
import { inDialog, settings, todo } from './plugin-ui.ts'

const binary = resolve('dist/bin/trees-agent.js')
function environment(home: string) {
  return { HOME: home, USERPROFILE: home, PATH: process.env.PATH, LANG: 'zh_CN.UTF-8' }
}

test('单项目的本次信任不能与其他授权并用或传入共享后台', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-cli-trust-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const flags of [
    [],
    ...['--allow-shell', '--read-only', '--write'].map((flag) => ['--single-workspace', flag]),
  ]) {
    await assert.rejects(
      promisify(execFile)(process.execPath, [binary, '.', '--trust-project', '--no-open', ...flags], {
        cwd: home,
        env: environment(home),
        timeout: 10000,
      }),
      { code: 1, stderr: /invalid_single_trust/ },
    )
  }
  assert.equal(existsSync(join(home, '.trees')), false)
})

test('前台项目明确授信后能在空会话使用插件，逐条确认模式重开不会加载', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-cli-plugins-'))
  const project = join(home, 'Atlas Web')
  const data = join(home, 'data')
  mkdirSync(project)
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }))
  const browser = await launchBrowser()
  t.after(() => browser.close())
  for (const flag of ['--trust-project', '--allow-shell']) {
    const child = spawn(
      process.execPath,
      [binary, project, flag, '--single-workspace', '--no-open', '--port', '0', '--data-dir', data],
      {
        env: environment(home),
        cwd: home,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const exit = once(child, 'close')
    child.stderr.resume()
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(7000)
    try {
      const output = createInterface({ input: child.stdout })
      let link = ''
      for await (const line of output) {
        if (line.startsWith('http://127.0.0.1:')) {
          link = line
          break
        }
      }
      assert.ok(link)
      await page.goto(link)
      await settings(page)
      if (flag === '--allow-shell') {
        await page.getByText('仅允许直接执行本机命令的项目才能加载插件。').waitFor()
        await page.getByText('未运行', { exact: true }).waitFor()
        assert.equal(await button(page, '重载').isDisabled(), true)
        await inDialog(page, '关闭')
        assert.equal(await button(page, '待办 · index.mjs').count(), 0)
        continue
      }
      await click(page, '导入为项目私有')
      await page.getByLabel('单文件、目录或 npm 包').fill(join(todo, 'index.mjs'))
      await inDialog(page, '导入')
      await click(page, '启用')
      await inDialog(page, '信任并启用')
      await button(page, '重载').waitFor()
      await inDialog(page, '关闭')
      await createSession(page, '离线清单')
      const row = page.locator('.nav .session-row').filter({ hasText: '离线清单' })
      await row.waitFor()
      await row.click()
      await page.locator('.top').getByText('离线清单').waitFor()
      await click(page, '待办 · index.mjs')
      await page.getByLabel('操作（留空查看）').fill('add 检查入口')
      await click(page, '执行命令')
      await page.getByText('1 · 检查入口', { exact: true }).waitFor()
    } finally {
      await page.close()
      child.kill('SIGTERM')
      await exit
    }
  }
  assert.equal(existsSync(join(data, 'recent.json')), false)
})
