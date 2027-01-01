import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { type TestContext, test } from 'node:test'
import { build } from 'esbuild'
import type { Locator, Page, Request } from 'playwright-core'
import { type App, createWorkspaceOpener } from '../../src/sdk/index.ts'
import { projectPath } from '../../src/server/projects.ts'
import { bench, button, click, projectBadge } from '../support/browser.ts'

const shared = 'Shared-catalog'
const labels = ['red', 'blue'] as const
type Label = (typeof labels)[number]
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })
const controls = (scope: Locator, name: string) => scope.getByRole('button', { name, exact: true })
const tabs = (scope: Locator) => scope.locator('.settings-tabs button').allTextContents()
const path = (request: Request) => new URL(request.url()).pathname

async function add(app: App, name: string, scope: 'global' | 'project') {
  await app.mcp.change({
    kind: 'add',
    confirmed: true,
    scope,
    config: { name, transport: 'http', url: 'http://127.0.0.1:9999/mcp' },
  })
}

test('[settings:entry] 打开项目后软件设置只保留全局页签，权限快捷入口进入项目设置', async (t) => {
  const { window, workspace } = await bench(t, undefined, { browserLocale: 'en-US' })
  const page = await window()
  await button(page, 'Settings').press('Enter')
  const settings = dialog(page, 'Settings')
  await settings.waitFor()
  assert.deepEqual(await tabs(settings), ['Appearance', 'Language', 'Models', 'MCP', 'Plugins'])
  await controls(settings, 'Disconnect this window').click()
  await dialog(page, 'Disconnect this window').waitFor()
  await page.keyboard.press('Escape')
  await controls(settings, 'Models').click()
  assert.equal(await controls(settings, 'Set as project default').count(), 0)
  await page.keyboard.press('Escape')
  await button(page, 'Project settings Atlas Web').press('Enter')
  const project = dialog(page, 'Project settings')
  await project.getByText(realpathSync(workspace), { exact: true }).waitFor()
  assert.deepEqual(await tabs(project), ['Project & skills', 'Models', 'MCP', 'Plugins'])
})

test('[settings:catalog] 软件设置打开 MCP 时只读取全局定义，不借用当前项目授权', async (t) => {
  const { app, window, server } = await bench(t, undefined, { projectAccess: 'write' })
  await add(app, shared, 'global')
  await add(app, 'Private-only', 'project')
  const page = await window()
  await click(page, '设置')
  const reply = page.waitForResponse((r) => path(r.request()).endsWith('/mcp'))
  await click(page, 'MCP')
  const response = await reply
  const request = response.request()
  assert.equal(path(request), '/v1/global/mcp')
  assert.equal(request.method(), 'GET')
  assert.equal(request.headers()['x-trees-workspace'], undefined)
  const global = (await server.desktop()).global
  assert.ok(global?.grant)
  assert.equal(request.headers()['x-trees-grant'], global.grant)
  assert.equal(response.status(), 200)
  const body = await response.text()
  assert.ok(body.includes(shared))
  assert.ok(!body.includes('Private-only'))
  await dialog(page, '设置').getByText(shared, { exact: true }).waitFor()
})

function markers(root: string, key: string, global = false) {
  const skill = join(root, '.agents/skills', 'skill-' + key)
  mkdirSync(skill, { recursive: true })
  writeFileSync(
    join(skill, 'SKILL.md'),
    '---\nname: skill-' + key + '\ndescription: sample-' + key + '\n---\nbody',
  )
  writeFileSync(join(global ? join(root, '.trees') : root, 'AGENTS.md'), 'instructions-' + key)
}

async function projects(t: TestContext) {
  const { window, home, server, app } = await bench(t, undefined, { projectAccess: 'write' })
  const base = realpathSync(home)
  markers(base, 'shared', true)
  await add(app, shared, 'global')
  const root = (key: Label) => join(base, key, 'app')
  const seed = createWorkspaceOpener({ home, trusted: true, connections: [] })
  for (const key of labels) {
    markers(root(key), key)
    const sample = await seed(root(key))
    try {
      await add(sample, 'Catalog-' + key, 'project')
    } finally {
      await sample.close()
    }
  }
  const page = await window()
  await projectBadge(page, 'Atlas Web').click()
  await click(page, '关闭项目')
  await click(page, '确认关闭项目')
  await button(page, '重新打开 Atlas Web').waitFor()
  const open = (key: Label) => server.terminal(projectPath(root(key)), 'write')
  return { page, window, server, base, root, open }
}

