import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  bench,
  button,
  chooseLevel,
  chooseModel,
  click,
  projectBadge,
  shot,
} from '../support/browser.ts'
import { frames } from '../support/completions.ts'

test('自动重试可调整次数和间隔，临时故障后按当前 Max 自动恢复，草稿与会话不重复', async (t) => {
  const { app, window, provider } = await bench(
    t,
    (_, i) => (i === 0 ? new Response('busy', { status: 503 }) : frames('自动恢复成功')),
    {
      connections: [
        {
          id: 'flash',
          provider: 'DemoGW',
          model: 'demo-lab/deepseek-v4.1-flash',
          baseUrl: 'http://127.0.0.1:1234/v1',
          apiKey: 'fake',
          maxTokens: 4096,
        },
      ],
    },
  )
  await app.sessions.create({ name: '重试' })
  const page = await window()
  await click(page, '设置')
  await click(page, '模型')
  await click(page, '自动重试')
  await page.getByLabel('最多重试次数').fill('2')
  await page.getByLabel('重试间隔（秒）').fill('1')
  await shot(page, 'retry-settings')
  await click(page, '保存设置')
  await page.getByText('最多 2 次 · 间隔 1 秒').waitFor()
  await page.keyboard.press('Escape')
  await chooseLevel(page, 'Max')
  const editor = page.getByRole('textbox', { name: '消息', exact: true })
  await editor.fill('查询状态')
  await editor.press('Enter')
  await page.getByText(/等待 1 秒后重试（1\/2）/).waitFor()
  await shot(page, 'retry-live')
  await editor.fill('下一条草稿')
  await page.getByText('自动恢复成功').waitFor()
  assert.equal(await editor.inputValue(), '下一条草稿')
  assert.equal(provider.packets.length, 2)
  assert.deepEqual(provider.packets[0], provider.packets[1])
  assert.match(JSON.stringify(provider.packets[0]), /"reasoning_effort":"max"/)
})

test('首次配置直接选择服务商，勾选多个模型共用一次授权，后续能增补并成组清除', async (t) => {
  const { window, app } = await bench(t, undefined, { connections: [] })
  const page = await window()
  await click(page, '配置模型')
  await button(page, 'DeepSeek').waitFor()
  await page.mouse.move(0, 0)
  await shot(page, 'directory')
  await click(page, 'DeepSeek')
  await page.getByLabel('deepseek-flash', { exact: true }).check()
  await page.getByLabel('deepseek-v4-pro', { exact: true }).check()
  await page.mouse.move(0, 0)
  await shot(page, 'provider')
  await page.getByLabel('API 密钥', { exact: true }).fill('sk-fake-in-memory')
  await click(page, '添加 2 个模型')
  await page.getByText('DeepSeek / deepseek-v4-pro', { exact: true }).waitFor()
  assert.doesNotMatch(await page.content(), /sk-fake-in-memory/)
  assert.equal((await app.workspace()).connections.length, 2)
  await shot(page, 'models')
  await click(page, '清除密钥')
  await page.getByText(/同时影响 2 个模型/).waitFor()
  await click(page, '确认清除')
  await page
    .getByText(/缺少密钥/)
    .first()
    .waitFor()
  assert.ok((await app.workspace()).connections.every((m) => !m.available))
  await click(page, '更新密钥')
  await page.getByLabel('API 密钥', { exact: true }).fill('sk-fake-new')
  await click(page, '确认更新')
  await page
    .getByText(/已配置密钥/)
    .first()
    .waitFor()
  assert.ok((await app.workspace()).connections.every((m) => m.available))
})

test('未知网关别名可以从推理等级直接设置，编辑后无需重新添加或输入密钥', async (t) => {
  const { app, window, provider } = await bench(t, undefined, { connections: [] })
  await app.settings.addConnection(
    {
      id: 'test-m',
      provider: 'DemoGW',
      model: 'alias',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: 'fictional-test',
      maxTokens: 4096,
    },
    true,
  )
  await app.settings.setDefault('test-m', 'project', (await app.workspace()).version)
  const page = await window(390)
  await click(page, '切换模型')
  await click(page, '推理等级')
  await page.getByLabel('此模型的思考方式').selectOption('deepseek')
  await shot(page, 'edit-alias')
  const saved = page.waitForResponse((r) => r.url().endsWith('/connections/model') && r.ok())
  await click(page, '保存设置')
  const edit = (await saved).request()
  assert.equal(new URL(edit.url()).pathname, '/v1/global/connections/model')
  assert.equal(edit.headers()['x-trees-workspace'], undefined)
  await button(page, '切换模型').filter({ hasText: '高' }).waitFor()
  await chooseLevel(page, 'Max')
  const { connections } = await app.workspace()
  assert.equal(connections.length, 1)
  assert.equal(connections[0].available, true)
  assert.equal(provider.packets.length, 0)
})
test('模型菜单只展示服务商和模型，支持搜索、键盘操作，切换推理等级不发送草稿', async (t) => {
  const service = {
    provider: 'DemoGW',
    baseUrl: 'http://127.0.0.1:3425/v1',
    apiKey: 'fixture-only',
    maxTokens: 4096,
  }
  const { window, provider, app } = await bench(t, undefined, {
    connections: [
      { ...service, id: 'first', model: 'demo-lab/deepseek-v4.1-flash', reasoning: 'effort' },
      { ...service, id: 'second', model: 'codex/gpt-6-luna' },
      { ...service, id: 'third', model: 'codex/gpt-6.3-astra', reasoning: 'effort-5' },
      { ...service, id: 'last', model: 'other-chat', provider: '本机' },
    ],
  })
  const page = await window(1180)
  const task = page.getByRole('textbox', { name: '消息', exact: true })
  await task.fill('保留在输入框，不要发送')
  const trigger = button(page, '切换模型')
  const search = page.getByRole('searchbox', { name: '搜索模型或提供商' })
  const panel = page.getByRole('group', { name: '模型与推理等级', exact: true })
  assert.doesNotMatch(await page.locator('.welcome').innerHTML(), /127\.0\.0\.1/)
  await trigger.click()
  await button(page, '模型').waitFor()
  assert.equal(await panel.getByRole('button').count(), 2)
  await page.mouse.move(0, 0)
  await shot(page, 'picker-home')
  await click(page, '模型')
  await search.waitFor()
  assert.ok(await search.evaluate((input) => input === document.activeElement))
  assert.doesNotMatch(await panel.innerHTML(), /127\.0\.0\.1|first|third/)
  assert.equal(await panel.getByText('DemoGW', { exact: true }).count(), 1)
  assert.equal(await button(page, 'demo-lab/deepseek-v4.1-flash').getAttribute('aria-pressed'), 'true')
  await page.mouse.move(0, 0)
  await shot(page, 'picker-models')
  await search.fill('missing')
  await page.getByText('没有匹配的模型').waitFor()
  await search.press('Enter')
  await click(page, '清空搜索')
  await search.fill('demOGW')
  assert.equal(await button(page, 'other-chat').count(), 0)
  await search.fill('  demOGW  6.3-AStrA ')
  assert.equal(await button(page, 'codex/gpt-6-luna').count(), 0)
  await search.press('ArrowDown')
  await page.keyboard.press('Enter')
  await trigger.filter({ hasText: /codex\/gpt-6.3-astra/ }).waitFor()
  await trigger.click()
  await click(page, '推理等级')
  await page.mouse.move(0, 0)
  await shot(page, 'picker-levels')
  await click(page, 'Max')
  assert.match(await trigger.innerText(), /Max/)
  assert.ok(await task.evaluate((input) => input === document.activeElement))
  await trigger.click()
  await click(page, '模型')
  await page.keyboard.press('Escape')
  await button(page, '推理等级').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await panel.count(), 0)
  assert.equal(await task.inputValue(), '保留在输入框，不要发送')
  assert.equal(provider.packets.length, 0)
  assert.equal((await app.sessions.list()).items.length, 0)
})

