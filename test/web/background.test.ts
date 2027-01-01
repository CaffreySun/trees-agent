import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type TestContext, test } from 'node:test'
import { promisify } from 'node:util'
import {
  button,
  chooseLevel,
  chooseModel,
  click,
  createSession,
  launchBrowser,
  projectBadge,
  shot,
} from '../support/browser.ts'
import { frames, type Packet } from '../support/completions.ts'

async function desktopTest(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'trees-desktop-'))
  const cli = async (cwd: string, ...args: string[]) => {
    const result = await promisify(execFile)(
      process.execPath,
      [resolve('dist/bin/trees-agent.js'), ...args],
      {
        env: { HOME: home, PATH: process.env.PATH, LANG: 'zh_CN.UTF-8' },
        cwd,
        timeout: 15000,
      },
    )
    return result.stdout
  }
  const browser = await launchBrowser()
  t.after(async () => {
    try {
      await cli(home, '--stop')
    } finally {
      await browser.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  async function launch(first = false) {
    const output = await cli(home)
    const url = output.split('\n').find((line) => line.startsWith('http://127.0.0.1:'))
    assert.ok(url)
    assert.equal(new URL(url).search, '')
    await page.goto(url)
    const intro = page.getByRole('heading', { name: '打开一个项目' })
    if (first) await intro.waitFor()
    else {
      await page.getByRole('complementary', { name: '工作区导航' }).waitFor()
      assert.equal(await intro.count(), 0)
    }
    await page.waitForFunction(() => !location.hash)
    assert.match(await cli(home, '--status'), /0 个项目/)
  }
  async function saveModel() {
    await click(page, '配置模型')
    await click(page, 'DeepSeek')
    await page.getByLabel('deepseek-flash', { exact: true }).check()
    const sampleKey = 'in-memory-fixture-only'
    await page.getByLabel('API 密钥', { exact: true }).fill(sampleKey)
    await click(page, '添加 1 个模型')
    await page.getByText('DeepSeek / deepseek-flash', { exact: true }).waitFor()
    assert.equal(await button(page, '设为项目默认').count(), 0)
    assert.equal(await page.content().then((html) => html.includes(sampleKey)), false)
    await click(page, '设为全局默认')
    await button(page, '取消全局默认').waitFor()
    assert.ok(readFileSync(join(home, '.trees', 'settings.json'), 'utf8').includes(sampleKey))
    await page.keyboard.press('Escape')
    await button(page, '管理模型').waitFor()
    assert.match(await cli(home, '--status'), /0 个项目/)
  }
  async function upgrade(target = page) {
    await cli(home, '--stop')
    // Control only the announced version. The new process must still accept
    // the saved login and serve the real directory data.
    const ready = Promise.withResolvers<void>()
    await target.route('**/v1/desktop', async (route) => {
      await ready.promise
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: { ...(await response.json()), serviceVersion: 'test-upgrade' },
      })
    })
    await cli(home, '--no-open')
    ready.resolve()
  }
  return { home, page, cli, launch, saveModel, errors, upgrade }
}

test('后台重启沿用地址，原标签页自动恢复，已登录浏览器只用地址也能重新打开', async (t) => {
  const { home, page, cli, launch, errors } = await desktopTest(t)
  await launch(true)
  const address = page.url()
  await cli(home, '--stop')
  const restart = await cli(home, '--no-open')
  assert.ok(restart.includes(address + '#pair='))
  await page.getByRole('complementary', { name: '工作区导航' }).waitFor()
  await button(page, '添加项目').waitFor()
  assert.equal(await page.getByLabel('打开链接').count(), 0)
  await page.goto('about:blank')
  await page.goto(address)
  await button(page, '添加项目').waitFor()
  assert.deepEqual(errors, [])
})

test('退出此浏览器撤销同一登录的全部标签页，其他浏览器及其登录保留', async (t) => {
  const { home, page, cli, launch, errors } = await desktopTest(t)
  await launch(true)
  const address = page.url()
  // Another browser profile starts signed out. Pin its language so the labels
  // below don't depend on the machine running the tests.
  const other = await page.context().browser()?.newContext({ locale: 'zh-CN' })
  const second = await other?.newPage()
  assert.ok(second)
  second.setDefaultTimeout(5000)
  await second.goto(address)
  await second.getByLabel('打开链接').waitFor()
  const url = (await cli(home, '--no-open')).match(/^http:.*$/m)?.[0]
  assert.ok(url)
  await second.getByLabel('打开链接').fill(url)
  await click(second, '连接')
  await button(second, '设置').waitFor()
  const sibling = await page.context().newPage()
  await sibling.goto(address)
  await button(sibling, '设置').waitFor({ timeout: 5000 })
  await click(page, '设置')
  await click(page, '退出此浏览器')
  await click(page, '确认退出')
  for (const tab of [page, sibling]) {
    await tab.getByLabel('打开链接').waitFor({ timeout: 5000 })
    await tab.reload()
    await tab.getByLabel('打开链接').waitFor({ timeout: 5000 })
  }
  await second.reload()
  await button(second, '设置').waitFor()
  assert.deepEqual(errors, [])
})