// Directory refresh lists sessions with the project id but without a grant.
// Do not blanket-ignore GETs, workspace traffic, or errors during a dialog.
function background(request: Request) {
  const url = new URL(request.url())
  if (request.headers()['x-trees-grant']) return false
  if (request.method() === 'GET' && url.pathname === '/v1/sessions')
    return /^\?limit=500&archived=(true|false)$/.test(url.search)
  if (request.headers()['x-trees-workspace']) return false
  return (
    (request.method() === 'GET' && ['/v1/desktop', '/v1/events'].includes(url.pathname)) ||
    (request.method() === 'POST' && url.pathname === '/v1/windows/focus')
  )
}

test('[settings:matrix] 无项目、单项目与同名项目切换时遍历全局页签，核对实际内容和请求', async (t) => {
  const { page, open, server, base } = await projects(t)
  async function inspect(theme: string) {
    const global = (await server.desktop()).global
    assert.ok(global?.grant)
    const calls: Request[] = []
    function record(r: Request) {
      if (path(r).startsWith('/v1/') && !background(r)) calls.push(r)
    }
    page.on('request', record)
    const settings = dialog(page, '设置')
    await button(page, '设置').click()
    await settings.waitFor()
    const names = await tabs(settings)
    assert.deepEqual(names, ['外观', '语言', '模型', 'MCP', '插件'])
    for (const tab of names) {
      await controls(settings, tab).click()
      if (tab === '外观') {
        const saved = page.waitForResponse(
          (r) => path(r.request()).endsWith('/appearance') && r.request().method() === 'PUT',
        )
        await controls(settings, theme).click()
        assert.equal((await saved).status(), 200)
        await page
          .locator(theme === '深色' ? 'html[data-theme=dark]' : 'html[data-theme=light]')
          .waitFor()
      } else if (tab === '语言') {
        await controls(settings, 'English').waitFor()
      } else if (tab === '模型') {
        await controls(settings, '添加模型').waitFor()
        assert.equal(await controls(settings, '设为项目默认').count(), 0)
      } else if (tab === '插件') {
        await controls(settings, '导入插件').waitFor()
        for (const label of ['启用', '导入为项目私有', '重载', '停用'])
          assert.equal(await controls(settings, label).count(), 0)
      } else {
        await settings.getByText(shared, { exact: true }).waitFor()
        for (const label of ['启用', '测试连接', 'OAuth 授权'])
          assert.equal(await controls(settings, label).count(), 0)
      }
      const content = await settings.innerHTML()
      assert.ok(!content.includes(base))
      assert.doesNotMatch(
        content,
        /AGENTS\.md|skill-(shared|red|blue)|sample-(shared|red|blue)|Catalog-(red|blue)|改为只读|允许写入/,
      )
    }
    await page.keyboard.press('Escape')
    await settings.waitFor({ state: 'detached' })
    page.off('request', record)
    const operations = calls.map((r) => r.method() + ' ' + path(r))
    assert.ok(operations.includes('GET /v1/global/mcp'))
    assert.ok(operations.includes('GET /v1/global/plugins'))
    assert.ok(operations.includes('PUT /v1/global/appearance'))
    for (const request of calls) {
      assert.ok(path(request).startsWith('/v1/global/'), request.method() + ' ' + path(request))
      assert.equal(request.headers()['x-trees-workspace'], undefined)
      assert.equal(request.headers()['x-trees-grant'], global.grant)
    }
  }
  await inspect('深色')
  await open('red')
  await page.locator('.project.here').waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await inspect('浅色')
  await open('blue')
  await button(page, 'blue/app').waitFor()
  await page.locator('.project.here strong').filter({ hasText: 'red/app' }).waitFor()
  await inspect('深色')
  await click(page, 'blue/app')
  await page.locator('.project.here strong').filter({ hasText: 'blue/app' }).waitFor()
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  await inspect('浅色')
})

async function otherProject(page: Page, key: Label) {
  await button(page, 'blue/app').waitFor()
  const entry = button(page, '项目设置 ' + key + '/app')
  assert.equal(await entry.count(), 1)
  await entry.press('Enter')
  const settings = dialog(page, '项目设置')
  await settings.waitFor()
  return settings
}