test('对话中的长模型列表可在窄屏和浅窗口内滚动、搜索，点击菜单外不改变模型', async (t) => {
  const connections = Array.from({ length: 22 }, (_, i) => ({
    id: 'entry-' + i,
    model: i ? 'codex/gpt-model-' + i : 'provider/very-long-' + 'deepseek-v4-flash-'.repeat(5),
    provider: i < 12 ? 'DemoGW' : '备用网关',
    baseUrl: 'https://relay.test/v1',
    apiKey: 'fixture-only',
    maxTokens: 8192,
    reasoning: 'effort-5' as const,
  }))
  const { app, provider, window } = await bench(t, undefined, { connections })
  await app.sessions.create({ name: '项目复核' })
  const page = await window(340)
  await page.emulateMedia({ colorScheme: 'dark' })
  const draft = page.getByRole('textbox', { name: '消息', exact: true })
  await draft.fill('请核对登录流程')
  const trigger = button(page, '切换模型')
  const panel = page.getByRole('group', { name: '模型与推理等级', exact: true })
  await trigger.click()
  await click(page, '模型')
  const search = page.getByRole('searchbox', { name: '搜索模型或提供商' })
  await search.waitFor()
  await shot(page, 'picker-mobile-dark')
  for (const size of [
    { width: 340, height: 780 },
    { width: 792, height: 360 },
  ]) {
    await page.setViewportSize(size)
    await page.waitForFunction(() => {
      const rect = document.querySelector('.model-picker')?.getBoundingClientRect()
      return (
        rect &&
        rect.x >= 8 &&
        rect.right <= innerWidth - 8 &&
        rect.y >= 8 &&
        rect.bottom <= innerHeight - 8
      )
    })
    assert.ok(
      await panel
        .locator('.picker-list')
        .evaluate(
          (list) =>
            list.clientHeight > 64 &&
            list.scrollHeight > list.clientHeight &&
            list.scrollWidth === list.clientWidth,
        ),
    )
  }
  await search.fill('model-21')
  await page.mouse.click(4, 350)
  assert.equal(await panel.count(), 0)
  assert.match(await trigger.innerText(), /very-long/)
  await trigger.click()
  await click(page, '模型')
  assert.equal(await search.inputValue(), '')
  await click(page, 'codex/gpt-model-21')
  await trigger.filter({ hasText: 'codex/gpt-model-21' }).waitFor()
  assert.equal(await draft.inputValue(), '请核对登录流程')
  assert.equal(provider.packets.length, 0)
})

