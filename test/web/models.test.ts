import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bench, button, click, shot } from '../support/browser.ts'
import { frames } from '../support/completions.ts'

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

test('输入区一处切换思考等级，草稿不动，当前轮可追溯，换到无档位模型后隐藏选项', async (t) => {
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
  const level = page.getByRole('combobox', { name: '思考等级', exact: true })
  await editor.fill('核对工作区里有哪些文件')
  await level.waitFor()
  assert.equal(await level.inputValue(), 'high')
  assert.deepEqual(
    await level.locator('option').evaluateAll((list) => list.map((x) => x.getAttribute('value'))),
    ['off', 'low', 'high', 'max'],
  )
  await level.selectOption('low')
  await page.waitForFunction(
    () => document.querySelector<HTMLSelectElement>('.compose select')?.value === 'low',
  )
  assert.equal(await editor.inputValue(), '核对工作区里有哪些文件')
  await editor.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  assert.match(JSON.stringify(provider.packets[0]), /"reasoning_effort":"low"/)
  await shot(page, 'thinking')
  await click(page, '查看本轮输入')
  await page.getByText(/思考等级 · 低/).waitFor()
  await page.keyboard.press('Escape')
  await click(page, '切换模型')
  const modal = page.getByRole('dialog')
  await modal.getByRole('combobox', { name: '模型', exact: true }).selectOption('pro')
  assert.equal(await modal.getByRole('combobox', { name: '思考等级', exact: true }).inputValue(), 'high')
  await shot(page, 'change-model')
  await click(page, '保存')
  await modal.waitFor({ state: 'hidden' })
  await button(page, '切换模型')
    .filter({ hasText: /deepseek-v4-pro/ })
    .waitFor()
  assert.equal(await level.locator('option[value=low]').count(), 0)
  await level.selectOption('max')
  await page.waitForFunction(
    () => document.querySelector<HTMLSelectElement>('.compose select')?.value === 'max',
  )
  await page.reload()
  await level.waitFor()
  assert.equal(await level.inputValue(), 'max')
  assert.equal((await s.snapshot()).branches[0].thinking, 'max')
  await click(page, '切换模型')
  await modal.getByRole('combobox', { name: '模型', exact: true }).selectOption('plain')
  await click(page, '保存')
  await level.waitFor({ state: 'hidden' })
  await button(page, '切换模型')
    .filter({ hasText: /local-chat/ })
    .waitFor()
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
    await click(b, '切换模型')
    await b.getByRole('combobox', { name: '模型', exact: true }).selectOption('B')
    await click(b, '保存')
    await button(b, '切换模型').filter({ hasText: /small/ }).waitFor()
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

test('首页可直接发起任务并指定首轮模型与思考，不改全局默认。窄屏新建窗口可复用同一份草稿', async (t) => {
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
  await page.getByText('从一个会话开始').waitFor()
  const home = page.locator('main.welcome')
  await home.getByRole('combobox', { name: '模型', exact: true }).selectOption('flash')
  await home.getByRole('combobox', { name: '思考等级', exact: true }).selectOption('low')
  const task = home.getByRole('textbox', { name: '新会话任务' })
  await task.fill('帮我梳理项目结构，列出关键入口。')
  await shot(page, 'quick')
  await page.setViewportSize({ width: 375, height: 780 })
  await shot(page, 'quick-mobile')
  await click(page, '新建会话')
  const dialog = page.getByRole('dialog')
  assert.equal(
    await dialog.getByLabel('首条任务（可选）').inputValue(),
    '帮我梳理项目结构，列出关键入口。',
  )
  assert.equal(await dialog.getByLabel('思考等级').inputValue(), 'low')
  await shot(page, 'create-mobile')
  await page.keyboard.press('Escape')
  await task.press('Enter')
  await page.getByText('收到，已完成复核。').waitFor()
  await shot(page, 'think-mobile')
  assert.equal(provider.packets.length, 1)
  assert.equal(provider.packets[0].model, 'deepseek-flash')
  assert.match(JSON.stringify(provider.packets[0]), /"reasoning_effort":"low"/)
  assert.equal((await app.workspace()).model, 'default')
  assert.equal((await app.sessions.list()).items[0].name, '帮我梳理项目结构，列出关键入口。')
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
  await page.getByText('本机免密', { exact: true }).waitFor()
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

test('默认模型不可用时首页保留任务，明确选用备用模型。项目可以恢复跟随全局', async (t) => {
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
  const draft = page.getByLabel('新会话任务')
  await draft.fill('先核对发送目标')
  await draft.press('Enter')
  assert.ok(await button(page, '开始任务').isDisabled())
  assert.equal(provider.packets.length, 0)
  await page.getByRole('combobox', { name: '模型', exact: true }).selectOption('alt')
  await click(page, '设置')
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

test('兼容服务可确认匹配的思考协议，换地址或模型要重选，另建连接不沿用密钥', async (t) => {
  const { window, app, provider } = await bench(t, undefined, { connections: [] })
  const page = await window()
  await click(page, '配置模型')
  await click(page, '自定义兼容服务')
  const url = page.getByLabel('服务地址', { exact: true })
  const model = page.getByLabel('模型标识', { exact: true })
  const mode = page.getByLabel('思考协议', { exact: true })
  const key = page.getByLabel('API 密钥', { exact: true })
  await url.fill('https://relay.example/v1')
  await model.fill('demo/deepseek-v4.1-flash')
  assert.equal(await mode.inputValue(), '')
  await click(page, '使用 DeepSeek Flash 选项')
  assert.equal(await mode.inputValue(), 'deepseek')
  await model.fill('other/deepseek-v4-pro')
  assert.equal(await mode.inputValue(), '')
  await click(page, '使用 DeepSeek Pro 选项')
  assert.equal(await mode.inputValue(), 'deepseek-pro')
  await key.fill('fixture-temporary')
  await url.fill('https://another.example')
  assert.equal(await key.inputValue(), '')
  assert.equal(await mode.inputValue(), '')
  await model.fill('deepseek-v4.1-flash-incompatible')
  assert.equal(await button(page, '使用 DeepSeek Flash 选项').count(), 0)
  await model.fill('demo/deepseek-v4.1-flash')
  await shot(page, 'hint')
  await click(page, '使用 DeepSeek Flash 选项')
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
  const [first, second] = (await app.workspace()).connections
  assert.deepEqual(first.levels, ['off', 'low', 'high', 'max'])
  assert.deepEqual(second.levels, [])
  assert.notEqual(first.group, second.group)
  assert.equal(provider.packets.length, 0)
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
  const picker = page.getByRole('combobox', { name: '模型', exact: true })
  await picker.waitFor()
  const labels = await picker.locator('option').allTextContents()
  assert.notEqual(labels[0], labels[1])
  await click(page, '设置')
  await click(page, '模型')
  const filter = page.getByRole('searchbox', { name: '筛选已添加的模型' })
  await filter.fill('RELAY.example/TWO')
  const list = page.locator('.connection-row')
  assert.equal(await list.count(), 1)
  assert.match(await list.innerText(), /two/)
  await filter.fill('does-not-exist')
  await page.getByText('没有匹配的连接。').waitFor()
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
