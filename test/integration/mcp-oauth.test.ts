import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { TreesError } from '../../src/core/ledger.ts'
import type { McpOAuthRequest } from '../../src/protocol/mcp.ts'
import { mcpCredentials } from '../../src/sdk/mcp-credentials.ts'
import type { McpBinding } from '../../src/sdk/mcp-runtime.ts'
import { HttpTransport } from '../../src/sdk/mcp-transport-http.ts'
import { provider, credentials as values } from '../support/mcp-oauth.ts'

const password = 'test-passphrase-unique'
const signal = () => new AbortController().signal
const fails =
  (code = 'mcp_oauth_failed') =>
  (error: unknown) =>
    error instanceof TreesError &&
    error.code === code &&
    (error.message === code || error.message.startsWith(code + ': '))
async function setup(t: TestContext) {
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'trees-oauth-')))
  const api = await provider()
  t.after(() => {
    api.close()
    rmSync(data, { recursive: true, force: true })
  })
  const target: McpBinding = {
    id: randomUUID(),
    config: { transport: 'http', url: api.url, name: '合成文档' },
  }
  function open() {
    const store = mcpCredentials({ data, identity: 'sample', verify: () => {} })
    t.after(() => store.close())
    return store
  }
  const store = open()
  function request(): McpOAuthRequest {
    return { id: target.id, flowId: randomUUID(), revision: 'revision', confirmed: true }
  }
  return { store, target, api, request, data, open }
}

function callback(authorizationUrl: string) {
  const params = new URL(authorizationUrl).searchParams
  const url = new URL(params.get('redirect_uri') ?? '')
  url.searchParams.set('state', params.get('state') ?? '')
  url.searchParams.set('code', values.code)
  return url
}
test('OAuth 动态注册、PKCE、错误 state、单次换码、并发续期和重开后注销', async (t) => {
  const { api, store, target, request, open, data } = await setup(t)
  const input = { ...request(), remember: true as const, passphrase: password }
  const flow = await store.authorize(target, input, signal())
  assert.deepEqual(store.view(target), { oauth: { flowId: input.flowId, status: 'pending' } })
  const auth = new URL(flow.authorizationUrl)
  const params = auth.searchParams
  const registered = JSON.parse(api.at('/register')[0].body)
  assert.equal(registered.application_type, 'native')
  assert.deepEqual(registered.redirect_uris, [params.get('redirect_uri')])
  assert.deepEqual(registered.grant_types, ['authorization_code', 'refresh_token'])
  assert.equal(params.get('resource'), api.url)
  assert.equal(params.get('scope'), 'docs.read docs.list')
  assert.equal(params.get('code_challenge_method'), 'S256')
  assert.equal(params.get('client_id'), 'synthetic-dynamic')
  assert.match(params.get('state') ?? '', /^[\w-]{43}$/)
  assert.notEqual(params.get('state'), input.flowId)
  assert.equal(params.has('code_verifier'), false)
  const wrongPath = callback(flow.authorizationUrl)
  wrongPath.pathname = '/another/callback'
  assert.equal((await fetch(wrongPath)).status, 400)
  assert.equal((await fetch(callback(flow.authorizationUrl), { method: 'POST' })).status, 400)
  const bad = callback(flow.authorizationUrl)
  bad.searchParams.append('state', 'bad')
  assert.equal((await fetch(bad)).status, 400)
  bad.searchParams.set('state', 'bad')
  assert.equal((await fetch(bad)).status, 400)
  assert.equal(api.at('/token').length, 0)
  const page = await fetch(auth)
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.ok(!(await page.text()).includes(values.code))
  await flow.completion
  await assert.rejects(fetch(page.url))
  assert.equal(api.at('/token').length, 1)
  assert.deepEqual(store.view(target), {
    remembered: { locked: false },
    oauth: { status: 'authorized', flowId: flow.flowId, remembered: true },
  })
  const runtime = await store.resolve(target, {}, signal())
  const client = new HttpTransport(api.url, runtime)
  t.after(() => client.close())
  await Promise.all(
    [1, 2].map((id) =>
      client.send({ jsonrpc: '2.0', method: 'resources/read', params: { uri: 'docs://ready' }, id }),
    ),
  )
  assert.equal(api.at('/token').length, 2)
  assert.deepEqual(
    api
      .at('/mcp/')
      .filter((r) => r.method === 'POST')
      .map((r) => r.headers.authorization),
    Array(2).fill('Bearer ' + values.next),
  )
  for (const secret of [values.token, values.next, values.refresh, values.rotated]) {
    assert.throws(() => runtime.checkEcho?.({ [secret]: true }), fails('mcp_invalid_response'))
  }
  await store.close()
  const directory = join(data, 'mcp-credentials')
  const disk = readdirSync(directory)
    .map((name) => readFileSync(join(directory, name), 'utf8'))
    .join()
  assert.ok(disk)
  for (const value of [...Object.values(values), password]) assert.ok(!disk.includes(value))
  const second = open()
  assert.deepEqual(second.view(target), { remembered: { locked: true } })
  await assert.rejects(second.resolve(target, {}, signal()), fails('mcp_locked'))
  await second.unlock(target, password, signal())
  api.options.issuer = api.issuer + '/'
  await assert.rejects(second.resolve(target, {}, signal()), fails())
  api.options.issuer = ''
  api.options.tokenEndpoint = api.base + '/other'
  await assert.rejects(second.resolve(target, {}, signal()), fails())
  api.options.tokenEndpoint = ''
  const restored = await second.resolve(target, {}, signal())
  assert.equal(await restored.getToken?.(signal()), values.next)
  assert.equal(api.at('/token').length, 2)
  await second.logout(target)
  assert.ok(restored.getToken)
  await assert.rejects(restored.getToken(signal()), fails('mcp_cancelled'))
  assert.deepEqual(
    api.at('/revoke').map((x) => new URLSearchParams(x.body).get('token')),
    [values.rotated, values.next],
  )
  assert.deepEqual(second.view(target), {})
  assert.deepEqual(readdirSync(directory), [])
})