test('输入区一处切换思考等级，草稿不动，当前轮可追溯，换到无档位模型后回到服务默认', async (t) => {
  const { window, app, provider } = await bench(t, undefined, {
    connections: [
      {
        id: 'flash',
        preset: 'deepseek',
        provider: 'DeepSeek',
        model: 'deepseek-flash',
        baseUrl: 'https://api.deepseek.com',
        apiKey: 'sk-local-fixture',
        maxTokens: 8192,
      },
      {
        id: 'pro',
        preset: 'deepseek',
        provider: 'DeepSeek',
        model: 'deepseek-v4-pro',
        baseUrl: 'https://api.deepseek.com',
        apiKey: 'sk-local-fixture',
        maxTokens: 8192,
      },
      {
        id: 'plain',
        provider: '本机',
        model: 'local-chat',
        baseUrl: 'http://localhost:1234/v1',
        apiKey: 'fake',
        maxTokens: 4096,
      },
    ],
  })
  const s = await app.sessions.create({ name: '项目复核' })
  const page = await window()
  const editor = page.getByRole('textbox', { name: '消息', exact: true })
  const trigger = button(page, '切换模型')
  await editor.fill('核对工作区里有哪些文件')
  assert.match(await trigger.innerText(), /高/)
  await click(page, '切换模型')
  await click(page, '推理等级')
  const options = page.locator('.picker-list button[aria-pressed]')
  assert.deepEqual(await options.evaluateAll((list) => list.map((b) => b.getAttribute('aria-label'))), [
    '关闭',
    '轻度',
    '高',
    'Max',
  ])
  assert.equal(await button(page, '高').getAttribute('aria-pressed'), 'true')
  await click(page, '轻度')
  await trigger.filter({ hasText: '轻度' }).waitFor()
  assert.equal(await editor.inputValue(), '核对工作区里有哪些文件')
  await editor.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.match(JSON.stringify(provider.packets[0]), /"reasoning_effort":"low"/)
  await shot(page, 'thinking')
  await click(page, '查看本轮输入')
  await page.getByText(/思考等级 · 轻度/).waitFor()
  await page.keyboard.press('Escape')
  await chooseModel(page, 'deepseek-v4-pro')
  assert.match(await trigger.innerText(), /高/)
  await trigger.click()
  await click(page, '推理等级')
  await shot(page, 'change-model')
  assert.equal(await button(page, '轻度').count(), 0)
  await click(page, 'Max')
  await trigger.filter({ hasText: 'Max' }).waitFor()
  await page.reload()
  await trigger.filter({ hasText: 'Max' }).waitFor()
  assert.equal((await s.snapshot()).branches[0].thinking, 'max')
  await chooseModel(page, 'local-chat')
  assert.doesNotMatch(await trigger.innerText(), /Max/)
  await trigger.click()
  assert.ok(await button(page, '推理等级').isDisabled())
  assert.match(await button(page, '推理等级').innerText(), /服务默认/)
  assert.equal((await s.snapshot()).branches[0].thinking, undefined)
  assert.doesNotMatch(await page.locator('.compose').innerHTML(), /localhost:1234|api\.deepseek\.com/)
})

test('切换已提交但分支画面仍旧时，不允许按原模型选档或发送', { timeout: 15000 }, async (t) => {
  const { app, provider, window } = await bench(t)
  await app.sessions.create({ name: '等待模型更新' })
  const page = await window()
  const draft = page.getByRole('textbox', { name: '消息', exact: true })
  await draft.fill('确认新模型后再发')
  const trigger = button(page, '切换模型')
  await trigger.click()
  await click(page, '模型')
  const release = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<void>()
  await page.route('**/snapshot', async (route) => {
    const response = await route.fetch()
    if ((await response.json()).branches[0].model === 'B') {
      pending.resolve()
      await release.promise
    }
    await route.fulfill({ response })
  })
  try {
    await click(page, 'small')
    await pending.promise
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '消息')
    assert.ok(await trigger.isDisabled())
    assert.ok(await button(page, '发送消息').isDisabled())
    await draft.press('Enter')
    assert.equal(await draft.inputValue(), '确认新模型后再发')
    assert.equal(provider.packets.length, 0)
  } finally {
    release.resolve()
  }
  await trigger.filter({ hasText: 'small' }).waitFor()
  assert.ok(await trigger.isEnabled())
  await draft.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.equal(provider.packets.length, 1)
  assert.equal(provider.packets[0].model, 'small')
})

test('另一窗口切换模型与发送交错，旧窗口保留草稿且服务商没有收到内容', async (t) => {
  const { app, provider, window } = await bench(t)
  await app.sessions.create({ name: '工作交接' })
  const a = await window(),
    b = await window()
  const draft = a.getByRole('textbox', { name: '消息', exact: true })
  const waiting = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await a.route(
    '**/commands',
    async (route) => {
      waiting.resolve()
      await release.promise
      await route.continue()
    },
    { times: 1 },
  )
  await draft.fill('仅供所选模型处理')
  await draft.press('Enter')
  await waiting.promise
  try {
    await chooseModel(b, 'small')
  } finally {
    release.resolve()
  }
  await a.getByText(/消息未发送，请核对/).waitFor()
  assert.equal(await draft.inputValue(), '仅供所选模型处理')
  assert.equal(provider.packets.length, 0)
  await draft.press('Enter')
  await a.getByText('收到，已完成复核。').waitFor()
  assert.equal(provider.packets[0].model, 'small')
})

test('新建会话页可直接发起任务并指定首轮模型与思考，不改全局默认，窄屏模型菜单不越界', async (t) => {
  const { window, app, provider } = await bench(t, undefined, {
    readOnly: true,
    connections: [
      {
        id: 'default',
        provider: '本机',
        model: 'local-chat',
        baseUrl: 'http://localhost:1234/v1',
        apiKey: 'fake',
        maxTokens: 4096,
      },
      {
        id: 'flash',
        preset: 'deepseek',
        provider: 'DeepSeek',
        model: 'deepseek-flash',
        baseUrl: 'https://api.deepseek.com',
        apiKey: 'sk-local-fixture',
        maxTokens: 8192,
      },
    ],
  })
  const page = await window()
  const home = page.locator('main.welcome.opening-page')
  const task = home.getByRole('textbox', { name: '消息', exact: true })
  await task.waitFor()
  await chooseModel(page, 'deepseek-flash')
  await chooseLevel(page, '轻度')
  await task.fill('帮我梳理项目结构，列出关键入口。')
  await shot(page, 'quick')
  await page.setViewportSize({ width: 375, height: 780 })
  await shot(page, 'quick-mobile')
  const selection = button(page, '切换模型')
  assert.equal(await task.inputValue(), '帮我梳理项目结构，列出关键入口。')
  assert.match(await selection.innerText(), /轻度/)
  await shot(page, 'create-mobile')
  await selection.click()
  await click(page, '模型')
  const search = page.getByRole('searchbox')
  const menu = page.getByRole('group', { name: '模型与推理等级' })
  const rect = await menu.boundingBox()
  assert.ok(rect && rect.x >= 8 && rect.x + rect.width <= 367)
  const top = (await search.boundingBox())?.y
  await search.fill('nomatch')
  assert.equal((await search.boundingBox())?.y, top)
  await search.press('Enter')
  await search.fill('deepseek')
  await shot(page, 'create-mobile-search')
  await search.press('Escape')
  await button(page, '推理等级').waitFor()
  await page.keyboard.press('Escape')
  await task.waitFor()
  assert.equal(provider.packets.length, 0)
  await task.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  await shot(page, 'think-mobile')
  assert.equal(provider.packets.length, 1)
  assert.equal(provider.packets[0].model, 'deepseek-flash')
  assert.match(JSON.stringify(provider.packets[0]), /"reasoning_effort":"low"/)
  assert.equal((await app.workspace()).model, 'default')
  assert.equal((await app.sessions.list()).items[0].name, '帮我梳理项目结构，列出关键入口。')
})