test('已登录的空工作台连上新版后自动加载网页，只用原地址且不再索取票据', async (t) => {
  const { page, upgrade, launch, errors } = await desktopTest(t)
  await launch(true)
  const address = page.url()
  let paired = 0
  page.on('request', (r) => {
    if (r.url().endsWith('/v1/pair')) paired++
  })
  await Promise.all([page.waitForEvent('domcontentloaded'), upgrade()])
  await button(page, '添加项目').waitFor()
  assert.equal(page.url(), address)
  assert.equal(paired, 0)
  assert.deepEqual(errors, [])
})

test('只配过模型，没有项目或临时密钥也进入常规工作台', async (t) => {
  const { home, page, cli, launch, saveModel, errors } = await desktopTest(t)
  await launch(true)
  await saveModel()
  await button(page, '切换导航').waitFor()
  await cli(home, '--stop')
  await launch()
  await button(page, '管理模型').waitFor()
  await button(page, '添加项目').waitFor()
  assert.equal(await page.getByText('最近打开', { exact: true }).count(), 0)
  await shot(page, 'desktop-model-only')
  await click(page, '管理模型')
  await page.getByText('DeepSeek / deepseek-flash', { exact: true }).waitFor()
  await page
    .getByText(/已配置密钥/)
    .first()
    .waitFor()
  assert.equal(await page.getByText(/缺少密钥/).count(), 0)
  await button(page, '更新密钥').waitFor()
  assert.deepEqual(errors, [])
})

