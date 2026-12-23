import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { read } from '../../src/server/read.ts'
import { channel } from '../../src/server/session.ts'
import { capture, fixture, frames } from '../support/completions.ts'

test('上下文预览保留来信来源，记录翻页只在当前选择内移动', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-preview-'))
  const workspace = join(home, 'project')
  mkdirSync(workspace)
  const app = await openTrees({
    home,
    workspace,
    trusted: true,
    connections: [{ id: 'm', ...fixture }],
    fetch: capture(() => frames('收到')).fetch,
  })
  t.after(async () => {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  })
  const session = await app.sessions.create({ name: '预览' })
  const branch = session.initialBranchId
  const to = (await session.fork({ from: { start: branch } })).branchId
  const text = '文'.repeat(119) + '🌳和后文'
  await session.control({
    kind: 'sendDirect',
    branch,
    to,
    text,
    guard: await session.guard(branch, 'sendDirect'),
  })
  await session.idle()
  await session.send({ to, text: '下一次提问' })
  await session.idle()
  const lines = await session.history({ current: to })
  const source = lines[0].source
  const list = await read(session, { kind: 'segments', source })
  assert.ok('segments' in list)
  assert.equal(list.source, source)
  assert.equal(list.segments.length, 2)
  const [first, second] = list.segments
  assert.equal(first.preview, '文'.repeat(119) + '…')
  assert.equal(first.from, branch)
  assert.equal(first.count, 2)
  const query = { kind: 'history', selection: { source }, segment: first.id, limit: 1 }
  for (const [cursor, record] of [
    [{ around: first.first }, lines[0]],
    [{ after: first.first }, lines[1]],
    [{ before: first.last }, lines[0]],
  ] as const) {
    const page = await read(session, { ...query, ...cursor })
    assert.ok('total' in page && 'lines' in page)
    assert.equal(page.total, 2)
    assert.deepEqual(page.lines, [record])
  }
  await assert.rejects(read(session, { ...query, after: second.first }), /stale_point/)
  await assert.rejects(read(session, { ...query, segment: 'missing' }), /stale_point/)
})

for (const mode of ['summary', 'omit']) {
  test(`手动替换 ${mode} 必须确认范围，晚到的回复留在选区外`, async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'trees-range-'))
    const workspace = join(home, 'project')
    mkdirSync(workspace)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const provider = capture(async (_, i) => {
      if (i) return frames('摘要')
      started.resolve()
      await release.promise
      return frames('晚到的回复')
    })
    const app = await openTrees({
      home,
      workspace,
      trusted: true,
      connections: [{ id: 'm', ...fixture }],
      fetch: provider.fetch,
    })
    const session = await app.sessions.create({ name: '确认范围' })
    const wire = channel(session)
    t.after(async () => {
      release.resolve()
      await wire.close()
      await app.close()
      rmSync(home, { force: true, recursive: true })
    })
    const branch = session.initialBranchId
    await session.send({ to: branch, text: '问题' })
    await started.promise
    const [question] = await session.history({ current: branch })
    const range = {
      view: question.source,
      firstSegment: question.segment,
      lastSegment: question.segment,
    }
    const route = { sessionId: session.id, epoch: session.epoch, operationId: 'replace' }
    const body = { kind: 'replace', mode, branch, guard: await session.guard(branch, 'replace') }
    release.resolve()
    await session.idle()
    for (const selection of [range, { ...range, confirmed: false }]) {
      await assert.rejects(wire.command({ ...route, body: { ...body, range: selection } }), {
        code: 'invalid_request',
      })
    }
    assert.equal(await session.operation(route.operationId), undefined)
    const request = { ...route, body: { ...body, range: { ...range, confirmed: true } } }
    await wire.command(request)
    await session.idle()
    assert.equal((await wire.command(request)).current?.phase, 'done')
    const after = await session.history({ current: branch })
    assert.equal(after.length, 2)
    assert.equal(after[1].text, '晚到的回复')
    assert.equal(provider.packets.length, mode === 'summary' ? 2 : 1)
  })
}

