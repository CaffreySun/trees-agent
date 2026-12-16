import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { button, click, launchBrowser, shot } from '../support/browser.ts'
import { frames, type Packet } from '../support/completions.ts'

test('正式命令行复用配对网页，项目指令、工具与草稿沿各自的项目边界生效', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-background-'))
  const first = join(home, '项目 A'),
    second = join(home, '项目 B')
  for (const path of [first, second]) mkdirSync(path)
  writeFileSync(join(first, 'AGENTS.md'), 'ALPHA_RULE')
  writeFileSync(join(second, 'AGENTS.md'), 'BETA_RULE')
  const packets: Packet[] = [],
    errors: string[] = []
  const token = 'isolated-test-credential'
  const checkEnvironment = 'printf done > approved.txt && printf "%s" "$PATH:$TMPDIR" > search.txt'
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
    TMPDIR: first,
    TREES_API_KEY: token,
    TREES_MODEL: 'fixture',
    TREES_BASE_URL: 'http://127.0.0.1:' + address.port,
    TREES_CONTEXT_WINDOW: '64000',
  }
  const command = async (cwd: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [resolve('dist/bin/trees-agent.js'), ...args],
      {
        env: { HOME: home, PATH: process.env.PATH, ...extra },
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
  await page.goto(url(await command(first, ['--write'], model)))
  const start = page.getByLabel('新会话任务')
  await start.fill('处理 A 的示例')
  await click(page, '开始任务')
  await page.getByText('写入核对完成', { exact: true }).waitFor()
  assert.equal(readFileSync(join(first, 'proof.txt'), 'utf8'), 'alpha')
  const editor = page.getByRole('textbox', { name: '消息', exact: true })
  await editor.fill('保留在 A 的内容')
  const output = await command(second)
  assert.match(output, /现有工作台/)
  assert.doesNotMatch(output, /pair=/)
  await page.locator('.welcome-project').getByText('项目 B').waitFor()
  await button(page, '项目只读').waitFor()
  await start.fill('核对 B 的工具')
  await click(page, '开始任务')
  await page.getByText('只读核对完成', { exact: true }).waitFor()
  assert.equal(packets.length, 3)
  assert.ok(packets[0].tools?.some((x) => x.function.name === 'write'))
  assert.ok(!packets[0].tools?.some((x) => x.function.name === 'bash'))
  assert.ok(!packets[2].tools?.some((x) => ['write', 'edit', 'bash'].includes(x.function.name)))
  assert.doesNotMatch(JSON.stringify(packets.slice(0, 2)), /BETA_RULE/)
  assert.match(JSON.stringify(packets[2]), /BETA_RULE/)
  assert.doesNotMatch(JSON.stringify(packets[2]), /ALPHA_RULE|保留在 A 的内容|处理 A 的示例/)
  assert.ok(!existsSync(join(second, 'proof.txt')))
  assert.match(await command(second, ['--allow-shell']), /现有工作台/)
  await button(page, '已启用本机命令').waitFor()
  await editor.fill('验证命令')
  await editor.press('Enter')
  await click(page, '检查待确认命令')
  await page.getByRole('dialog').getByText(checkEnvironment, { exact: true }).waitFor()
  assert.ok(!existsSync(join(second, 'approved.txt')))
  await click(page, '仅允许这一次')
  await page.getByText('写入核对完成', { exact: true }).waitFor()
  assert.equal(readFileSync(join(second, 'approved.txt'), 'utf8'), 'done')
  const search = readFileSync(join(second, 'search.txt'), 'utf8')
  assert.ok(!search.includes(first), '命令环境不能继承首个项目的私有工具路径或临时文件目录')
  assert.ok(search.includes('/usr/bin'))
  assert.ok(!existsSync(join(first, 'approved.txt')))
  assert.match(await command(first), /现有工作台/)
  await button(page, '项目可读写').waitFor()
  assert.equal(await editor.inputValue(), '保留在 A 的内容')
  assert.equal(page.context().pages().length, 1)
  await shot(page, 'installed-projects')
  const another = await page.context().newPage()
  await another.goto(url(await command(second, ['--new-window'])))
  await button(another, '已启用本机命令').waitFor()
  await button(page, '项目可读写').waitFor()
  assert.ok(!JSON.stringify(packets).includes(token))
  assert.ok(!readFileSync(join(home, '.trees', 'recent.json'), 'utf8').includes(token))
  assert.deepEqual(errors, [])
})
