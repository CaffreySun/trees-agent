import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import { type BrowserContext, chromium, type Page } from 'playwright-core'
import type { Access } from '../../src/policy/project-access.ts'
import { type AppOptions, createWorkspaceOpener } from '../../src/sdk/index.ts'
import type { ChooseDirectory } from '../../src/server/folder-picker.ts'
import { serve } from '../../src/server/http.ts'
import { managedProjects, projectPath, recentProjects } from '../../src/server/projects.ts'
import { capture, fixture, frames } from './completions.ts'

export async function bench(
  t: TestContext,
  reply: Parameters<typeof capture>[0] = () => frames('收到，已完成复核。'),
  options: Partial<AppOptions> & {
    projectAccess?: Access
    chooseDirectory?: ChooseDirectory
    browserLocale?: string
  } = {},
  prepared?: string,
) {
  const home = mkdtempSync(join(tmpdir(), 'trees-ui-')),
    workspace = prepared ?? join(home, 'Atlas Web')
  if (!prepared) {
    mkdirSync(join(workspace, '.agents/skills/check'), { recursive: true })
    mkdirSync(join(workspace, 'src'))
    writeFileSync(join(workspace, 'src/index.ts'), 'export const page=1')
    writeFileSync(
      join(workspace, '.agents/skills/check/SKILL.md'),
      '---\nname: 复核\ndescription: 检查分页\n---\n仅复核测试材料',
    )
  }
  const provider = capture(reply)
  const boot = async (port = 0) => {
    const open = createWorkspaceOpener({
      home,
      trusted: true,
      plugins: 'workbench',
      connections: [
        { id: 'A', ...fixture },
        { id: 'B', ...fixture, model: 'small', maxBatchBytes: 30 },
      ],
      fetch: provider.fetch,
      ...options,
    })
    if (options.projectAccess) {
      const projects = await managedProjects(open, projectPath(workspace), options.projectAccess, {
        recent: recentProjects(join(realpathSync(home), '.trees'), () => {}),
      })
      assert.ok(projects.initial)
      return serve(projects.initial.app, {
        webRoot: resolve('dist/public'),
        port,
        projects,
        chooseDirectory: options.chooseDirectory,
      })
    }
    return serve(await open(workspace), { webRoot: resolve('dist/public'), port, openWorkspace: open })
  }
  const server = await boot()
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const errors: string[] = []
  const browser = await launchBrowser()
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
  })
  async function window(width = 1440, url = server.issue(), context?: BrowserContext) {
    const group =
      context ??
      (await browser.newContext({
        viewport: { width, height: width < 600 ? 780 : 900 },
        locale: options.browserLocale ?? 'zh-CN',
      }))
    const page = await group.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror', (err) => errors.push(err.message))
    const navigation = await page.goto(url)
    assert.equal(navigation?.status(), 200)
    return page
  }
  return { server, app: server.app, provider, window, workspace, home, boot }
}
export function launchBrowser() {
  const executablePath = [
    process.env.TREES_BROWSER,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ].find((x) => x && existsSync(x))
  return chromium.launch({ executablePath, headless: true })
}
export const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
export const projectBadge = (page: Page, name: string) =>
  page
    .locator('.project')
    .filter({ has: page.getByRole('button', { name, exact: true }) })
    .locator('.project-badge')
// An empty history can repeat the active branch name in a secondary heading.
export const branchHeading = (page: Page, name: string) =>
  page.getByRole('heading', { name, level: 1, exact: true })
export const click = async (page: Page, name: string) => button(page, name).first().click()
export async function chooseModel(page: Page, name: string) {
  await click(page, '切换模型')
  await click(page, '模型')
  await click(page, name)
  await button(page, '切换模型').filter({ hasText: name }).waitFor()
}
export async function chooseLevel(page: Page, level: string) {
  await click(page, '切换模型')
  await click(page, '推理等级')
  await click(page, level)
  await button(page, '切换模型').locator('.model-level').filter({ hasText: level }).waitFor()
}
export async function createSession(page: Page, name: string, project?: string) {
  return page.evaluate(
    async ({ name, project }) => {
      const token = sessionStorage.getItem('trees.tab-access')
      const browser = localStorage.getItem('trees.browser')
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(!token && browser ? { 'X-Trees-Browser': browser } : {}),
      }
      const desktop = await fetch('/v1/desktop', { headers })
      if (!desktop.ok) throw new Error('desktop failed: ' + desktop.status)
      const data = (await desktop.json()) as {
        spaces?: { id: string; grant?: string; directory?: string; root?: string; label?: string }[]
      }
      const spaces = data.spaces ?? []
      const space = project
        ? spaces.find(
            (item) =>
              item.label === project ||
              item.id === project ||
              item.directory?.endsWith('/' + project) ||
              item.root?.endsWith('/' + project),
          )
        : spaces[0]
      if (!space) throw new Error('missing workspace: ' + project)
      const response = await fetch('/v1/sessions', {
        method: 'POST',
        headers: {
          ...headers,
          'X-Trees-Workspace': space.id,
          ...(space.grant ? { 'X-Trees-Grant': space.grant } : {}),
        },
        body: JSON.stringify({ name, operationId: crypto.randomUUID() }),
      })
      if (!response.ok) throw new Error('create session failed: ' + response.status)
      const snapshot = (await response.json()) as { sessionId: string }
      return snapshot.sessionId
    },
    { name, project },
  )
}

export async function shot(page: Page, name: string) {
  if (process.env.TREES_SHOTS)
    await page.screenshot({ path: join(process.env.TREES_SHOTS, name + '.png'), animations: 'disabled' })
}
