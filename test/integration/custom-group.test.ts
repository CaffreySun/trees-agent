import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { type AppOptions, openTrees } from '../../src/sdk/index.ts'

function environment() {
  const home = mkdtempSync(join(tmpdir(), 'trees-custom-'))
  const workspace = join(home, 'project')
  mkdirSync(workspace)
  return { trusted: true, home, workspace, dataDir: join(home, 'data') }
}

async function reopen(t: TestContext, options: AppOptions & { home: string }) {
  const app = await openTrees(options)
  t.after(async () => {
    await app.close()
    rmSync(options.home, { recursive: true, force: true })
  })
  return app
}

const first = { id: 'quick', model: 'demo/fast', maxTokens: 512, contextWindow: 8000 }
const second = {
  id: 'analysis',
  model: 'demo/reason',
  maxTokens: 4096,
  contextWindow: 64000,
  maxBatchBytes: 12000,
  reasoning: 'effort' as const,
}
const gateway = {
  provider: '测试网关',
  baseUrl: 'https://relay.example/api/v1/',
  apiKey: 'sk-custom-example',
  remember: true,
  models: [first, second],
}

test('同一网关一次保存多项，模型参数独立，重开后仍按组补充和清除密钥', async (t) => {
  const options = environment()
  const app = await openTrees(options)
  const initial = await app.workspace()
  const saved = await app.settings.addConnections({ ...gateway, version: initial.version })
  assert.notEqual(saved.version, initial.version)
  assert.equal(saved.connections.length, 2)
  for (const [i, connection] of saved.connections.entries()) {
    assert.equal(connection.provider, '测试网关')
    assert.equal(connection.baseUrl, 'https://relay.example/api/v1')
    assert.equal(connection.group, 'quick')
    assert.equal(connection.shared, 2)
    assert.equal(connection.available, true)
    assert.equal(connection.temporary, false)
    assert.partialDeepStrictEqual(connection, gateway.models[i])
  }
  assert.deepEqual(saved.connections[0].levels, [])
  assert.deepEqual(saved.connections[1].levels, ['low', 'medium', 'high'])
  await app.close()
  const disk = readFileSync(join(options.dataDir, 'settings.json'), 'utf8')
  assert.match(disk, /sk-custom-example/)
  assert.doesNotMatch(JSON.stringify(saved), /sk-custom|apiKey|credentialRef/)

  const reopened = await reopen(t, options)
  const before = await reopened.workspace()
  assert.deepEqual(before.connections, saved.connections)
  assert.ok(before.connections.every((c) => c.available))
  const after = await reopened.settings.supply('analysis', 'sk-new-example', before.version)
  assert.ok(after.connections.every((c) => c.available))
  const diskAfterUpdate = readFileSync(join(options.dataDir, 'settings.json'), 'utf8')
  assert.match(diskAfterUpdate, /sk-new-example/)
  assert.doesNotMatch(diskAfterUpdate, /sk-custom-example/)
  const cleared = await reopened.settings.forget('quick', after.version)
  assert.ok(cleared.connections.every((c) => !c.available))
})

test('免密可以同时保存多个模型，重开不读取凭据，也不能混传密钥', async (t) => {
  const options = environment()
  const app = await openTrees(options)
  const { version } = await app.workspace()
  const request = {
    ...gateway,
    version,
    baseUrl: 'http://127.0.0.1:11434',
    keyless: true as const,
    apiKey: undefined,
  }
  const add = app.settings.addConnections
  await assert.rejects(add({ ...request, apiKey: 'sk-unexpected' }), /invalid_keyless/)
  await assert.rejects(add({ ...request, baseUrl: 'file:///tmp/model' }), /invalid_endpoint/)
  const saved = await add(request)
  assert.equal(saved.connections.length, 2)
  assert.ok(saved.connections.every((c) => c.baseUrl === 'http://127.0.0.1:11434/v1'))
  assert.ok(saved.connections.every((c) => c.keyless && c.available && c.shared === 1))
  await app.close()
  const reopened = await reopen(t, {
    ...options,
    credentials: async () => assert.fail('免密连接不应查找密钥'),
  })
  assert.deepEqual((await reopened.workspace()).connections, saved.connections)
})