test('同内容并发只投递一次，取消并重启后旧请求只回原凭据，陌生旧操作和冒充 Agent 均拒绝', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-contract-')),
    workspace = join(home, 'project')
  mkdirSync(workspace)
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const options = { home, workspace, trusted: true, connections: [{ id: 'm', ...fixture }] }
  const app = await openTrees(options)
  const session = await app.sessions.create({ name: '核对' }),
    a = session.initialBranchId
  await session.control({ branch: a, kind: 'stop', guard: await session.guard(a, 'stop') })
  const command = {
    sessionId: session.id,
    epoch: session.epoch,
    operationId: 'original',
    body: { kind: 'send', to: a, text: '一次' },
  }
  const c = channel(session, 2)
  const [x, y] = await Promise.all([
    c.command(command),
    c.command({ ...command, body: { text: '一次', to: a, kind: 'send' } }),
  ])
  assert.ok(x.messageId)
  assert.equal(x.messageId, y.messageId)
  await session.control({
    branch: a,
    kind: 'cancelDelivery',
    guard: await session.guard(a, 'cancelDelivery', x.messageId),
    messageId: x.messageId,
  })
  const before = await session.snapshot()
  assert.equal(before.branches[0].queue.length, 0)
  await c.close()
  await app.close()
  const second = await openTrees(options)
  const opened = await second.sessions.open(session.id)
  const service = channel(opened)
  assert.equal((await service.command(command)).messageId, x.messageId)
  await assert.rejects(
    service.command({ ...command, body: { ...command.body, text: '不同' } }),
    /id_conflict/,
  )
  await assert.rejects(service.command({ ...command, operationId: 'new' }), /stale_epoch/)
  await assert.rejects(
    service.command({ ...command, body: { ...command.body, actor: 'agent' } }),
    /invalid_request/,
  )
  await assert.rejects(
    service.command({ ...command, body: { kind: 'invoke', name: 'bash' } }),
    /invalid_request/,
  )
  assert.equal((await opened.delivery(x.messageId)).state, 'cancelled')
  assert.equal((await opened.snapshot()).version, before.version)
  await service.close()
  await second.close()
})

test('事件窗口只补齐连续提交，过期或旧实例要求重读，取消订阅不停止任务', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-events-')),
    workspace = join(home, 'project')
  mkdirSync(workspace)
  const app = await openTrees({ home, workspace, trusted: true, connections: [{ id: 'm', ...fixture }] })
  const session = await app.sessions.create({ name: '事件' }),
    a = session.initialBranchId
  const c = channel(session, 2)
  t.after(async () => {
    await c.close()
    await app.close()
    rmSync(home, { force: true, recursive: true })
  })
  const v0 = (await session.snapshot()).version
  await session.control({ branch: a, kind: 'stop', guard: await session.guard(a, 'stop') })
  await session.send({ to: a, text: '排队' })
  const frames: string[] = []
  const off = await c.subscribe(session.epoch, v0, (f) =>
    frames.push(f.type === 'change' ? f.type + '/' + f.change.version : f.type),
  )
  assert.deepEqual(frames, ['change/' + (v0 + 1), 'change/' + (v0 + 2), 'ready'])
  await session.send({ to: a, text: '排队2' })
  off()
  await session.send({ to: a, text: '排队3' })
  assert.equal(frames.at(-1), 'change/' + (v0 + 3))
  const resets: string[] = []
  for (const epoch of [session.epoch, 'old'])
    await c.subscribe(epoch, v0, (f) => resets.push(f.type === 'reset' ? f.reason : f.type))
  assert.deepEqual(resets, ['expired', 'epoch'])
})

test('自定义模型目录仅接受确认后的地址和可选密钥，拒绝隐式读取和额外参数', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-model-list-')),
    workspace = join(home, 'project')
  mkdirSync(workspace)
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const { router } = await import('../../src/server/router.ts')
  const requests: (string | null)[] = []
  const app = await openTrees({
    workspace,
    home,
    trusted: true,
    fetch: async (_, init) => {
      requests.push(new Headers(init?.headers).get('authorization'))
      return Response.json({ data: [{ id: 'demo' }] })
    },
  })
  const api = router(app)
  t.after(async () => {
    await api.close()
    await app.close()
  })
  const url = new URL('http://local/v1/connections/models')
  const call = (body: unknown) => api.handle('POST', url, body)
  const baseUrl = 'https://relay.example/v1'
  const args = { baseUrl, confirmed: true }
  await assert.rejects(api.handle('GET', url, undefined), /not_found/)
  for (const body of [
    { baseUrl },
    { ...args, confirmed: false },
    { ...args, keyless: true },
    { ...args, existing: 'another' },
    { ...args, apiKey: '' },
  ])
    await assert.rejects(call(body), /invalid_request/)
  assert.deepEqual(requests, [])
  assert.deepEqual(await call(args), ['demo'])
  assert.deepEqual(await call({ ...args, apiKey: 'once-only' }), ['demo'])
  assert.deepEqual(requests, [null, 'Bearer once-only'])
})

