import assert from 'node:assert/strict'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { TreesError } from '../../src/core/ledger.ts'
import type { McpReference } from '../../src/protocol/mcp.ts'
import { forgetRemovedMcpTarget, mcpCredentials } from '../../src/sdk/mcp-credentials.ts'
import type { McpBinding } from '../../src/sdk/mcp-runtime.ts'
import { HttpTransport } from '../../src/sdk/mcp-transport-http.ts'
import { linkDirectory } from '../support/links.ts'
import { endpoint, json, reply } from '../support/mcp-client-server.ts'

const token = 'synthetic-bearer-only'
const key = 'synthetic-private-header'
const passphrase = 'synthetic-key-store-passphrase'
const signal = () => new AbortController().signal
const github: McpBinding = {
  id: 'shared-id',
  config: {
    name: 'GitHub',
    transport: 'http',
    url: 'https://api.githubcopilot.com/mcp/',
    bearer: { kind: 'secret' },
    headers: { 'X-Service-Key': { kind: 'secret' }, 'X-Scope': { kind: 'literal', value: 'read' } },
  },
}
const input = { token, secrets: { 'X-Service-Key': key } }
const save = { ...input, remember: true as const, passphrase }
const fails = (code: string) => (e: unknown) =>
  e instanceof TreesError && e.code === code && (e.message === code || e.message.startsWith(code + ': '))
function setup(t: TestContext) {
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'trees-credential-')))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const directory = join(data, 'mcp-credentials')
  const open = (identity = 'project-a', verify = () => {}) => {
    const store = mcpCredentials({ identity, data, verify })
    t.after(() => store.close())
    return store
  }
  return { directory, data, open }
}

test('临时 Bearer 和请求头仅交给确认的 HTTP 目标，缺失引用和协议头覆盖会被拒绝', async (t) => {
  const { data, open } = setup(t)
  const store = open()
  const { target, log } = await endpoint(t, (r, res) => {
    json(res, reply(r, { prompts: [{ name: 'sample', description: key }] }))
    return true
  })
  const binding = { id: github.id, config: { ...github.config, ...target } }
  const runtime = await store.resolve(binding, input, signal())
  assert.equal(runtime.token, token)
  assert.deepEqual({ ...runtime.headers }, { 'X-Service-Key': key, 'X-Scope': 'read' })
  const transport = new HttpTransport(target.url, runtime)
  t.after(() => transport.close())
  await transport.send({ jsonrpc: '2.0', method: 'prompts/list', id: 1 })
  assert.equal(log[0].headers.authorization, 'Bearer ' + token)
  assert.equal(log[0].headers['x-service-key'], key)
  assert.equal(log[0].headers['x-scope'], 'read')
  assert.deepEqual(store.view(binding), {})
  assert.deepEqual(readdirSync(data), [])
  await assert.rejects(store.resolve(binding, {}, signal()), fails('mcp_secret_required'))
  await assert.rejects(
    store.resolve(binding, { ...input, secrets: { ...input.secrets, unknown: key } }, signal()),
    fails('invalid_mcp_config'),
  )
  for (const name of [
    'Host',
    'McP-Name',
    'Mcp-Session-Id',
    'MCP-Param-Doc',
    'content-length',
    'Content-Type',
    'Transfer-Encoding',
  ]) {
    assert.throws(
      () => new HttpTransport(target.url, { headers: { [name]: 'unexpected' } }),
      fails('invalid_mcp_config'),
    )
  }
  assert.throws(
    () => new HttpTransport(target.url, { headers: { 'X-Key': 'a\r\nX-Test: injected' } }),
    fails('mcp_auth_failed'),
  )
  assert.throws(
    () => new HttpTransport(target.url, { token, getToken: async () => token }),
    fails('invalid_mcp_config'),
  )
  assert.equal(log.length, 1)
})

test('用户自写的认证和代理请求头原样转发，Bearer 令牌接受任意非控制字符', async (t) => {
  const { target, log } = await endpoint(t, (r, res) => {
    json(res, reply(r, { tools: [] }))
    return true
  })
  const address = new URL(target.url)
  address.username = 'url-user'
  address.password = 'url-pass'
  const client = new HttpTransport(address.href, {
    token: 'ignored-when-header-is-set',
    headers: {
      Authorization: 'Basic dXNlcjpwYXNz',
      Cookie: 'session=synthetic',
      Origin: 'https://example.org',
      'X-Forwarded-For': '203.0.113.9',
    },
  })
  t.after(() => client.close())
  const first = Promise.withResolvers<unknown>()
  client.onmessage = (message) => first.resolve(message)
  await client.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  await first.promise
  assert.equal(log[0].headers.authorization, 'Basic dXNlcjpwYXNz')
  assert.equal(log[0].headers.cookie, 'session=synthetic')
  assert.equal(log[0].headers.origin, 'https://example.org')
  assert.equal(log[0].headers['x-forwarded-for'], '203.0.113.9')
  const custom = 'tok:en!/with+chars='
  const bearer = new HttpTransport(target.url, custom)
  t.after(() => bearer.close())
  const second = Promise.withResolvers<unknown>()
  bearer.onmessage = (message) => second.resolve(message)
  await bearer.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  await second.promise
  assert.equal(log[1].headers.authorization, 'Bearer ' + custom)
  assert.throws(() => new HttpTransport(target.url, { token: 'bad\r\ntoken' }), fails('mcp_auth_failed'))
  assert.throws(
    () => new HttpTransport(target.url, { token: 'bad\u0000token' }),
    fails('mcp_auth_failed'),
  )
})