test('[settings:sources] 从同名项目行查看各自的指令、技能和 MCP 来源，只向选定项目读取', async (t) => {
  const { page, open, root, base } = await projects(t)
  const red = await open('red')
  const blue = await open('blue')
  for (const key of labels) {
    const target = key === 'red' ? red : blue
    const other = key === 'red' ? 'blue' : 'red'
    const project = await otherProject(page, key)
    assert.deepEqual(await tabs(project), ['项目与技能', '模型', 'MCP', '插件'])
    const visible = (await project.innerText()).replace(/\s+/g, ' ')
    assert.ok(visible.includes(root(key)))
    assert.ok(visible.includes('全局 · ' + join(base, '.trees', 'AGENTS.md')))
    assert.ok(visible.includes('项目 · ' + join(root(key), 'AGENTS.md')))
    assert.ok(visible.includes('skill-shared · 全局'))
    assert.ok(visible.includes('skill-' + key + ' · 项目'))
    assert.ok(!visible.includes(root(other)) && !visible.includes('skill-' + other))
    await controls(project, '模型').click()
    assert.equal(await controls(project, '设为全局默认').count(), 0)
    assert.ok(await controls(project, '设为项目默认').count())
    const response = page.waitForResponse((r) => path(r.request()).endsWith('/mcp'))
    await controls(project, 'MCP').click()
    const request = (await response).request()
    assert.equal(path(request), '/v1/mcp')
    assert.equal(request.headers()['x-trees-workspace'], target.id)
    assert.equal(request.headers()['x-trees-grant'], target.grant)
    const local = project.getByRole('region', { name: 'Catalog-' + key, exact: true })
    const reusable = project.getByRole('region', { name: shared, exact: true })
    await local.getByText('本项目', { exact: true }).waitFor()
    await reusable.getByText('全局', { exact: true }).waitFor()
    assert.ok(!(await project.innerText()).includes('Catalog-' + other))
    const plugins = page.waitForResponse((r) => path(r.request()) === '/v1/plugins')
    await controls(project, '插件').click()
    const read = (await plugins).request()
    assert.equal(read.headers()['x-trees-workspace'], target.id)
    assert.equal(read.headers()['x-trees-grant'], target.grant)
    await project.getByText('仅允许直接执行本机命令的项目才能加载插件。').waitFor()
    assert.ok(await controls(project, '导入为项目私有').isDisabled())
    await page.keyboard.press('Escape')
    await project.waitFor({ state: 'detached' })
  }
  await page.locator('.project.here strong').filter({ hasText: 'red/app' }).waitFor()
})

test('[settings:grant] 双窗口在乙中修改甲的权限，迟到的旧授权请求不能修改任何项目', async (t) => {
  const { page, window, open, server, root } = await projects(t)
  const red = await open('red')
  const blue = await open('blue')
  const second = await window()
  const access = '/v1/workspaces/access'
  async function prepare(target: Page) {
    await click(target, 'blue/app')
    await target.locator('.project.here strong').filter({ hasText: 'blue/app' }).waitFor()
    const settings = await otherProject(target, 'red')
    await controls(settings, '改为只读').click()
    await dialog(target, '改为只读').getByText(root('red'), { exact: true }).waitFor()
  }
  await prepare(page)
  await prepare(second)
  // Hold the outgoing write, not the response. The real host must reject
  // the old grant even if the folder and access mode look identical again.
  const release = Promise.withResolvers<void>()
  const late = Promise.withResolvers<{ status: number; code: string }>()
  await page.route(
    '**' + access,
    async (route) => {
      await release.promise
      try {
        const response = await route.fetch()
        late.resolve({ status: response.status(), code: (await response.json()).code })
        await route.fulfill({ response })
      } catch (error) {
        late.reject(error)
      }
    },
    { times: 1 },
  )
  const sent = page.waitForRequest((r) => path(r) === access)
  try {
    await click(page, '确认改为只读')
    const old = await sent
    assert.equal(old.headers()['x-trees-workspace'], red.id)
    assert.equal(old.headers()['x-trees-grant'], red.grant)
    assert.deepEqual(old.postDataJSON(), { access: 'read', confirmed: true })
    const submitted = second.waitForResponse((r) => path(r.request()) === access)
    await click(second, '确认改为只读')
    const result = await submitted
    assert.equal(result.status(), 200)
    assert.equal(result.request().headers()['x-trees-workspace'], red.id)
    const after = (await server.desktop()).spaces
    assert.equal(after.find((s) => s.id === red.id)?.access, 'read')
    assert.equal(after.find((s) => s.id === blue.id)?.grant, blue.grant)
    await page.getByRole('status').filter({ hasText: 'red/app 已改为只读' }).waitFor()
    await button(page, '确认改为只读').waitFor({ state: 'hidden' })
    const restored = await open('red')
    assert.notEqual(restored.grant, red.grant)
  } finally {
    release.resolve()
  }
  assert.deepEqual(await late.promise, { status: 409, code: 'stale_grant' })
  const spaces = (await server.desktop()).spaces
  assert.equal(spaces.find((s) => s.id === red.id)?.access, 'write')
  assert.equal(spaces.find((s) => s.id === blue.id)?.access, 'write')
  assert.equal(spaces.find((s) => s.id === blue.id)?.grant, blue.grant)
})

