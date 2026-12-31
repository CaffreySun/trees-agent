import assert from 'node:assert/strict'
import { test } from 'node:test'
import { endpoint, planConnections, selectDefault } from '../../src/policy/connections.ts'
import { endpointAuth } from '../../src/policy/endpoint-credentials.ts'
import { customBaseUrl } from '../../src/policy/local-models.ts'

const base = {
  id: 'x',
  model: 'model',
  provider: 'name',
  baseUrl: 'https://unit.invalid/v1',
  maxTokens: 1024,
  credentialRef: 'stored',
}
test('默认模型按项目、全局、宿主和已知连接依次选择，错误的显式选择不能悄悄回退', () => {
  const known = new Set(['first', 'host', 'global', 'project'])
  assert.deepEqual(selectDefault(known, { project: 'project', global: 'global', host: 'host' }), {
    model: 'project',
    source: 'project',
    missingDefault: false,
  })
  assert.deepEqual(selectDefault(known, { global: 'global', host: 'host' }), {
    model: 'global',
    source: 'global',
    missingDefault: false,
  })
  assert.equal(selectDefault(known, { host: 'host' }).model, 'host')
  assert.equal(selectDefault(known, {}).model, 'first')
  assert.equal(selectDefault(new Set(), {}).model, undefined)
  for (const project of ['bad', '', null, 3]) {
    const missing = selectDefault(known, { project, global: 'global' })
    assert.ok(missing.missingDefault)
    assert.equal(missing.source, 'project')
    assert.notEqual(missing.model, 'global')
  }
})

test('地址和模型同时匹配时才能共用连接，合并时保留保存的容量策略，保存项可带密钥', () => {
  const startup = {
    ...base,
    baseUrl: 'https://UNIT.invalid:443/v1/',
    maxTokens: 4096,
    credentialRef: 'startup',
  }
  const plan = planConnections([base], [startup])
  assert.equal(plan.length, 1)
  assert.equal(plan[0].profile.maxTokens, 1024)
  assert.equal(plan[0].override?.credentialRef, 'startup')
  for (const mismatch of [
    { model: 'other' },
    { baseUrl: 'https://unit.invalid/v2' },
    { baseUrl: 'https://unit.invalid:444/v1' },
  ]) {
    assert.throws(() => planConnections([base], [{ ...startup, ...mismatch }]), /connection_exists/)
  }
  assert.throws(() => planConnections([base, base], []), /connection_exists/)
  assert.equal(
    planConnections([{ ...base, apiKey: 'stored-key', credentialRef: undefined }], [])[0].profile.apiKey,
    'stored-key',
  )
  assert.throws(() => planConnections([{ ...base, provider: 3 }], []), /invalid_connection/)
  assert.throws(() => planConnections([{ ...base, contextWindow: 1024 }], []), /invalid_limit/)
})

test('模型服务地址只校验 HTTP(S) 格式，任意主机、端口和查询参数都可使用', () => {
  for (const base of [
    'http://127.0.0.1:9010',
    'http://localhost:7777',
    'http://[::1]:7000',
    'https://unit.invalid/v1',
    'http://remote.invalid',
    'http://192.168.1.20:11434/v1',
    'https://ignored@unit.invalid',
  ])
    assert.equal(endpoint(base + '/'), base)
  for (const url of ['https://unit.invalid/v1?foo=1', 'https://unit.invalid/v1?'])
    assert.equal(endpoint(url), url)
  assert.equal(endpoint('https://unit.invalid/v1/?foo=1'), 'https://unit.invalid/v1?foo=1')
  // Fragments are not part of an HTTP request, so the address is normalized without one.
  assert.equal(endpoint('https://unit.invalid/v1#part'), 'https://unit.invalid/v1')
  assert.equal(endpoint('https://unit.invalid/v1?foo=1#part'), 'https://unit.invalid/v1?foo=1')
  for (const url of [
    'invalid',
    'file:///tmp/fake',
    'ftp://unit.invalid/v1',
    'https://unit.invalid\\v1',
    'http://',
    'https://unit.invalid/v1\nX',
    'https://unit.invalid/\u0000',
    'https://unit.invalid/\u202e',
    'https://unit.invalid/' + 'a'.repeat(2048),
  ])
    assert.throws(() => endpoint(url), /invalid_endpoint/)
})