test('锁定时单独退出 OAuth，手填秘密仍需原口令且不会随之删除', async (t) => {
  const { store, open, api, request, target } = await setup(t)
  assert.equal(target.config.transport, 'http')
  target.config.headers = { 'X-Service-Key': { kind: 'secret' } }
  const secret = 'synthetic-stored-header'
  const saved = { remember: true as const, passphrase: password }
  await store.resolve(target, { ...saved, secrets: { 'X-Service-Key': secret } }, signal())
  const flow = await store.authorize(target, { ...request(), ...saved }, signal())
  await fetch(flow.authorizationUrl)
  await flow.completion
  await store.close()
  const second = open()
  await second.logout(target)
  assert.deepEqual(second.view(target), { remembered: { locked: true } })
  await second.unlock(target, password, signal())
  const runtime = await second.resolve(target, {}, signal())
  assert.equal(runtime.headers?.['X-Service-Key'], secret)
  assert.equal(runtime.getToken, undefined)
  assert.equal(api.at('/revoke').length, 0)
  await second.forget(target)
  assert.deepEqual(second.view(target), {})
})

test('OAuth 预注册、根资源元数据和 OIDC 回退，密钥只交给确认过的 issuer', async (t) => {
  const { api, store, target, request } = await setup(t)
  Object.assign(api.options, { challenge: false, openid: true, iss: false, expires: 3600 })
  const input = {
    ...request(),
    issuer: api.issuer,
    clientId: values.client,
    clientSecret: values.secret,
    scopes: ['docs.read'],
  }
  const flow = await store.authorize(target, input, signal())
  assert.ok(!flow.authorizationUrl.includes(values.secret))
  assert.equal(new URL(flow.authorizationUrl).searchParams.get('scope'), 'docs.read')
  assert.equal(api.at('/register').length, 0)
  await fetch(flow.authorizationUrl)
  await flow.completion
  assert.deepEqual(
    api.requests.slice(1, 6).map((r) => r.path),
    [
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-authorization-server/identity',
      '/.well-known/openid-configuration/identity',
      '/identity/.well-known/openid-configuration',
    ],
  )
  assert.deepEqual(
    api.requests.filter((r) => r.headers.authorization).map((r) => r.path),
    ['/token'],
  )
  assert.equal(
    api.at('/token')[0].headers.authorization,
    'Basic ' + Buffer.from(values.client + ':' + values.secret).toString('base64'),
  )
  assert.equal(api.at('/token')[0].body.includes(values.secret), false)
  const runtime = await store.resolve(target, {}, signal())
  assert.equal(await runtime.getToken?.(signal()), values.token)
  assert.throws(() => runtime.checkEcho?.({ text: values.secret }), fails('mcp_invalid_response'))
  const client = new HttpTransport(api.url, runtime)
  t.after(() => client.close())
  api.options.status = 401
  await assert.rejects(
    client.send({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'write' }, id: 1 }),
    fails('mcp_auth_failed'),
  )
  assert.equal(api.at('/mcp/').filter((r) => r.method === 'POST').length, 1)
  assert.equal(api.at('/token').length, 1)
  assert.equal(api.at('/elsewhere').length, 0)
})