test('[settings:late] 另一窗口关闭甲后，迟到的甲服务列表不能替换乙的设置', async (t) => {
  const { page, window, open, root } = await projects(t)
  const red = await open('red')
  await open('blue')
  const second = await window()
  await click(page, 'blue/app')
  const project = await otherProject(page, 'red')
  // Pause after the real body has been read. Aborting a pending HTTP request
  // would not exercise the case where its result has already reached the tab.
  const gate = await page.evaluateHandle(() => {
    const received = Promise.withResolvers<string[]>()
    const resume = Promise.withResolvers<void>()
    const read = Response.prototype.json
    Response.prototype.json = async function () {
      if (new URL(this.url).pathname !== '/v1/mcp') return read.call(this)
      Response.prototype.json = read
      const data = await read.call(this)
      received.resolve(data.servers.map((s: { name: string }) => s.name))
      await resume.promise
      return data
    }
    return { ready: received.promise, release: resume.resolve }
  })
  const reply = page.waitForResponse((r) => path(r.request()) === '/v1/mcp')
  await controls(project, 'MCP').click()
  assert.equal((await reply).request().headers()['x-trees-workspace'], red.id)
  assert.ok((await gate.evaluate((g) => g.ready)).includes('Catalog-red'))
  const owner = await otherProject(second, 'red')
  await controls(owner, '关闭项目').click()
  await dialog(second, '关闭项目').getByText(root('red'), { exact: true }).waitFor()
  await click(second, '确认关闭项目')
  await page.getByRole('status').filter({ hasText: '已关闭「red/app」的项目设置' }).waitFor()
  await project.waitFor({ state: 'detached' })
  await page.locator('.project.here .project-badge').click()
  const next = dialog(page, '项目设置')
  await next.getByText(root('blue'), { exact: true }).waitFor()
  await controls(next, 'MCP').click()
  await next.getByText('Catalog-blue', { exact: true }).waitFor()
  await gate.evaluate(async (g) => {
    g.release()
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
  const visible = await next.innerText()
  assert.ok(visible.includes('Catalog-blue'))
  assert.ok(!visible.includes('Catalog-red') && !visible.includes(root('red')))
})

test('[settings:context] 全局设置和子弹窗无法取得项目上下文，项目设置能取得指定目标', async (t) => {
  const { app, window } = await bench(t, undefined, { projectAccess: 'write' })
  await app.sessions.create({ name: 'Sandbox' })
  const page = await window()
  await button(page, '设置').waitFor()
  // Observe the real React providers at the dialog boundary. This in-memory
  // bundle leaves the workbench, the original Modal and the other tests intact.
  const bundle = await build({
    entryPoints: ['src/web/main.tsx'],
    write: false,
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'dialog-context',
        setup(builder) {
          builder.onResolve({ filter: /^\.\/ui\.tsx$/, namespace: 'file' }, () => ({
            path: 'ui',
            namespace: 'observe',
          }))
          builder.onLoad({ filter: /.*/, namespace: 'observe' }, () => ({
            loader: 'tsx',
            resolveDir: resolve('src/web'),
            contents: `
            import { createContext, useContext } from 'react'
            import * as ui from './ui.tsx'
            export * from './ui.tsx'
            // Hosts before #12 have no project settings provider.
            const Project = Reflect.get(ui,'ProjectSettingsContext') ?? createContext(null)
            export function Modal(props) {
              const site = useContext(ui.SiteContext)
              const tree = useContext(ui.TreeContext)
              const project = useContext(Project)
              const active = [site && 'site',tree && 'tree',project && 'project'].filter(Boolean)
              return <ui.Modal {...props}>
                <span hidden data-context={active.join(',')}/>
                {props.children}
              </ui.Modal>
            }
          `,
          }))
        },
      },
    ],
  })
  await page.route('**/app.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text }),
  )
  await page.reload()
  await page.getByRole('textbox', { name: '消息', exact: true }).waitFor()
  const contexts = (name: string) =>
    dialog(page, name).locator('[data-context]').getAttribute('data-context')
  await click(page, '设置')
  assert.equal(await contexts('设置'), '')
  await click(page, '断开本窗口')
  assert.equal(await contexts('断开本窗口'), '')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await click(page, '项目设置 Atlas Web')
  assert.equal(await contexts('项目设置'), 'project')
})