test('自定义服务按需获取模型，搜索后可跨筛选勾选多项再一次确认', async (t) => {
  const sent: { url: string; auth: string | null }[] = []
  const { window, app } = await bench(t, undefined, {
    connections: [],
    fetch: async (url, init) => {
      sent.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') })
      assert.equal(init?.method, 'GET')
      assert.equal(init?.body, undefined)
      const ids = ['demogw', 'org/gpt-6.3-astra', 'test-1', 'test-2', 'test-3', 'test-4', 'test-5']
      return Response.json({ data: ids.map((id) => ({ id })) })
    },
  })
  const page = await window()
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  await page.getByLabel('服务地址').fill('http://127.0.0.1:3425')
  await page.getByLabel('服务商', { exact: true }).fill('DemoGW')
  await page.getByLabel('API 密钥').fill('fixture-only')
  assert.equal(sent.length, 0)
  await click(page, '获取模型')
  const filter = page.getByRole('searchbox', { name: '搜索模型' })
  await filter.fill('6.3')
  assert.deepEqual(sent, [{ url: 'http://127.0.0.1:3425/v1/models', auth: 'Bearer fixture-only' }])
  assert.equal((await app.workspace()).connections.length, 0)
  await page.getByRole('checkbox', { name: 'org/gpt-6.3-astra' }).check()
  await filter.fill('DEMOGW')
  await page.getByRole('checkbox', { name: 'demogw', exact: true }).check()
  await filter.clear()
  await shot(page, 'custom-catalog')
  await click(page, '添加 2 个模型')
  await page.getByText('DemoGW / demogw', { exact: true }).waitFor()
  await page.getByText('2 个模型共用密钥').waitFor()
  const { connections } = await app.workspace()
  assert.deepEqual(
    connections.map((m) => m.model),
    ['org/gpt-6.3-astra', 'demogw'],
  )
  assert.deepEqual(connections[0].levels, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(connections[1].levels, [])
  const row = page.locator('.connection-row').filter({ hasText: 'org/gpt-6.3-astra' })
  await row.getByRole('button', { name: '编辑模型' }).click()
  assert.equal(await page.getByLabel('API 密钥', { exact: true }).count(), 0)
  const address = page.getByLabel('服务地址')
  assert.equal(await address.inputValue(), 'http://127.0.0.1:3425/v1')
  await address.fill('http://relay.local:4321/v1/')
  await page.getByLabel('此模型的思考方式').selectOption('default')
  await click(page, '保存设置')
  await row.getByText(/思考 服务默认/).waitFor()
  await row.getByRole('button', { name: '编辑模型' }).click()
  await page.getByLabel('此模型的思考方式').selectOption('')
  await click(page, '保存设置')
  await row.getByText(/自动.*Max/).waitFor()
  const updated = (await app.workspace()).connections
  assert.equal(updated[0].baseUrl, 'http://relay.local:4321/v1')
  assert.ok(updated[0].available && updated[0].shared === 2)
  assert.deepEqual(updated[1], connections[1])
  assert.equal(sent.length, 1)
  assert.equal(await page.getByText('http://relay.local:4321/v1', { exact: true }).count(), 1)
})

test('先读取公开列表再输入密钥会保留选择，只在用户确认时保存', async (t) => {
  let calls = 0
  const { window, app } = await bench(t, undefined, {
    connections: [],
    fetch: async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).has('authorization'), false)
      return Response.json({ data: [{ id: 'public-name' }] })
    },
  })
  const page = await window()
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  await page.getByLabel('服务地址').fill('https://example.org/compatible/v1/')
  await click(page, '获取模型')
  const name = page.getByRole('checkbox', { name: 'public-name' })
  await name.check()
  const add = button(page, '添加 1 个模型')
  assert.ok(await add.isDisabled())
  await page.getByLabel('API 密钥').fill('synthetic-after-select')
  assert.equal(await name.count(), 1)
  assert.ok(await name.isChecked())
  assert.ok(await add.isEnabled())
  assert.equal((await app.workspace()).connections.length, 0)
  await add.click()
  await page.getByText('OpenAI 兼容 / public-name', { exact: true }).waitFor()
  assert.equal(calls, 1)
})