test('非回环地址也可以保存为免密连接，重开不读取凭据', async (t) => {
  const options = environment()
  const app = await openTrees(options)
  const { version } = await app.workspace()
  const request = {
    ...gateway,
    version,
    baseUrl: 'http://192.168.1.20:11434',
    keyless: true as const,
    apiKey: undefined,
  }
  const saved = await app.settings.addConnections(request)
  assert.ok(
    saved.connections.every(
      (c) => c.baseUrl === 'http://192.168.1.20:11434/v1' && c.keyless && c.available,
    ),
  )
  await app.close()
  const reopened = await reopen(t, {
    ...options,
    credentials: async () => assert.fail('免密连接不应查找密钥'),
  })
  assert.deepEqual((await reopened.workspace()).connections, saved.connections)
})

test('单项不能覆盖网关、凭据或预设，任一项无效时整批不写入', async (t) => {
  const options = environment()
  const app = await openTrees(options)
  const add = app.settings.addConnections
  const original = await app.settings.addConnection(
    {
      ...first,
      provider: gateway.provider,
      baseUrl: gateway.baseUrl,
      apiKey: 'sk-original-example',
    },
    true,
  )
  const request = { ...gateway, version: original.version }
  const third = { id: 'third', model: 'demo/third', maxTokens: 100 }
  for (const extra of [
    { baseUrl: 'https://other.example/v1' },
    { provider: '其他' },
    { preset: 'openai' },
    { apiKey: 'sk-extra' },
    { keyless: true },
    { credentialRef: 'OTHER_KEY' },
  ]) {
    await assert.rejects(
      add({ ...request, models: [second, { ...third, ...extra }] }),
      /invalid_connection/,
    )
  }
  await assert.rejects(add({ ...request, models: [second, first] }), /connection_exists/)
  await assert.rejects(add({ ...request, models: [second, second] }), /connection_exists/)
  await assert.rejects(
    add({ ...request, models: [second, { ...third, contextWindow: 20 }] }),
    /invalid_limit/,
  )
  assert.deepEqual(await app.workspace(), original)
  await app.close()
  const reopened = await reopen(t, options)
  assert.deepEqual(
    (await reopened.workspace()).connections.map((c) => c.id),
    ['quick'],
  )
})

test('密钥字符串可以出现在连接名称、模型标识和地址中', async () => {
  const options = environment()
  const app = await openTrees(options)
  const { version } = await app.workspace()
  const key = gateway.apiKey
  const saved = await app.settings.addConnections({
    ...gateway,
    version,
    baseUrl: 'https://relay.example/v1/' + key,
    models: [{ id: 'name-' + key, model: 'model-' + key, maxTokens: 512 }],
  })
  assert.equal(saved.connections[0].id, 'name-' + key)
  assert.equal(saved.connections[0].model, 'model-' + key)
  assert.equal(saved.connections[0].baseUrl, 'https://relay.example/v1/' + key)
  await app.close()
})

test('每批须有 1 到 128 项，旧版本不得追加，临时批次不会跨重启保留', async (t) => {
  const options = environment()
  const app = await openTrees(options)
  const add = app.settings.addConnections
  const { version } = await app.workspace()
  const request = { ...gateway, remember: false, version }
  const models = Array.from({ length: 128 }, (_, i) => ({
    id: 'id-' + i,
    model: 'demo/' + i,
    maxTokens: 512,
  }))
  await assert.rejects(add({ ...request, models: [] }), /invalid_connections/)
  await assert.rejects(add({ ...request, models: [...models, first] }), /invalid_connections/)
  await assert.rejects(add({ ...request, apiKey: undefined }), /no_credentials/)
  const batch = await add({ ...request, models })
  assert.equal(batch.connections.length, 128)
  assert.ok(batch.connections.every((c) => c.temporary && c.shared === 128))
  await assert.rejects(add({ ...request, models: [first] }), /settings_changed/)
  const more = await add({ ...request, version: batch.version, models: [first] })
  assert.equal(more.connections.length, 129)
  assert.equal(more.connections.at(-1)?.shared, 1)
  await app.close()
  const reopened = await reopen(t, options)
  assert.deepEqual((await reopened.workspace()).connections, [])
})
