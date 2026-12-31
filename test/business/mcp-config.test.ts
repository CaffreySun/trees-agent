import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isMcpConfig, mcpHeaderName } from '../../src/policy/mcp.ts'

const local = {
  name: 'Local',
  transport: 'stdio',
  command: 'node',
  args: ['  a & b  ', '', '中文', '--token-count', '12'],
}
const http = { name: 'Docs', transport: 'http', url: 'https://example.org/mcp' }
const secret = { kind: 'secret' }
const literal = { kind: 'literal', value: 'example' }

test('旧配置兼容，新增字段须严格区分本地和远程，不接受授权和内嵌凭据', () => {
  for (const value of [
    local,
    { ...local, env: { NODE_ENV: literal } },
    { ...local, command: './script', args: ['--flag'] },
    { ...local, command: 'bin/server', args: [] },
    { ...local, command: 'C:\\Program Files\\docs\\server.exe' },
    http,
    { ...http, bearer: secret, legacySse: true, headers: { 'X-Space': literal, 'X-Api-Key': secret } },
    { ...local, cwd: 'C:\\目录 A', env: { REGION: literal, API_KEY: { kind: 'env', name: 'MCP_KEY' } } },
  ])
    assert.equal(isMcpConfig(value), true)
  for (const value of [
    null,
    [],
    {},
    Object.create(local),
    { ...local, name: 'constructor' },
    { ...http, name: '__proto__' },
    { ...local, scope: 'project' },
    { ...http, policy: { default: 'allow' } },
    { ...local, enabled: true },
    { ...http, env: {} },
    { ...local, headers: {} },
    { ...http, legacySse: 'true' },
    { ...http, bearer: literal },
    { ...http, bearer: { kind: 'secret', value: 'example' } },
    { ...http, bearer: { kind: 'env', name: 'A=bad' } },
    { ...http, url: 'http://example.org' },
    { ...http, url: 'https://user@example.org' },
    { ...http, url: http.url + '?key=1' },
    { ...http, url: http.url + '#extra' },
    { ...local, args: ['--api-key', 'test'] },
    { ...local, args: ['--accessToken=demo'] },
    { ...local, args: Array(65).fill('x') },
    { ...local, args: ['x'.repeat(2049)] },
    { ...local, args: [1] },
    { ...local, command: 'node program.js' },
    { ...local, command: '-x' },
    { ...local, command: 'C:relative' },
    { ...local, command: '\\server\\share\\tool' },
    { ...local, cwd: '..' },
    { ...local, cwd: 'C:relative' },
    { ...local, cwd: '/\\host\\share' },
    { ...local, cwd: '\\\\server\\share' },
    { ...local, cwd: '/dir\n2' },
  ])
    assert.equal(isMcpConfig(value), false)
})

test('拒绝明文凭据选项的分离值、赋值和常见拼写，保留文件名和计数参数', () => {
  for (const name of [
    'secret-access-key',
    'private-key',
    'secret-key',
    'access-key',
    'passwd',
    'client-secret',
    'api-key',
    'access-token',
  ]) {
    const camel = name.replace(/-([a-z])/g, (_, initial: string) => initial.toUpperCase())
    for (const key of [name, name.replaceAll('-', '_'), camel, name.toUpperCase()]) {
      for (const args of [[`--${key}`, 'sample'], [`--${key}=sample`], ['--set', `${key}=sample`]]) {
        assert.equal(isMcpConfig({ ...local, args }), false, key)
      }
    }
  }
  const args = ['private-key.mjs', 'access_key.json', '--max-tokens', '512', '--token-count=5']
  assert.ok(isMcpConfig({ ...local, args }))
})

test('环境及头只允许受控字段，拦截大小写冲突、保留项、加载钩子、原型键和控制符', () => {
  for (const key of [
    'PATH',
    'Path',
    'PATHEXT',
    'ComSpec',
    'NPM_CONFIG_REGISTRY',
    'npm_execpath',
    'NODE_OPTIONS',
    'NODE_PATH',
    'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES',
    'TEMP',
    'USERPROFILE',
    'HOME',
    'BASH_ENV',
    'PYTHONPATH',
    'A=B',
    'prototype',
    'constructor',
    '__proto__',
  ])
    assert.equal(isMcpConfig({ ...local, env: { [key]: secret } }), false, key)
  for (const key of [
    'Authorization',
    'HOST',
    'content-Length',
    'Transfer-Encoding',
    'connection',
    'Content-Type',
    'Accept',
    'Last-Event-ID',
    'MCP-Session-Id',
    'mcp-protocol-version',
    'mcp-param-X',
    'Proxy-Authorization',
    'X-Forwarded-Host',
    'Cookie',
    'VIA',
    'Set-Cookie',
    'ACCESS-Control-Allow-Origin',
    'Content_Length',
    'mcp_session_id',
    'X:bad',
    '__proto__',
    'constructor',
  ]) {
    assert.equal(mcpHeaderName(key), false, key)
    assert.equal(isMcpConfig({ ...http, headers: { [key]: secret } }), false, key)
  }
  assert.equal(mcpHeaderName('CONTEXT7_API_KEY'), true)
  assert.equal(isMcpConfig({ ...http, headers: { CONTEXT7_API_KEY: secret } }), true)
  for (const key of [
    'CONTEXT7_API_KEY',
    'API_KEY',
    'AccessToken',
    'SECRET',
    'PASSWORD',
    'Cookie',
    'X-Api-Key',
    'X-Auth',
    'X-Session-Id',
  ]) {
    assert.equal(isMcpConfig({ ...http, headers: { [key]: literal } }), false, key)
    assert.equal(isMcpConfig({ ...local, env: { [key]: literal } }), false, key)
  }
  for (const value of [
    { ...local, env: { A: literal, a: secret } },
    { ...http, headers: { 'X-Test': secret, 'x-test': secret } },
    { ...local, env: { A: { ...literal, value: 'x\0' } } },
    { ...http, headers: { 'X-Mode': { ...literal, value: 'x\r\ny' } } },
    { ...local, env: Object.fromEntries(Array.from({ length: 33 }, (_, i) => ['X' + i, literal])) },
  ])
    assert.equal(isMcpConfig(value), false)
})

test('npx 接受用户自己的参数和本地命令，不再限制为单个公共包名', () => {
  for (const command of ['npx', 'npx.cmd', 'NPX.CMD', 'C:\\Node App\\npx.cmd']) {
    for (const args of [
      ['@playwright/mcp@latest'],
      ['-y', '@playwright/mcp@0.0.88', '--headless'],
      ['--yes', '--', 'docs-mcp@next', '%TEMP% & ^ (one)'],
      [],
      ['-y'],
      ['--call', 'node'],
      ['--script-shell', 'bash'],
      ['--registry=https://my.mirror', '-y', '@acme/mcp-server'],
      ['-p', '@acme/mcp-server', 'mcp-server'],
      ['file:../demo'],
      ['untrusted.tgz'],
      ['.'],
      ['..'],
      ['C:\\docs'],
      ['x/y'],
      ['git+https://example.org/sample'],
      ['@scope/../target'],
      ['pkg;echo'],
      ['package @latest'],
    ])
      assert.equal(isMcpConfig({ ...local, command, args }), true)
  }
})