test('自定义列表逐模型配置，免密发现不授予连接权限，重名可改连接名', async (t) => {
  const { window, app } = await bench(t, undefined, {
    connections: [],
    fetch: async (_url, init) => {
      assert.equal(new Headers(init?.headers).get('authorization'), null)
      return Response.json({ data: [{ id: 'org/gpt-6.3-astra' }, { id: 'demogw' }] })
    },
  })
  const page = await window(390)
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  await page.getByLabel('服务地址').fill('http://127.0.0.1:3425')
  await click(page, '获取模型')
  const astra = page.getByRole('checkbox', { name: 'org/gpt-6.3-astra' })
  await astra.check()
  assert.ok(await button(page, '添加 1 个模型').isDisabled())
  await page.getByLabel('本服务不需要密钥').check()
  assert.ok(await astra.isChecked())
  await page.getByRole('checkbox', { name: 'demogw' }).check()
  await click(page, '配置 org/gpt-6.3-astra')
  assert.match(
    await page.getByLabel('此模型的思考方式').locator('option:checked').innerText(),
    /自动.*五档/,
  )
  await page.getByText('连接名称和容量', { exact: true }).click()
  await page.getByLabel('连接名称', { exact: true }).fill('demogw')
  assert.ok(await button(page, '保存设置').isDisabled())
  await page.getByLabel('连接名称', { exact: true }).fill('工作模型')
  await page.getByLabel('上下文窗口', { exact: true }).fill('32000')
  await click(page, '保存设置')
  await click(page, '配置 demogw')
  await page.getByRole('combobox', { name: '此模型的思考方式' }).selectOption('effort')
  await click(page, '保存设置')
  await shot(page, 'gateway-mobile')
  await click(page, '添加 2 个模型')
  await page.getByText('工作模型', { exact: true }).waitFor()
  const [first, second] = (await app.workspace()).connections
  assert.deepEqual(first.levels, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(first.contextWindow, 32000)
  assert.equal(first.maxTokens, 16384)
  assert.equal(first.id, '工作模型')
  assert.equal(first.model, 'org/gpt-6.3-astra')
  assert.deepEqual(second.levels, ['low', 'medium', 'high'])
  assert.equal(second.contextWindow, undefined)
})

test('批量添加期间设置变更，核对后保留已选模型和独立档位', async (t) => {
  const { window, app } = await bench(t, undefined, {
    connections: [],
    fetch: async () => Response.json({ data: [{ id: 'custom' }] }),
  })
  const page = await window()
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  await page.getByLabel('服务地址').fill('https://relay.example')
  await page.getByLabel('API 密钥').fill('temporary-credential')
  await click(page, '获取模型')
  await page.getByRole('checkbox', { name: 'custom' }).check()
  await click(page, '配置 custom')
  await page.getByRole('combobox', { name: '此模型的思考方式' }).selectOption('effort-5')
  await click(page, '保存设置')
  await app.settings.addConnection(
    {
      id: 'additional',
      provider: '另一连接',
      model: 'other',
      maxTokens: 4096,
      apiKey: 'different-credential',
      baseUrl: 'https://another.example/v1',
    },
    true,
  )
  const review = button(page, '已核对')
  await review.waitFor()
  assert.ok(await button(page, '添加 1 个模型').isDisabled())
  await review.click()
  assert.equal((await app.workspace()).connections.length, 1)
  await click(page, '添加 1 个模型')
  await page.getByText('OpenAI 兼容 / custom', { exact: true }).waitFor()
  assert.equal((await app.workspace()).connections[1].reasoning, 'effort-5')
})

test('网关拒绝查询时允许手填，换地址与密钥后不沿用原账号的列表或迟到结果', async (t) => {
  const slow = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  let count = 0
  const { window } = await bench(t, undefined, {
    connections: [],
    fetch: async () => {
      count++
      if (count === 1) {
        started.resolve()
        return slow.promise
      }
      if (count === 2) return Response.json({ data: [{ id: 'current-only' }] })
      return new Response('private-upstream-body', { status: 401 })
    },
  })
  const page = await window()
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  const url = page.getByLabel('服务地址')
  const key = page.getByLabel('API 密钥')
  await url.fill('https://old.example')
  await key.fill('first-account')
  await click(page, '获取模型')
  await started.promise
  await url.fill('https://new.example')
  assert.equal(await key.inputValue(), '')
  await key.fill('second-account')
  await click(page, '获取模型')
  const current = page.getByRole('checkbox', { name: 'current-only' })
  await current.check()
  slow.resolve(Response.json({ data: [{ id: 'old-only' }] }))
  await key.fill('third-account')
  assert.equal(await current.count(), 0)
  await page.getByLabel('模型标识').fill('manual')
  await click(page, '获取模型')
  await page.getByRole('alert').filter({ hasText: /密钥/ }).waitFor()
  assert.doesNotMatch(await page.content(), /private-upstream-body|old-only|current-only/)
  assert.equal(await page.getByLabel('模型标识').inputValue(), 'manual')
  await click(page, '确认连接')
  await page.getByText('OpenAI 兼容 / manual', { exact: true }).waitFor()
  assert.equal(count, 3)
})

test('本机服务可点选模型，无凭据请求只在主动获取和确认测试时发出，切换地址自动恢复密钥要求', async (t) => {
  const requests: { url: string; key: string | null; body?: string }[] = []
  const { app, window } = await bench(t, undefined, {
    connections: [],
    fetch: async (url, opts) => {
      requests.push({
        url: String(url),
        key: new Headers(opts?.headers).get('authorization'),
        body: opts?.body?.toString(),
      })
      if (opts?.method === 'GET')
        return Response.json({ data: [{ id: 'local-chat' }, { id: 'local-fast' }] })
      return frames('仅用于本机探测')
    },
  })
  const page = await window()
  await click(page, '配置模型')
  await click(page, 'LM Studio')
  assert.equal(
    await page.getByLabel('服务地址', { exact: true }).inputValue(),
    'http://127.0.0.1:1234/v1',
  )
  assert.equal(await page.getByLabel('API 密钥', { exact: true }).count(), 0)
  await page.getByLabel('服务地址', { exact: true }).fill('https://example.org/v1')
  await page.getByLabel('API 密钥', { exact: true }).waitFor()
  assert.equal(await button(page, '获取本机模型').count(), 0)
  await page.keyboard.press('Escape')
  await click(page, 'Ollama')
  assert.equal(requests.length, 0)
  await click(page, '获取本机模型')
  await page.getByLabel('本机模型列表').selectOption('local-fast')
  assert.equal(await page.getByLabel('模型标识', { exact: true }).inputValue(), 'local-fast')
  await shot(page, 'local-select')
  await click(page, '确认连接')
  await page.getByText('免密', { exact: true }).waitFor()
  assert.equal(await button(page, '更新密钥').count(), 0)
  await click(page, '测试连接')
  assert.equal(requests.length, 1)
  await click(page, '发送测试')
  await page.getByText(/已收到模型回复/).waitFor()
  assert.doesNotMatch(await page.content(), /仅用于本机探测/)
  assert.deepEqual(
    requests.map((x) => x.url),
    ['http://127.0.0.1:11434/v1/models', 'http://127.0.0.1:11434/v1/chat/completions'],
  )
  assert.ok(requests.every((x) => !x.key))
  assert.equal(JSON.parse(requests[1].body ?? '{}').model, 'local-fast')
  assert.equal((await app.sessions.list()).items.length, 0)
  await shot(page, 'local-probe')
})

test('局域网自定义地址可勾选免密并保留查询参数', async (t) => {
  const { app, window } = await bench(t, undefined, { connections: [] })
  const page = await window()
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  await page.getByLabel('服务地址').fill('http://192.168.1.20:11434?tenant=demo')
  await page.getByLabel('服务商', { exact: true }).fill('内网网关')
  await page.getByLabel('本服务不需要密钥').check()
  assert.equal(await page.getByLabel('API 密钥', { exact: true }).count(), 0)
  await page.getByLabel('模型标识', { exact: true }).fill('lan-model')
  await click(page, '确认连接')
  await page.getByText('内网网关 / lan-model', { exact: true }).waitFor()
  const [saved] = (await app.workspace()).connections
  assert.equal(saved.baseUrl, 'http://192.168.1.20:11434/v1?tenant=demo')
  assert.equal(saved.keyless, true)
})

test('全局和项目默认模型分别写入和清除，项目覆盖不改变全局选择', async (t) => {
  const { window, app, server, provider } = await bench(t, undefined, { projectAccess: 'write' })
  const page = await window()
  const [target] = (await server.desktop()).spaces
  const modelRow = (model: string) => page.locator('.connection-row').filter({ hasText: model })
  const write = async (
    action: ReturnType<typeof button>,
    model: string | null,
    source: 'global' | 'project',
  ) => {
    const response = page.waitForResponse((r) => r.url().endsWith('/default'))
    await action.click()
    const result = await response
    const request = result.request()
    assert.ok(result.ok())
    assert.equal(request.method(), 'PUT')
    assert.equal(
      new URL(request.url()).pathname,
      source === 'global' ? '/v1/global/default' : '/v1/default',
    )
    assert.equal(request.postDataJSON().source, source)
    assert.equal(request.postDataJSON().model, model)
    const headers = request.headers()
    assert.equal(headers['x-trees-workspace'], source === 'global' ? undefined : target.id)
    assert.ok(headers['x-trees-grant'])
    assert.equal(headers['x-trees-grant'] === target.grant, source === 'project')
  }
  await click(page, '设置')
  await click(page, '模型')
  await write(modelRow('fixture').getByRole('button', { name: '设为全局默认' }), 'A', 'global')
  await button(page, '取消全局默认').waitFor()
  assert.equal(await button(page, '设为项目默认').count(), 0)
  await page.keyboard.press('Escape')
  await projectBadge(page, 'Atlas Web').click()
  await click(page, '模型')
  assert.equal(await button(page, '设为全局默认').count(), 0)
  assert.equal(await button(page, '取消全局默认').count(), 0)
  await modelRow('fixture').getByText('全局默认', { exact: true }).waitFor()
  await write(modelRow('small').getByRole('button', { name: '设为项目默认' }), 'B', 'project')
  await modelRow('small').getByText('项目默认', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await click(page, '设置')
  await click(page, '模型')
  await modelRow('fixture').getByText('全局默认', { exact: true }).waitFor()
  assert.equal(await button(page, '恢复跟随全局').count(), 0)
  await write(button(page, '取消全局默认'), null, 'global')
  await button(page, '取消全局默认').waitFor({ state: 'hidden' })
  const active = await app.workspace()
  assert.equal(active.source, 'project')
  assert.equal(active.model, 'B')
  assert.equal(active.explicitGlobal, false)
  await page.keyboard.press('Escape')
  await click(page, '项目设置 Atlas Web')
  await click(page, '模型')
  await write(button(page, '恢复跟随全局'), null, 'project')
  await button(page, '恢复跟随全局').waitFor({ state: 'hidden' })
  assert.equal((await app.workspace()).source, 'global')
  assert.equal((await app.workspace()).model, 'A')
  assert.equal(provider.packets.length, 0)
})

test('默认模型不可用时首页禁用输入并给出调整入口，选用备用模型后可保留草稿发送。项目可以恢复跟随全局', async (t) => {
  const { window, app, provider } = await bench(t, undefined, {
    connections: [
      {
        id: 'missing',
        baseUrl: 'https://example.org/v1',
        model: 'no-key',
        provider: '原服务',
        maxTokens: 2048,
      },
      {
        id: 'alt',
        baseUrl: 'http://127.0.0.1:1234/v1',
        model: 'available',
        provider: '备用',
        maxTokens: 2048,
        keyless: true,
      },
    ],
  })
  const page = await window()
  const draft = page.getByRole('textbox', { name: '消息', exact: true })
  await draft.waitFor()
  assert.equal(await draft.isDisabled(), true)
  await page.getByText('当前模型不可用，请选择其他模型或调整设置。草稿会保留。').waitFor()
  await button(page, '补充密钥').waitFor()
  await click(page, '切换模型')
  await click(page, '模型')
  assert.ok(await page.getByRole('button', { name: /no-key/ }).isDisabled())
  await click(page, 'available')
  await page.waitForFunction(
    () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="消息"]')?.disabled === false,
  )
  await draft.fill('先核对发送目标')
  await click(page, '设置')
  await click(page, '模型')
  assert.equal(await button(page, '设为项目默认').count(), 0)
  await page.keyboard.press('Escape')
  await click(page, '项目设置 Atlas Web')
  await click(page, '模型')
  const row = page.locator('.connection-row').filter({ hasText: '备用' })
  await row.getByRole('button', { name: '设为项目默认' }).click()
  await row.getByText('项目默认', { exact: true }).waitFor()
  await click(page, '恢复跟随全局')
  await page.getByText('项目默认', { exact: true }).waitFor({ state: 'hidden' })
  assert.equal((await app.workspace()).source, 'global')
  await page.keyboard.press('Escape')
  assert.equal(await draft.inputValue(), '先核对发送目标')
  await draft.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.equal(provider.packets[0].model, 'available')
})

test('自定义思考方式只适用于当前模型，同一网关的五档和三档可以独立选择', async (t) => {
  const { window, provider } = await bench(t, undefined, { connections: [] })
  const page = await window()
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  await page.getByLabel('服务地址').fill('http://127.0.0.1:9999')
  await page.getByLabel('服务商', { exact: true }).fill('DemoGW')
  const model = page.getByLabel('模型标识', { exact: true })
  const mode = page.getByRole('combobox', { name: '此模型的思考方式', exact: true })
  const key = page.getByLabel('API 密钥', { exact: true })
  await model.fill('demogw')
  assert.equal(await mode.inputValue(), '')
  await mode.selectOption({ label: '五档 · 轻度 / 中 / 高 / 极高 / Max' })
  await shot(page, 'custom-five')
  await key.fill('fixture-only')
  await click(page, '确认连接')
  await click(page, '按此配置新增')
  await model.fill('other')
  assert.equal(await mode.inputValue(), '')
  await mode.selectOption('effort')
  await key.fill('fixture-only')
  await click(page, '确认连接')
  await page.getByText('DemoGW / other', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 0)
  await page.keyboard.press('Escape')
  const picker = button(page, '切换模型')
  await chooseModel(page, 'demogw')
  await picker.click()
  await click(page, '推理等级')
  const choices = page.locator('.picker-list [aria-pressed]')
  assert.deepEqual(await choices.allTextContents(), ['轻度', '中推荐', '高', '极高', 'Max'])
  await click(page, 'Max')
  await chooseModel(page, 'other')
  assert.equal(await picker.locator('.model-level').innerText(), '中')
  await picker.click()
  await click(page, '推理等级')
  assert.deepEqual(await choices.allTextContents(), ['轻度', '中推荐', '高'])
  await click(page, '中')
  await chooseModel(page, 'demogw')
  await chooseLevel(page, 'Max')
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('验证本轮档位')
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.equal(provider.packets[0].model, 'demogw')
  assert.match(JSON.stringify(provider.packets[0]), /"reasoning_effort":"max"/)
  await click(page, '查看本轮输入')
  await page.getByText('思考等级 · Max', { exact: true }).waitFor()
})

test('手填模型按完整模型名自动匹配，手动覆盖后换模型重新匹配', async (t) => {
  const { window, provider } = await bench(t, undefined, { connections: [] })
  const page = await window(390)
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  await page.getByLabel('服务地址').fill('https://relay.example')
  const name = page.getByLabel('服务商', { exact: true })
  const model = page.getByLabel('模型标识', { exact: true })
  const mode = page.getByRole('combobox', { name: '此模型的思考方式', exact: true })
  const selected = mode.locator('option:checked')
  assert.ok(await mode.isDisabled())
  await name.fill('OpenAI')
  await model.fill('demogw')
  assert.match(await selected.innerText(), /服务默认/)
  await name.fill('自建网关')
  await model.fill('org/gpt-6.3-astra')
  assert.match(await selected.innerText(), /自动.*五档/)
  await shot(page, 'custom-hint')
  await mode.selectOption('default')
  assert.match(await selected.innerText(), /服务默认/)
  await model.fill('gpt-5.2')
  assert.match(await selected.innerText(), /自动.*四档/)
  for (const id of ['org/gpt-6.3-astra-other', 'demogw']) {
    await model.fill(id)
    assert.equal(await mode.inputValue(), '')
    assert.match(await selected.innerText(), /服务默认/)
  }
  assert.equal(provider.packets.length, 0)
})

test('兼容服务可确认匹配的思考协议，换地址或模型要重选，另建连接不沿用密钥', async (t) => {
  const { window, app, provider } = await bench(t, undefined, { connections: [] })
  const page = await window()
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  const url = page.getByLabel('服务地址', { exact: true })
  const model = page.getByLabel('模型标识', { exact: true })
  const mode = page.getByRole('combobox', { name: '此模型的思考方式', exact: true })
  const key = page.getByLabel('API 密钥', { exact: true })
  await url.fill('https://relay.example/v1')
  await model.fill('demo/deepseek-v4.1-flash')
  assert.equal(await mode.inputValue(), '')
  assert.match(await mode.locator('option:checked').innerText(), /自动.*DeepSeek Flash/)
  await model.fill('other/deepseek-v4-pro')
  assert.equal(await mode.inputValue(), '')
  assert.match(await mode.locator('option:checked').innerText(), /自动.*DeepSeek Pro/)
  await key.fill('fixture-temporary')
  await url.fill('https://another.example')
  assert.equal(await key.inputValue(), '')
  assert.equal(await mode.inputValue(), '')
  await model.fill('deepseek-v4.1-flash-incompatible')
  assert.match(await mode.locator('option:checked').innerText(), /服务默认/)
  await model.fill('demo/deepseek-v4.1-flash')
  await shot(page, 'hint')
  await mode.selectOption('deepseek')
  await key.fill('fictional-in-memory')
  await click(page, '确认连接')
  await click(page, '按此配置新增')
  assert.equal(await key.inputValue(), '')
  assert.equal(await mode.inputValue(), 'deepseek')
  assert.equal(await url.inputValue(), 'https://another.example/v1')
  assert.ok(await button(page, '确认连接').isDisabled())
  await model.fill('vendor/demo')
  assert.equal(await mode.inputValue(), '')
  await key.fill('fictional-different')
  await click(page, '确认连接')
  await page.getByText('OpenAI 兼容 / vendor/demo', { exact: true }).waitFor()
  const unconfigured = page.locator('.connection-row').filter({ hasText: 'vendor/demo' })
  assert.match(await unconfigured.innerText(), /思考 服务默认/)
  const [first, second] = (await app.workspace()).connections
  assert.deepEqual(first.levels, ['off', 'low', 'high', 'max'])
  assert.equal(first.maxTokens, 16384)
  assert.deepEqual(second.levels, [])
  assert.notEqual(first.group, second.group)
  assert.equal(provider.packets.length, 0)
})

test('预设和自定义模型同名时，首页、对话和分叉可辨认实际目标', async (t) => {
  const model = 'gpt-6.3-astra'
  const { window, provider } = await bench(t, undefined, {
    connections: [
      {
        id: model,
        model,
        provider: 'OpenAI',
        baseUrl: 'https://relay.example/v1',
        apiKey: 'mock-relay',
        maxTokens: 4096,
        reasoning: 'effort',
      },
      {
        id: 'openai/' + model,
        model,
        provider: 'OpenAI',
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'mock-openai',
        maxTokens: 4096,
      },
    ],
  })
  const page = await window()
  await chooseModel(page, '自定义 · ' + model)
  assert.match(await button(page, '切换模型').innerText(), /自定义/)
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('选用自定义连接')
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.match(await button(page, '切换模型').innerText(), /自定义/)
  await click(page, '分叉')
  const dialog = page.getByRole('dialog')
  const picker = dialog.getByRole('button', { name: '切换模型' })
  assert.match(await picker.innerText(), /自定义/)
  await picker.click()
  const labels = await dialog.locator('.picker-list button').allTextContents()
  assert.equal(new Set(labels).size, 2)
  assert.doesNotMatch(await dialog.innerHTML(), /relay\.example|api\.openai\.com/)
  await click(page, '预设 · ' + model)
  assert.match(await picker.innerText(), /预设/)
  assert.equal(provider.packets.length, 1)
})

test('已添加的模型可按名称或地址筛选，共用密钥的操作仍明确列出整组，首页同名连接可辨认', async (t) => {
  const { window, app } = await bench(t, undefined, {
    connections: ['one', 'two'].map((id) => ({
      id,
      provider: '自定义',
      model: 'same',
      baseUrl: 'https://relay.example/' + id,
      apiKey: 'mock-private',
      maxTokens: 4096,
    })),
  })
  const preset = app.settings.presets().find((p) => p.id === 'openai')
  assert.ok(preset)
  const models = preset.models.slice(0, 6).map((m) => m.model)
  await app.settings.addPreset({
    preset: preset.id,
    models,
    remember: true,
    apiKey: 'mock-shared',
    version: (await app.workspace()).version,
  })
  const page = await window()
  await click(page, '切换模型')
  await click(page, '模型')
  const labels = await page.locator('.picker-list button').allTextContents()
  assert.match(labels[0], /one/)
  assert.match(labels[1], /two/)
  assert.doesNotMatch(labels.join(), /relay\.example/)
  await click(page, '设置')
  await click(page, '模型')
  const filter = page.getByRole('searchbox', { name: '筛选已添加的模型' })
  await filter.fill('RELAY.example/TWO')
  const list = page.locator('.connection-row')
  assert.equal(await list.count(), 1)
  assert.match(await list.innerText(), /two/)
  await filter.fill('does-not-exist')
  await page.getByText('没有匹配的连接。').waitFor()
  await filter.clear()
  const first = page
    .locator('.connection-row')
    .filter({ has: page.getByText('OpenAI / ' + models[0], { exact: true }) })
  await first.getByRole('button', { name: '编辑模型' }).click()
  const address = page.getByLabel('服务地址')
  assert.equal(await address.inputValue(), preset.baseUrl)
  await address.fill('http://relay.local:8080/v1/')
  const saved = page.waitForResponse((r) => r.url().endsWith('/connections/model') && r.ok())
  await click(page, '保存设置')
  await saved
  await page.getByText('http://relay.local:8080/v1', { exact: true }).waitFor()
  const editedPreset = (await app.workspace()).connections.find(
    (c) => c.id === preset.id + '/' + models[0],
  )
  assert.equal(editedPreset?.baseUrl, 'http://relay.local:8080/v1')
  assert.equal(editedPreset?.preset, preset.id)
  const name = models.reduce((a, b) => (a.length > b.length ? a : b))
  await filter.fill(name)
  assert.equal(await list.count(), 1)
  await page.getByText('6 个模型共用密钥').waitFor()
  await click(page, '清除密钥')
  const notice = page.getByText(/同时影响 6 个模型/)
  await notice.waitFor()
  for (const m of models) assert.ok((await notice.innerText()).includes(m))
  await page.keyboard.press('Escape')
  assert.equal((await app.workspace()).connections.filter((c) => c.available).length, 8)
})