test('自定义网关批量添加需明确确认，模型行不能替换服务地址或注入凭据', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-batch-'))
  const workspace = join(home, 'demo')
  mkdirSync(workspace)
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const { router } = await import('../../src/server/router.ts')
  const app = await openTrees({ workspace, home, trusted: true })
  const api = router(app)
  t.after(async () => {
    await api.close()
    await app.close()
  })
  const add = (body: unknown) => api.handle('POST', new URL('http://local/v1/connections/batch'), body)
  const model = { id: 'first', model: 'alpha', maxTokens: 4096, reasoning: 'effort-5' }
  const request = {
    version: (await app.workspace()).version,
    provider: '网关',
    baseUrl: 'https://example.org/v1',
    apiKey: 'fixture-test-credential',
    remember: true,
    confirmed: true,
    models: [model, { id: 'second', model: 'beta', maxTokens: 4096 }],
  }
  await assert.rejects(add({ ...request, confirmed: false }), /invalid_request/)
  for (const field of ['baseUrl', 'apiKey', 'preset', 'credentialRef']) {
    await assert.rejects(
      add({ ...request, models: [{ ...model, [field]: 'not-allowed' }] }),
      /invalid_request/,
    )
  }
  assert.equal((await app.workspace()).connections.length, 0)
  const result = await add(request)
  assert.doesNotMatch(JSON.stringify(result), /fixture-test-credential|credentialRef/)
  const [a, b] = (await app.workspace()).connections
  assert.equal(a.group, b.group)
  assert.deepEqual(a.levels, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(b.levels, [])
})

test('模型目录、成组授权与思考切换走正式协议，校验失败不改变分支，换钥前核对版本', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-models-')),
    workspace = join(home, 'project')
  mkdirSync(workspace)
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const { router } = await import('../../src/server/router.ts')
  const { capture, frames } = await import('../support/completions.ts')
  const f = capture(() => frames('已收到'))
  const app = await openTrees({ workspace, home, trusted: true, fetch: f.fetch })
  const api = router(app)
  t.after(async () => {
    await api.close()
    await app.close()
  })
  const call = (part: string, body?: unknown) =>
    api.handle(body ? 'POST' : 'GET', new URL('http://local/v1/' + part), body)
  const providers = await call('presets')
  assert.match(JSON.stringify(providers), /deepseek-flash/)
  const params = {
    preset: 'deepseek',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    remember: true,
    apiKey: 'sk-synthetic-only',
    version: (await app.workspace()).version,
    confirmed: true,
  }
  await assert.rejects(
    call('presets', { ...params, baseUrl: 'https://different.invalid/v1' }),
    /invalid_request/,
  )
  const saved = await call('presets', params)
  assert.doesNotMatch(JSON.stringify(saved), /synthetic-only|credentialRef|apiKey/)
  const session = await app.sessions.create({ name: '试用' })
  const start = session.initialBranchId
  const wire = channel(session)
  t.after(() => wire.close())
  const request = {
    sessionId: session.id,
    epoch: session.epoch,
    operationId: 'choose',
    body: {
      kind: 'model',
      branch: start,
      guard: await session.guard(start, 'model'),
      model: 'deepseek/deepseek-v4-pro',
      thinking: 'low',
    },
  }
  await assert.rejects(wire.command(request), /unsupported_thinking/)
  assert.equal((await session.snapshot()).branches[0].model, 'deepseek/deepseek-flash')
  request.body.thinking = 'max'
  await wire.command(request)
  await session.send({ to: start, text: '试用' })
  await session.idle()
  assert.match(JSON.stringify(f.packets[0]), /"reasoning_effort":"max"/)
  const view = await app.workspace()
  const revoke = { id: request.body.model, version: view.version, confirmed: true }
  await call('credentials/forget', revoke)
  assert.equal((await app.workspace()).connections.filter((x) => x.available).length, 0)
  await assert.rejects(call('credentials', { ...revoke, apiKey: 'fake-secret' }), /settings_changed/)
})