test('地址里的账号密码改为 Basic 授权头，地址本身去掉账号并保留查询参数', () => {
  assert.deepEqual(endpointAuth('https://user:p%40ss@gateway.example/v1?tenant=demo'), {
    url: 'https://gateway.example/v1?tenant=demo',
    authorization: 'Basic ' + Buffer.from('user:p@ss').toString('base64'),
  })
  assert.deepEqual(endpointAuth('http://127.0.0.1:11434/v1?tenant=demo'), {
    url: 'http://127.0.0.1:11434/v1?tenant=demo',
  })
})

test('自定义模型查询与配置使用相同的接口前缀，仅根地址补 v1', () => {
  assert.equal(customBaseUrl('http://127.0.0.1:3425'), 'http://127.0.0.1:3425/v1')
  assert.equal(customBaseUrl('https://MODEL.example:443/'), 'https://model.example/v1')
  assert.equal(customBaseUrl('https://model.example/api/v2///'), 'https://model.example/api/v2')
  assert.equal(customBaseUrl('http://[::1]:9000/v1/'), 'http://[::1]:9000/v1')
  assert.equal(customBaseUrl('http://192.168.1.20:11434'), 'http://192.168.1.20:11434/v1')
  assert.equal(
    customBaseUrl('https://gateway.example?tenant=demo'),
    'https://gateway.example/v1?tenant=demo',
  )
  assert.equal(
    customBaseUrl('https://gateway.example/v1?tenant=demo'),
    'https://gateway.example/v1?tenant=demo',
  )
  assert.equal(
    customBaseUrl('https://remote.example/field value'),
    'https://remote.example/field%20value',
  )
  for (const url of [
    'ftp://remote.example',
    'file:///tmp/model',
    'https://remote.example\\url',
    'https://remote.example/\u0000',
    'https://remote.example/' + 'a'.repeat(2048),
  ])
    assert.equal(customBaseUrl(url), undefined)
})

test('同一凭据引用可以在多个地址和预设间复用，同名连接仍须目标一致', () => {
  assert.equal(
    planConnections([base, { ...base, id: 'y', baseUrl: base.baseUrl + '/other' }], []).length,
    2,
  )
  assert.equal(
    planConnections([base], [{ ...base, id: 'y', baseUrl: 'https://other.invalid/v1' }]).length,
    2,
  )
  assert.throws(() => planConnections([base], [{ ...base, preset: 'openai' }]), /connection_exists/)
  assert.equal(planConnections([base, { ...base, id: 'y', model: 'other' }], []).length, 2)
})

test('明确无密钥的服务不限制回环地址，不能带凭据或覆盖已有授权', () => {
  const local = {
    ...base,
    credentialRef: undefined,
    baseUrl: 'http://127.0.0.1:11434/v1',
    keyless: true as const,
  }
  assert.equal(planConnections([local], [])[0].profile.keyless, true)
  for (const baseUrl of [
    'http://192.168.1.20:11434/v1',
    'https://example.org/v1',
    'https://localhost.example.org/v1',
  ])
    assert.equal(planConnections([{ ...local, baseUrl }], [])[0].profile.keyless, true)
  for (const extra of [{ credentialRef: 'stored' }, { apiKey: 'local-only' }, { preset: 'deepseek' }])
    assert.throws(() => planConnections([], [{ ...local, ...extra }]), /invalid_keyless/)
  assert.throws(
    () => planConnections([local], [{ ...base, baseUrl: local.baseUrl }]),
    /connection_exists/,
  )
  assert.throws(() => planConnections([{ ...local, keyless: false }], []), /use_credential_reference/)
})
