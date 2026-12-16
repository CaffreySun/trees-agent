import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { button, click, launchBrowser } from '../support/browser.ts'
import { localProfile } from '../support/model.ts'

test('命令行启动正式构建，工作台选择技能，真实模型按项目约定取文件，停机后无密钥回查', {
  timeout: 150000,
}, async (t) => {
  const { model, baseUrl, apiKey, contextWindow } = localProfile()
  const protocol = process.env.TREES_REASONING
  const home = mkdtempSync(join(tmpdir(), 'trees-cli-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const workspace = join(home, 'sample'),
    skill = join(workspace, '.agents', 'skills', 'check')
  mkdirSync(skill, { recursive: true })
  const files = [
    [join(workspace, 'AGENTS.md'), '项目代号是 FIR9。核对时使用项目代号，禁止修改任何文件。'],
    [join(skill, 'SKILL.md'), '---\nname: 核对\ndescription: 读取测试票据\n---\n本次技能代号为 LIME8。'],
    [join(workspace, 'ticket.txt'), '本票据的文件校验值为 R527。'],
  ] as const
  for (const [path, text] of files) writeFileSync(path, text)
  const browser = await launchBrowser()
  t.after(() => browser.close())
  const child = spawn(
    process.execPath,
    [
      'dist/bin/trees-agent.js',
      '--workspace',
      workspace,
      '--port',
      '0',
      '--calls',
      '5',
      '--read-only',
      '--single-workspace',
    ],
    {
      env: {
        HOME: home,
        PATH: process.env.PATH,
        TREES_API_KEY: apiKey,
        TREES_MODEL: model,
        TREES_REASONING: protocol,
        TREES_BASE_URL: baseUrl,
        TREES_CONTEXT_WINDOW: contextWindow?.toString(),
        TREES_OUTPUT_TOKENS: '1024',
      },
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  )
  const exit = once(child, 'close')
  const output = createInterface({ input: child.stdout })
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  }
  t.signal.addEventListener('abort', stop, { once: true })
  try {
    let url = ''
    for await (const line of output) {
      if (/^http:\/\/127\.0\.0\.1:\d+\/#pair=/.test(line)) {
        url = line
        break
      }
    }
    assert.ok(url, '未获得工作台入口')
    const page = await browser.newPage({ locale: 'zh-CN' })
    await page.goto(url)
    await button(page, '项目只读').waitFor()
    if (protocol === 'deepseek') {
      await click(page, '设置')
      await click(page, '模型')
      await click(page, '测试连接')
      const probe = page.getByRole('dialog', { name: '测试模型连接' })
      await probe.getByLabel('思考等级', { exact: true }).selectOption('off')
      await click(page, '发送测试')
      await probe.getByText(/已收到模型回复/).waitFor({ timeout: 35000 })
      await click(page, '完成')
      await page.keyboard.press('Escape')
      t.diagnostic('项目只读，显式关闭思考，固定短提示已收到文字回复。')
    }
    await click(page, '新建会话')
    assert.equal(new URL(page.url()).hash, '')
    await page.getByLabel('会话名称').fill('项目核对')
    await click(page, '创建会话')
    const input = page.getByRole('textbox', { name: '消息', exact: true })
    if (protocol === 'deepseek') {
      const effort = page.locator('.compose').getByLabel('思考等级', { exact: true })
      await effort.selectOption('low')
      await page.waitForFunction(
        () => document.querySelector<HTMLSelectElement>('.compose select')?.value === 'low',
      )
    }
    await input.fill(
      '只调用一次 read 读取 ticket.txt。按项目指令和我选定的技能，只回复一行 项目代号/技能代号/文件校验值，替换为实际的值。禁止其他操作。 /核',
    )
    await page.getByText('项目 · 读取测试票据').waitFor()
    await input.press('Enter')
    await input.press('Enter')
    await page
      .locator('.reading')
      .filter({ hasText: /FIR9\s*\/\s*LIME8\s*\/\s*R527/ })
      .first()
      .waitFor({ timeout: 90000 })
    await button(page, '停止分支').waitFor({ state: 'hidden' })
    await page.close()
  } finally {
    stop()
    await exit
  }
  assert.equal(child.exitCode, 0)
  const reopened = await openTrees({ home, workspace, trusted: true })
  try {
    const { items } = await reopened.sessions.list()
    assert.equal(items.length, 1)
    const session = await reopened.sessions.open(items[0].id)
    const rows = await session.history({ current: session.initialBranchId })
    assert.ok(!JSON.stringify(rows).includes(apiKey))
    assert.equal(rows[0].skills?.length, 1)
    if (protocol === 'deepseek') {
      for (const r of rows.filter((x) => x.kind === 'response'))
        assert.equal((await session.turn(r.id)).thinking, 'low')
      t.diagnostic('工作台切为低档，停机后所有响应均保留本轮等级。')
    }
    const calls = rows.flatMap((r) => r.calls ?? [])
    assert.deepEqual(
      calls.map((c) => [c.name, c.state]),
      [['read', 'done']],
    )
    assert.match(calls[0].text ?? '', /R527/)
    assert.match(rows.at(-1)?.text ?? '', /FIR9\s*\/\s*LIME8\s*\/\s*R527/)
    assert.equal((await session.snapshot()).branches[0].state, 'idle')
    assert.deepEqual(readdirSync(workspace).sort(), ['.agents', 'AGENTS.md', 'ticket.txt'])
    for (const [path, text] of files) assert.equal(readFileSync(path, 'utf8'), text)
    t.diagnostic('一次读文件，项目、技能与文件三个值均可在重开后核验。')
  } finally {
    await reopened.close()
  }
})