test('网页只信任一次，重启和升级后自动回到原会话，保留当前窗口草稿', async (t) => {
  const { home, page, cli, launch, saveModel, errors, upgrade } = await desktopTest(t)
  const project = join(home, '我的项目')
  const other = join(home, '不应被打开')
  mkdirSync(project)
  mkdirSync(other)
  await launch(true)
  await shot(page, 'desktop-empty')
  await page.setViewportSize({ width: 360, height: 740 })
  await shot(page, 'desktop-small')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360)
  await click(page, '设置')
  assert.equal(await button(page, '项目与技能').count(), 0)
  const resume = Promise.withResolvers<void>()
  const desktop = '**/v1/desktop'
  await page.route(desktop, async (route) => {
    await resume.promise
    await route.continue()
  })
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/v1/global/appearance') && r.status() === 200,
  )
  try {
    await click(page, '深色')
    await saved
    await page.getByText('自动保存，适用于所有工作区').waitFor()
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1280, height: 800 })
    await button(page, '切换导航').waitFor()
    await click(page, '添加项目')
    await page.getByLabel('项目目录').waitFor()
    await shot(page, 'desktop-add')
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
  } finally {
    resume.resolve()
    await page.unrouteAll({ behavior: 'wait' })
  }
  await page.getByLabel('项目目录').fill('~/我的项目')
  await click(page, '核对目录')
  await button(page, '信任并打开').waitFor()
  await shot(page, 'desktop-confirm')
  assert.match(await cli(home, '--status'), /0 个项目/)
  assert.match(await cli(other), /复用现有工作台/)
  await click(page, '信任并打开')
  await projectBadge(page, '我的项目').filter({ hasText: '已信任' }).waitFor()
  await page.waitForSelector('html[data-theme=dark]')
  await shot(page, 'desktop-session')
  await createSession(page, '第一棵会话树')
  const pageRow = page.locator('.nav .session-row').filter({ hasText: '第一棵会话树' })
  await pageRow.waitFor()
  await pageRow.click()
  await page.locator('.top').getByText('第一棵会话树').waitFor()
  const output = await cli(other)
  assert.match(output, /复用现有工作台/)
  assert.doesNotMatch(output, /pair=/)
  assert.match(await cli(home, '--status'), /1 个项目\s+.*我的项目.*已信任/)
  assert.doesNotMatch(readFileSync(join(home, '.trees', 'recent.json'), 'utf8'), /不应被打开/)
  await click(page, '已信任')
  await click(page, '关闭项目')
  await click(page, '确认关闭项目')
  await button(page, '重新打开 我的项目').waitFor()
  await cli(home, '--stop')
  await cli(home, '--no-open')
  await page.waitForSelector('html[data-theme=dark]')
  await button(page, '重新打开 我的项目').waitFor()
  assert.match(await cli(home, '--status'), /0 个项目/)
  assert.equal(await button(page, '第一棵会话树').count(), 0)
  await shot(page, 'desktop-recent')
  await saveModel()
  await click(page, '打开项目')
  await button(page, '已信任').waitFor()
  assert.equal(await button(page, '信任并打开').count(), 0)
  assert.match(await cli(home, '--status'), /已信任 · 可读写，直接执行本机命令/)
  await click(page, '设置')
  await click(page, '模型')
  await page.getByText('DeepSeek / deepseek-flash', { exact: true }).waitFor()
  await shot(page, 'desktop-project-model')
  assert.equal(await button(page, '设为项目默认').count(), 0)
  await button(page, '退出此浏览器').waitFor()
  await page.keyboard.press('Escape')
  await click(page, '项目设置 我的项目')
  await click(page, '模型')
  await page.getByText('DeepSeek / deepseek-flash', { exact: true }).waitFor()
  assert.equal(await button(page, '设为项目默认').isDisabled(), false)
  await page.keyboard.press('Escape')
  await page.locator('.top').getByText('第一棵会话树').waitFor()
  const editor = page.getByRole('textbox', { name: '消息', exact: true })
  await editor.fill('只保留草稿，不发送')
  await chooseModel(page, 'deepseek-flash')
  await chooseLevel(page, '轻度')
  assert.equal(await editor.inputValue(), '只保留草稿，不发送')
  const popup = page.waitForEvent('popup')
  await click(page, '在新窗口打开')
  const otherTab = await popup
  await otherTab.locator('.top').getByText('第一棵会话树').waitFor({ timeout: 5000 })
  assert.ok(otherTab.url() === new URL('/', page.url()).href)
  await otherTab.close()
  await Promise.all([page.waitForResponse((r) => r.url().endsWith('/snapshot') && r.ok()), upgrade()])
  await button(page, '已信任').waitFor()
  assert.equal(await button(page, '信任并打开').count(), 0)
  await editor.waitFor()
  assert.equal(await editor.inputValue(), '只保留草稿，不发送')
  assert.deepEqual(errors, [])
})

test('后台重启后新窗口恢复项目顺序及非最新会话的子分支，升级重连后仍选中它', async (t) => {
  const { home, page, cli, launch, errors, upgrade } = await desktopTest(t)
  await launch(true)
  const address = page.url()
  for (const name of ['项目甲', '项目乙', '项目丙']) {
    const root = join(home, name)
    mkdirSync(root)
    await click(page, '添加项目')
    await page.getByLabel('项目目录').fill(root)
    await click(page, '核对目录')
    await click(page, '信任并打开')
    await button(page, name).waitFor()
  }
  await click(page, '项目乙')
  const create = async (name: string) => {
    await createSession(page, name, '项目乙')
    const row = page.locator('.nav .session-row').filter({ hasText: name })
    await row.waitFor()
    await row.click()
    await page.locator('.top').getByText(name, { exact: true }).waitFor()
  }
  await create('原会话')
  await click(page, '分支操作')
  await click(page, '新建分支')
  await page.getByLabel('分支名称').fill('上次核对的位置')
  await click(page, '创建分支')
  const heading = { name: '上次核对的位置', exact: true, level: 1 }
  await page.getByRole('heading', heading).waitFor()
  await create('更新的会话')
  await click(page, '项目甲')
  await page.locator('.project.here strong').filter({ hasText: '项目甲' }).waitFor()
  const stored = page.waitForResponse(
    (r) => r.url().endsWith('/workspaces/location') && r.ok() && !!r.request().postDataJSON().branch,
  )
  await click(page, '原会话')
  await page.getByRole('heading', heading).waitFor()
  await stored
  const context = page.context()
  await page.close()
  await cli(home, '--stop')
  await cli(home, '--no-open')
  const tab = await context.newPage()
  tab.setDefaultTimeout(6000)
  await tab.goto(address)
  const verify = async () => {
    await tab.getByRole('heading', heading).waitFor()
    await tab.locator('.top').getByText('原会话', { exact: true }).waitFor()
    assert.deepEqual(await tab.locator('aside .project button.grow').allTextContents(), [
      '项目甲',
      '项目乙',
      '项目丙',
    ])
    assert.equal(await tab.locator('aside .project.here button.grow').textContent(), '项目乙')
    assert.equal(await button(tab, '信任并打开').count(), 0)
  }
  await verify()
  await Promise.all([tab.waitForEvent('domcontentloaded'), upgrade(tab)])
  await verify()
  assert.deepEqual(errors, [])
})