test('只在确认后解析指定环境变量，检查 HTTP 和 stdio 的敏感值及嵌套键', async (t) => {
  const { open, data } = setup(t)
  const store = open()
  const name = 'TREES_MCP_FIXTURE_' + process.pid
  const env = { kind: 'env' as const, name }
  const remote: McpBinding = {
    id: 'remote',
    config: {
      name: '库',
      transport: 'http',
      url: 'https://example.invalid/mcp',
      bearer: env,
      headers: { 'X-Key': env },
    },
  }
  const local: McpBinding = {
    id: 'local',
    config: {
      name: '库',
      transport: 'stdio',
      command: 'node',
      args: [],
      env: {
        LIBRARY_TOKEN: env,
        OTHER: { kind: 'secret' },
        MODE: { kind: 'literal', value: 'fixture' },
      },
    },
  }
  assert.deepEqual(store.view(local), {})
  await assert.rejects(store.resolve(remote, {}, signal()), fails('mcp_secret_required'))
  process.env[name] = token
  t.after(() => {
    delete process.env[name]
  })
  const runtime = await store.resolve(remote, {}, signal())
  assert.equal(runtime.token, token)
  assert.equal(runtime.headers?.['X-Key'], token)
  await assert.rejects(store.resolve(remote, { token: key }, signal()), fails('invalid_mcp_config'))
  const values = await store.resolve(local, { secrets: { OTHER: key } }, signal())
  assert.deepEqual({ ...values.env }, { LIBRARY_TOKEN: token, OTHER: key, MODE: 'fixture' })
  assert.deepEqual(readdirSync(data), [])
})

test('明文、环境和秘密槽都解析为原值，明文 Bearer 与请求头可直接使用', async (t) => {
  const store = setup(t).open()
  const name = 'TREES_MCP_MODE_' + process.pid
  t.after(() => {
    delete process.env[name]
  })
  process.env[name] = 'plain-env-value'
  const config = { name: '资料', transport: 'stdio' as const, command: 'node', args: [] }
  function local(field: string, source: McpReference, secrets?: Record<string, string>) {
    const target = { id: 'local', config: { ...config, env: { [field]: source } } }
    return store.resolve(target, { secrets }, signal())
  }
  assert.equal((await local('HEADLESS', { kind: 'literal', value: '1' })).env?.HEADLESS, '1')
  assert.equal((await local('LANG', { kind: 'env', name })).env?.LANG, 'plain-env-value')
  assert.equal(
    (await local('API_KEY', { kind: 'secret' }, { API_KEY: 'entered-secret' })).env?.API_KEY,
    'entered-secret',
  )
  const remote = { name: '资料', transport: 'http' as const, url: 'https://example.invalid/mcp' }
  const runtime = await store.resolve(
    {
      id: 'plain',
      config: {
        ...remote,
        bearer: { kind: 'literal', value: 'plain-token' },
        headers: { 'X-Api-Key': { kind: 'literal', value: 'plain-key' } },
      },
    },
    {},
    signal(),
  )
  assert.equal(runtime.token, 'plain-token')
  assert.deepEqual({ ...runtime.headers }, { 'X-Api-Key': 'plain-key' })
})

test('记住的密钥在重启后锁定，拒绝错口令、篡改、同名服务或其他项目，忘记后删除', async (t) => {
  const { open, directory } = setup(t)
  const store = open()
  await store.resolve(github, save, signal())
  assert.deepEqual(store.view(github), { remembered: { locked: false } })
  const [name] = readdirSync(directory)
  const path = join(directory, name)
  const original = readFileSync(path, 'utf8')
  assert.ok(original)
  for (const secret of [passphrase, key, token]) assert.ok(!original.includes(secret))
  await store.close()
  const restarted = open()
  assert.deepEqual(restarted.view(github), { remembered: { locked: true } })
  assert.deepEqual(open('project-b').view(github), {})
  assert.deepEqual(restarted.view({ ...github, id: 'other' }), {})
  assert.deepEqual(
    restarted.view({
      id: github.id,
      config: { ...github.config, transport: 'http', url: 'https://api.githubcopilot.com/other' },
    }),
    {},
  )
  await assert.rejects(restarted.unlock(github, 'wrong-password', signal()), fails('mcp_locked'))
  await restarted.unlock(github, passphrase, signal())
  assert.equal((await restarted.resolve(github, {}, signal())).token, token)
  restarted.release(github)
  assert.deepEqual(restarted.view(github), { remembered: { locked: true } })
  const altered = original.split('.')
  altered[4] = (altered[4][0] === 'A' ? 'B' : 'A') + altered[4].slice(1)
  writeFileSync(path, altered.join('.'))
  await assert.rejects(restarted.unlock(github, passphrase, signal()), fails('mcp_locked'))
  await restarted.forget(github)
  assert.deepEqual(restarted.view(github), {})
  assert.deepEqual(readdirSync(directory), [])
})

