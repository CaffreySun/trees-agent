import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { channel } from '../../src/server/session.ts'
import { fixture } from '../support/completions.ts'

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