test('正式命令行复用配对网页，项目指令、工具与草稿相互独立，能使用后台启动后安装的用户工具', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-background home-'))
  const first = join(home, '项目 A'),
    second = join(home, '项目 B')
  for (const path of [first, second]) mkdirSync(path)
  writeFileSync(join(first, 'AGENTS.md'), 'ALPHA_RULE')
  writeFileSync(join(second, 'AGENTS.md'), 'BETA_RULE')
  const packets: Packet[] = [],
    errors: string[] = []
  const token = 'isolated-test-credential'
  const checkEnvironment =
    'printf "%s" "$PATH:$TMPDIR" > search.txt && ' +
    'printf "%s" "$SSH_AUTH_SOCK|$AWS_PROFILE|$TREES_API_KEY|$TREES_KEY_PROBE" > env.txt && ' +
    '(trees-local && trees-cargo && trees-go) | cat > approved.txt && ' +
    'mkdir -p newdir && printf new > newdir/file.txt'
  const local = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token || req.url !== '/v1/chat/completions') {
      errors.push('unknown target or credentials')
      res.writeHead(400)
      res.end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const data: Packet = JSON.parse(Buffer.concat(chunks).toString())
    packets.push(data)
    const text = JSON.stringify(data.messages)
    const alpha = text.includes('ALPHA_RULE')
    const hasTool = data.messages.some((m) => m.role === 'tool')
    const command = checkEnvironment
    const output = hasTool
      ? frames('写入核对完成')
      : alpha
        ? frames('', [{ name: 'write', args: { path: 'proof.txt', content: 'alpha' } }])
        : data.tools?.some((tool) => tool.function.name === 'bash')
          ? frames('', [{ name: 'bash', args: { command } }])
          : frames('只读核对完成')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(await output.text())
  })
  await new Promise<void>((done) => local.listen(0, '127.0.0.1', done))
  const address = local.address()
  assert.ok(address && typeof address === 'object')
  const model = {
    PATH: join(first, 'private-bin') + ':' + process.env.PATH,
    TMPDIR: join(home, 'terminal-tmp'),
    SSH_AUTH_SOCK: join(home, 'agent.sock'),
    AWS_PROFILE: 'fixture-profile',
    TREES_API_KEY: token,
    TREES_KEY_PROBE: token,
    TREES_MODEL: 'fixture',
    TREES_BASE_URL: 'http://127.0.0.1:' + address.port,
    TREES_CONTEXT_WINDOW: '64000',
  }
  const command = async (cwd: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [resolve('dist/bin/trees-agent.js'), ...args],
      {
        env: { HOME: home, PATH: process.env.PATH, LANG: 'zh_CN.UTF-8', ...extra },
        cwd,
        timeout: 15000,
      },
    )
    assert.ok(!stdout.includes(token))
    return stdout
  }
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined
  t.after(async () => {
    try {
      await command(home, ['--stop'])
    } finally {
      await browser?.close()
      local.closeAllConnections()
      local.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
  browser = await launchBrowser()
  function url(output: string) {
    const opening = output.split('\n').find((line) => line.startsWith('http://127.0.0.1:'))
    assert.ok(opening)
    return opening
  }
  const context = await browser.newContext({ locale: 'zh-CN' })
  const page = await context.newPage()
  page.setDefaultTimeout(7000)
  page.on('pageerror', (e) => errors.push(e.message))
  const previousUmask = process.umask(0o022)
  const launch = command(first, ['.', '--write'], model).finally(() => process.umask(previousUmask))
  await page.goto(url(await launch))
  const start = page.getByRole('textbox', { name: '消息', exact: true })
  await start.waitFor()
  await start.fill('处理 A 的示例')
  await click(page, '发送消息')
  await page.getByText('写入核对完成', { exact: true }).waitFor()
  assert.equal(readFileSync(join(first, 'proof.txt'), 'utf8'), 'alpha')
  const editor = page.getByRole('textbox', { name: '消息', exact: true })
  await editor.fill('保留在 A 的内容')
  const output = await command(second, ['.'])
  assert.match(output, /现有工作台/)
  assert.doesNotMatch(output, /pair=/)
  await page.locator('.project.here strong').filter({ hasText: '项目 B' }).waitFor()
  await projectBadge(page, '项目 B').filter({ hasText: '只读' }).waitFor()
  await start.fill('核对 B 的工具')
  await click(page, '发送消息')
  await page.getByText('只读核对完成', { exact: true }).waitFor()
  assert.equal(packets.length, 3)
  assert.ok(packets[0].tools?.some((x) => x.function.name === 'write'))
  assert.ok(!packets[0].tools?.some((x) => x.function.name === 'bash'))
  assert.ok(!packets[2].tools?.some((x) => ['write', 'edit', 'bash'].includes(x.function.name)))
  assert.doesNotMatch(JSON.stringify(packets.slice(0, 2)), /BETA_RULE/)
  assert.match(JSON.stringify(packets[2]), /BETA_RULE/)
  assert.doesNotMatch(JSON.stringify(packets[2]), /ALPHA_RULE|保留在 A 的内容|处理 A 的示例/)
  assert.ok(!existsSync(join(second, 'proof.txt')))
  assert.match(await command(second, ['.', '--allow-shell']), /现有工作台/)
  await button(page, '已启用本机命令').waitFor()
  // Install after both the service and this project's command tools are running.
  for (const [directory, name] of [
    ['.local/bin', 'local'],
    ['.cargo/bin', 'cargo'],
    ['go/bin', 'go'],
  ]) {
    const bin = join(home, directory)
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'trees-' + name), '#!/bin/sh\necho ' + name + '\n', { mode: 0o700 })
  }
  writeFileSync(join(home, '.local/bin/cat'), '#!/bin/sh\necho shadow\n', { mode: 0o700 })
  await editor.fill('验证命令')
  await editor.press('Enter')
  await click(page, '检查待确认命令')
  await page.getByRole('dialog').getByText(checkEnvironment, { exact: true }).waitFor()
  assert.ok(!existsSync(join(second, 'approved.txt')))
  assert.ok(!existsSync(join(second, 'search.txt')))
  await click(page, '仅允许这一次')
  await page.getByText('写入核对完成', { exact: true }).waitFor()
  assert.equal(readFileSync(join(second, 'approved.txt'), 'utf8'), 'local\ncargo\ngo\n')
  assert.equal(
    readFileSync(join(second, 'env.txt'), 'utf8'),
    join(home, 'agent.sock') + '|fixture-profile|' + token + '|' + token,
  )
  const search = readFileSync(join(second, 'search.txt'), 'utf8')
  assert.ok(!search.includes(first), '命令环境不能继承首个项目的私有工具路径')
  assert.ok(!search.includes(second), '不把命令所在的项目加入工具搜索路径')
  assert.ok(search.includes('/usr/bin'))
  if (process.platform !== 'win32') assert.ok(search.includes(join(home, 'terminal-tmp')))
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(second, 'newdir')).mode & 0o777, 0o777 & ~0o022)
    assert.equal(statSync(join(second, 'newdir', 'file.txt')).mode & 0o777, 0o666 & ~0o022)
    assert.equal(statSync(join(first, 'proof.txt')).mode & 0o777, 0o666 & ~0o022)
    assert.equal(statSync(join(home, '.trees')).mode & 0o077, 0)
    for (const name of readdirSync(join(home, '.trees'), { recursive: true, encoding: 'utf8' })) {
      const path = join(home, '.trees', name)
      assert.equal(statSync(path).mode & 0o077, 0, name)
    }
  }
  assert.ok(!existsSync(join(first, 'approved.txt')))
  assert.match(await command(first, ['.']), /现有工作台/)
  await button(page, '项目可读写').waitFor()
  assert.equal(await editor.inputValue(), '保留在 A 的内容')
  assert.equal(page.context().pages().length, 1)
  await shot(page, 'installed-projects')
  const another = await page.context().newPage()
  await another.goto(url(await command(second, ['.', '--new-window'])))
  await another.getByRole('textbox', { name: '消息', exact: true }).waitFor()
  await projectBadge(another, '项目 B').filter({ hasText: '命令' }).waitFor()
  await button(page, '项目可读写').waitFor()
  assert.ok(!JSON.stringify(packets).includes(token))
  assert.ok(!readFileSync(join(home, '.trees', 'recent.json'), 'utf8').includes(token))
  assert.deepEqual(errors, [])
})