test('全局定义移除只清除该 id 和目标，涵盖已关闭项目并保留同名服务与无关文件', async (t) => {
  const { open, directory, data } = setup(t)
  const a = open()
  const b = open('project-b')
  const other = { ...github, id: 'other' }
  const different: McpBinding = {
    id: github.id,
    config: { ...github.config, transport: 'http', url: 'https://example.invalid/mcp' },
  }
  await a.resolve(github, save, signal())
  const before = readdirSync(directory)[0]
  await b.resolve(github, save, signal())
  await b.resolve(different, save, signal())
  await a.resolve(other, save, signal())
  await b.close()
  await a.forget(github)
  assert.deepEqual(open('project-b').view(github), { remembered: { locked: true } })
  await a.resolve(github, save, signal())
  const unrelated = join(directory, before + '.backup')
  writeFileSync(unrelated, 'intact')
  const options = { data, verify: () => {} }
  a.release(github)
  await forgetRemovedMcpTarget(options, github)
  await forgetRemovedMcpTarget(options, github)
  const reopened = open('project-b')
  assert.deepEqual(reopened.view(github), {})
  assert.deepEqual(a.view(github), {})
  assert.deepEqual(reopened.view(different), { remembered: { locked: true } })
  assert.deepEqual(a.view(other), { remembered: { locked: false } })
  assert.equal(readFileSync(unrelated, 'utf8'), 'intact')
  assert.equal(readdirSync(directory).length, 3)
  const linked = join(directory, before)
  linkSync(unrelated, linked)
  await assert.rejects(forgetRemovedMcpTarget(options, github), fails('mcp_storage_unavailable'))
  assert.equal(readFileSync(linked, 'utf8'), 'intact')
})

test('异步派生密钥后复核权限，取消、撤权或存储不可用时不写明文', async (t) => {
  const { open, data, directory } = setup(t)
  let allowed = true
  const store = open('project-a', () => {
    if (!allowed) throw new TreesError('read_only')
  })
  const stop = new AbortController()
  const pending = store.resolve(github, save, stop.signal)
  stop.abort(token)
  await assert.rejects(pending, fails('mcp_cancelled'))
  const revoked = store.resolve(github, save, signal())
  allowed = false
  await assert.rejects(revoked, fails('read_only'))
  assert.deepEqual(readdirSync(data), [])
  allowed = true
  writeFileSync(directory, 'foreign')
  await assert.rejects(store.resolve(github, save, signal()), fails('mcp_storage_unavailable'))
  assert.equal(readFileSync(directory, 'utf8'), 'foreign')
})

test('待续期的工具请求在撤权后零送达，已发送的写入遇到认证失败不重发', async (t) => {
  const { target, log } = await endpoint(t, (_r, res) => {
    res.writeHead(401).end(token)
    return true
  })
  const next = Promise.withResolvers<string>()
  let allowed = true
  const client = new HttpTransport(target.url, {
    getToken: () => next.promise,
    verify() {
      if (!allowed) throw new TreesError('read_only')
    },
  })
  t.after(() => client.close())
  const write = { jsonrpc: '2.0' as const, id: 1, method: 'tools/call', params: { name: 'write' } }
  const pending = client.send(write)
  allowed = false
  next.resolve(token)
  await assert.rejects(pending, fails('read_only'))
  assert.equal(log.length, 0)
  allowed = true
  await assert.rejects(client.send({ ...write, id: 2 }), fails('mcp_auth_failed'))
  assert.equal(log.length, 1)
})

test('凭据子目录可以是符号链接，保存、解锁和删除都作用于真实目录', async (t) => {
  const { open, directory, data } = setup(t)
  const target = join(data, 'external-credentials')
  mkdirSync(target)
  linkDirectory(target, directory)
  const store = open()
  await store.resolve(github, save, signal())
  assert.deepEqual(store.view(github), { remembered: { locked: false } })
  assert.ok(readdirSync(target).length > 0)
  await store.close()
  const restarted = open()
  assert.deepEqual(restarted.view(github), { remembered: { locked: true } })
  await restarted.unlock(github, passphrase, signal())
  assert.equal((await restarted.resolve(github, {}, signal())).token, token)
  await restarted.forget(github)
  assert.deepEqual(restarted.view(github), {})
  assert.deepEqual(readdirSync(target), [])
})