test('OAuth 拒绝错误资源、签发方、目标、缺少 S256 及未经绑定的客户端秘密', async (t) => {
  const { api, store, target, request } = await setup(t)
  const input = { ...request(), clientId: values.client, clientSecret: values.secret }
  for (const issuer of [undefined, api.issuer + '/', api.base + '/another']) {
    await assert.rejects(store.authorize(target, { ...input, issuer }, signal()), fails())
  }
  const initial = { ...api.options }
  for (const change of [
    { resource: api.base + '/other' },
    { issuer: api.issuer + '/' },
    { pkce: false },
    { tokenEndpoint: 'https://example.invalid/token' },
  ]) {
    Object.assign(api.options, initial, change)
    await assert.rejects(store.authorize(target, request(), signal()), fails())
  }
  assert.equal(api.at('/token').length + api.at('/register').length, 0)
  assert.ok(!JSON.stringify(store.view(target)).includes(values.secret))
})

test('OAuth 错误或重复回调、超时与取消均不换码，重新授权生成新 state', async (t) => {
  const { api, store, target, request } = await setup(t)
  const states = new Set<string>()
  for (const fields of [
    {},
    { iss: api.issuer + '/' },
    { iss: api.issuer, error: 'denied', error_description: values.secret },
    { iss: api.issuer, code: 'again' },
  ]) {
    const flow = await store.authorize(target, request(), signal())
    const url = callback(flow.authorizationUrl)
    states.add(url.searchParams.get('state') ?? '')
    for (const [name, value] of Object.entries(fields)) url.searchParams.append(name, value)
    const page = await fetch(url)
    assert.equal(page.status, 400)
    assert.ok(!(await page.text()).includes(values.secret))
    await assert.rejects(flow.completion, fails())
    assert.deepEqual(store.view(target).oauth, {
      status: 'failed',
      flowId: flow.flowId,
      error: 'mcp_oauth_failed',
    })
  }
  for (const reason of [new DOMException('deadline', 'TimeoutError'), values.secret]) {
    const controller = new AbortController()
    const flow = await store.authorize(target, request(), controller.signal)
    const url = callback(flow.authorizationUrl)
    states.add(url.searchParams.get('state') ?? '')
    controller.abort(reason)
    await assert.rejects(
      flow.completion,
      fails(typeof reason === 'string' ? 'mcp_cancelled' : 'mcp_timeout'),
    )
    await assert.rejects(fetch(url))
    assert.deepEqual(store.view(target), {})
  }
  assert.equal(states.size, 6)
  assert.equal(api.at('/token').length, 0)
})

test('OAuth 换码不跟随重定向，续期失败不发送工具操作', async (t) => {
  const { api, store, target, request } = await setup(t)
  api.options.redirect = true
  const first = await store.authorize(target, request(), signal())
  await fetch(first.authorizationUrl)
  await assert.rejects(first.completion, fails())
  assert.equal(api.at('/elsewhere').length, 0)
  api.options.redirect = false
  api.options.refreshStatus = 401
  const second = await store.authorize(target, request(), signal())
  await fetch(second.authorizationUrl)
  await second.completion
  const runtime = await store.resolve(target, {}, signal())
  const client = new HttpTransport(api.url, runtime)
  t.after(() => client.close())
  await assert.rejects(
    client.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'write' } }),
    fails(),
  )
  assert.equal(api.at('/mcp/').filter((r) => r.method === 'POST').length, 0)
  assert.equal(api.at('/token').length, 3)
})
