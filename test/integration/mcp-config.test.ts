import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { test } from 'node:test'
import { build } from 'esbuild'
import { TreesError } from '../../src/core/ledger.ts'
import type { McpConfig } from '../../src/protocol/mcp.ts'
import { exportMcpConfigs, parseMcpImport } from '../../src/sdk/mcp-config.ts'
import { checkedAction } from '../../src/sdk/mcp-validation.ts'

const privateValue = 'synthetic-no-export-91'
const local = {
  name: '资料.A',
  transport: 'stdio',
  command: 'node',
  args: ['', '  A & (B) %PATH%  ', '中文 "引号"'],
} as const
const remote = { name: '手册', transport: 'http', url: 'https://example.org/mcp' } as const
const secret = { kind: 'secret' } as const
const env = (name: string) => ({ kind: 'env' as const, name })
const literal = (value: string) => ({ kind: 'literal' as const, value })
const invalid = { code: 'invalid_mcp_config' }

test('独立打包的 MCP 配置模块可加载并解析 JSONC 和 TOML，无需运行时依赖目录', async () => {
  const result = await build({
    entryPoints: ['src/sdk/mcp-config.ts'],
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const uri =
    'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64')
  const loaded: typeof import('../../src/sdk/mcp-config.ts') | undefined = await import(uri).catch(
    () => undefined,
  )
  assert.ok(loaded, 'standalone MCP configuration bundle failed to load')
  const preview = loaded.parseMcpImport('// example\n{"servers":{"local":{"command":"node"}}}')
  const server = preview.items[0].config
  assert.ok(server)
  const toml = loaded.exportMcpConfigs([server], 'codex')
  assert.deepEqual(loaded.parseMcpImport(toml).items, preview.items)
})

function only(item: unknown) {
  return parseMcpImport(JSON.stringify({ mcpServers: { demo: item } })).items[0]
}

test('Claude 和 VS Code 配置预览只返回定义，既不执行程序也不读取变量或采用导入授权', (t) => {
  const before = process.env.MCP_IMPORT_SAMPLE
  process.env.MCP_IMPORT_SAMPLE = privateValue
  const spawn = t.mock.method(childProcess, 'spawn', () => assert.fail('unexpected process'))
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected request'))
  syncBuiltinESMExports()
  try {
    const { format, items } = parseMcpImport(
      JSON.stringify({
        mcpServers: {
          playwright: {
            command: 'npx',
            args: ['@playwright/mcp@latest'],
            enabled: true,
            policy: { default: 'allow' },
            autoApprove: ['write'],
          },
          docs: {
            type: 'streamable-http',
            url: remote.url,
            headers: {
              Authorization: `Bearer \${MCP_IMPORT_SAMPLE}`,
              'X-Key': privateValue,
              'X-Mode': 'internal',
            },
          },
          legacy: { type: 'sse', url: 'http://127.0.0.1:1234/sse' },
        },
      }),
    )
    assert.equal(format, 'claude')
    assert.deepEqual(items[0].config, {
      name: 'playwright',
      transport: 'stdio',
      command: 'npx',
      args: ['@playwright/mcp@latest'],
    })
    assert.deepEqual(
      items[0].issues,
      ['enabled', 'policy', 'autoApprove'].map((field) => ({ code: 'unsupported', field })),
    )
    assert.deepEqual(structuredClone(items[1].config), {
      ...remote,
      name: 'docs',
      bearer: env('MCP_IMPORT_SAMPLE'),
      headers: { 'X-Key': literal(privateValue), 'X-Mode': literal('internal') },
    })
    assert.ok(items[1].issues.some((i) => i.code === 'variable'))
    assert.ok(!items[1].issues.some((i) => i.code === 'secret'))
    assert.deepEqual(items[2].config, {
      name: 'legacy',
      transport: 'http',
      url: 'http://127.0.0.1:1234/sse',
      legacySse: true,
    })
    const code = parseMcpImport(`// project tools
   {"servers":{"node":{"type":"stdio","command":"node","env":{"MODE":"  safe  ","TOKEN":"\${env:MCP_IMPORT_SAMPLE}","API_KEY":"\${input:secret}"},"envFile":"${privateValue}",},},
   "inputs":[{"id":"secret","type":"promptString","default":"${privateValue}"}]}`)
    assert.equal(code.format, 'vscode')
    assert.deepEqual(structuredClone(code.items[0].config), {
      transport: 'stdio',
      name: 'node',
      command: 'node',
      args: [],
      env: { MODE: literal('  safe  '), TOKEN: env('MCP_IMPORT_SAMPLE'), API_KEY: secret },
    })
    assert.ok(code.items[0].issues.some((i) => i.code === 'unsupported' && i.field === 'envFile'))
    assert.ok(JSON.stringify(items).includes(privateValue))
    assert.ok(!JSON.stringify(code).includes(privateValue))
    assert.equal(spawn.mock.callCount(), 0)
    assert.equal(network.mock.callCount(), 0)
  } finally {
    if (before === undefined) delete process.env.MCP_IMPORT_SAMPLE
    else process.env.MCP_IMPORT_SAMPLE = before
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('Codex 只识别 MCP 表，按原值保留工作目录、参数、环境和 HTTP 头的来源', () => {
  const preview = parseMcpImport(`model = "unrelated"
[other]
token = "${privateValue}"
[mcp_servers."资料.A"]
command = "npx.cmd"
args = ["-y", "@playwright/mcp@latest", "  a & b  ", ""]
cwd = 'C:\\临时 资料'
env_vars = ["DOC_ID", {name="SAMPLE", source="local"}]
enabled_tools = ["write"]
[mcp_servers."资料.A".env]
API_KEY = "${privateValue}"
MODE = "test"
[mcp_servers."手册"]
url = "${remote.url}"
http_headers = { X-Space = "Team B", X-Api-Key = "${privateValue}" }
env_http_headers = { X-Token = "DOC_TOKEN" }
bearer_token_env_var = "PERSONAL_TOKEN"
http_headers_helper = { command = "ignored", args = ["${privateValue}"] }
`)
  assert.equal(preview.format, 'codex')
  assert.ok(JSON.stringify(preview).includes(privateValue))
  const [a, b] = structuredClone(preview.items)
  assert.deepEqual(a.config, {
    name: local.name,
    transport: 'stdio',
    command: 'npx.cmd',
    args: ['-y', '@playwright/mcp@latest', '  a & b  ', ''],
    cwd: 'C:\\临时 资料',
    env: {
      API_KEY: literal(privateValue),
      MODE: literal('test'),
      DOC_ID: env('DOC_ID'),
      SAMPLE: env('SAMPLE'),
    },
  })
  assert.deepEqual(b.config, {
    ...remote,
    headers: {
      'X-Space': literal('Team B'),
      'X-Api-Key': literal(privateValue),
      'X-Token': env('DOC_TOKEN'),
    },
    bearer: env('PERSONAL_TOKEN'),
  })
  assert.ok(a.issues.some((i) => i.code === 'unsupported' && i.field === 'enabled_tools'))
  assert.ok(b.issues.some((i) => i.code === 'unsupported' && i.field === 'http_headers_helper'))
})

test('三种格式脱敏导出后再导入，保留远程秘密槽和变量名', () => {
  const configs: McpConfig[] = [
    {
      ...local,
      args: [...local.args],
      cwd: '/tmp/Atlas Web',
      env: {
        MCP_TEAM: env('MCP_TEAM'),
        LANGUAGE: literal('中文'),
      },
    },
    {
      ...remote,
      headers: { 'X-Space': literal('Alpha team'), 'X-API-Key': secret, 'X-Auth': env('DOC_TOKEN') },
      bearer: secret,
    },
    { ...remote, name: '另一个服务', bearer: env('BEARER_ENV') },
  ]
  for (const format of ['claude', 'vscode', 'codex'] as const) {
    const text = exportMcpConfigs(configs, format)
    assert.ok(!text.includes(privateValue))
    const preview = parseMcpImport(text)
    assert.equal(preview.format, format)
    assert.deepEqual(structuredClone(preview.items.map((i) => i.config)), configs)
    assert.equal(preview.items.flatMap((i) => i.issues).filter((i) => i.code === 'secret').length, 2)
    if (format === 'vscode') assert.equal(JSON.parse(text).inputs.length, 2)
    if (format === 'codex') assert.match(text, /bearer_token_env_var = "BEARER_ENV"/)
  }
  assert.throws(() => exportMcpConfigs([remote, { ...remote, name: remote.name }], 'codex'), {
    code: 'duplicate_mcp_server',
  })
})

test('命令行凭据值照常导入、保存与导出，不再改写成占位符', () => {
  const args = ['service.mjs', '--secret-access-key', privateValue]
  const item = only({ command: local.command, args })
  assert.deepEqual(structuredClone(item.config), {
    name: 'demo',
    transport: 'stdio',
    command: 'node',
    args,
  })
  assert.deepEqual(item.issues, [])
  const config = item.config
  assert.ok(config)
  assert.deepEqual(checkedAction({ kind: 'add', confirmed: true, config }), {
    kind: 'add',
    confirmed: true,
    config,
  })
  assert.deepEqual(
    checkedAction({ kind: 'import', confirmed: true, scope: 'project', items: [{ config }] }),
    { kind: 'import', confirmed: true, scope: 'project', items: [{ config }] },
  )
  for (const format of ['claude', 'vscode', 'codex'] as const) {
    const text = exportMcpConfigs([config], format)
    assert.ok(text.includes(privateValue))
    assert.deepEqual(structuredClone(parseMcpImport(text).items[0].config), config)
  }
})

test('无效字段和未解析变量不进入预览，凭据字面量照常导入和导出', () => {
  for (const row of [
    { command: 'node', args: [`\${workspaceFolder}/server.js`] },
    { command: 'node', cwd: `\${HOME}/${privateValue}` },
    { command: 'node', env: { NORMAL: '${ID:-' + privateValue + '}' } },
    { url: remote.url, headers: { 'X-Space': 'safe\r\nX-Token: ' + privateValue } },
    { url: remote.url, headers: { 'X-A': '1', 'x-a': '2' } },
    { url: remote.url, command: 'node' },
    { url: remote.url, type: 'unrecognized' },
  ]) {
    const item = only(row)
    assert.equal(item.config, undefined)
    assert.ok(item.issues.length)
    assert.ok(!JSON.stringify(item).includes(privateValue))
  }
  const preserved = only({
    command: 'node',
    args: ['--token', privateValue, '--header', 'Cookie: ' + privateValue],
    cwd: `/tmp/${privateValue}`,
  })
  assert.deepEqual(structuredClone(preserved.config), {
    name: 'demo',
    transport: 'stdio',
    command: 'node',
    args: ['--token', privateValue, '--header', 'Cookie: ' + privateValue],
    cwd: `/tmp/${privateValue}`,
  })
  const custom = only({
    url: remote.url,
    headers: { Authorization: 'Basic ' + privateValue, 'X-Custom': 'Token ' + privateValue },
  })
  assert.deepEqual(structuredClone(custom.config), {
    name: 'demo',
    transport: 'http',
    url: remote.url,
    headers: {
      Authorization: literal('Basic ' + privateValue),
      'X-Custom': literal('Token ' + privateValue),
    },
  })
  assert.deepEqual(custom.issues, [])
  const saved = only({
    url: 'https://' + privateValue + '@example.org/mcp?token=' + privateValue,
    headers: { Authorization: 'Bearer ' + privateValue, 'X-Token': privateValue },
  })
  assert.ok(saved.config)
  assert.deepEqual(structuredClone(saved.config), {
    name: 'demo',
    transport: 'http',
    url: 'https://' + privateValue + '@example.org/mcp?token=' + privateValue,
    headers: {
      Authorization: literal('Bearer ' + privateValue),
      'X-Token': literal(privateValue),
    },
  })
  assert.ok(JSON.stringify(saved).includes(privateValue))
  for (const format of ['claude', 'vscode', 'codex'] as const) {
    const text = exportMcpConfigs([saved.config], format)
    assert.ok(text.includes(privateValue))
    assert.deepEqual(
      structuredClone(parseMcpImport(text).items[0].config),
      structuredClone(saved.config),
    )
  }
  for (const text of [
    '{"mcpServers":{"bad":' + privateValue,
    '[mcp_servers.example]\ncommand = "' + privateValue,
    '[]',
    '{}',
    ' '.repeat(1024 * 1024 + 1),
  ]) {
    assert.throws(
      () => parseMcpImport(text),
      (e) =>
        e instanceof TreesError &&
        e.message === invalid.code &&
        !JSON.stringify(e).includes(privateValue),
    )
  }
})

test('Context7 下划线头原样保留明文或变量名，三种格式均可往返', () => {
  for (const [input, expected] of [
    [privateValue, literal(privateValue)],
    [`\${env:CONTEXT7_API_KEY}`, env('CONTEXT7_API_KEY')],
  ] as const) {
    const url = 'https://mcp.context7.com/mcp'
    const item = only({ type: 'http', url, headers: { CONTEXT7_API_KEY: input } })
    assert.ok(item.config)
    assert.deepEqual(structuredClone(item.config), {
      name: 'demo',
      transport: 'http',
      url,
      headers: { CONTEXT7_API_KEY: expected },
    })
    assert.deepEqual(
      item.issues,
      expected.kind === 'env' ? [{ field: 'CONTEXT7_API_KEY', code: 'variable' }] : [],
    )
    if (expected.kind === 'literal') assert.ok(JSON.stringify(item).includes(privateValue))
    for (const format of ['claude', 'vscode', 'codex'] as const) {
      const text = exportMcpConfigs([item.config], format)
      if (expected.kind === 'literal') assert.ok(text.includes(privateValue))
      assert.deepEqual(parseMcpImport(text).items, [item])
    }
  }
})

test('传输保留头在预览时拒绝，用户自写的认证与代理头原样保留', () => {
  for (const name of [
    'Host',
    'Content-Length',
    'Content-Type',
    'Transfer-Encoding',
    'Content_Length',
    'MCP-Param-ID',
    'Mcp-Session-Id',
    'Mcp-Name',
  ]) {
    const item = only({ type: 'http', url: remote.url, headers: { [name]: privateValue } })
    assert.equal(item.config, undefined, name)
    assert.ok(item.issues.some((i) => i.code === 'invalid'))
    assert.ok(!JSON.stringify(item).includes(privateValue))
  }
  const headers = {
    Cookie: privateValue,
    Authorization: 'Basic ' + privateValue,
    Origin: 'https://example.org',
    'X-Forwarded-For': privateValue,
    'Sec-WebSocket-Protocol': 'mcp',
    'Last-Event-ID': privateValue,
  }
  const item = only({ type: 'http', url: remote.url, headers })
  assert.ok(item.config)
  assert.deepEqual(structuredClone(item.config), {
    name: 'demo',
    transport: 'http',
    url: remote.url,
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, literal(v)])),
  })
  assert.deepEqual(item.issues, [])
})

test('输入内同名、规范等价和同键覆盖均不自动取最后一项', () => {
  const data = '{"command":"node"}'
  const { items } = parseMcpImport(
    `{"servers":{"Café":${data},"Cafe\u0301":${data},"CAFÉ":${data},"one":${data},"one":${data},"ok":${data}}}`,
  )
  assert.equal(items.length, 6)
  for (const item of items.slice(0, 5)) {
    assert.equal(item.config, undefined)
    assert.ok(item.issues.some((i) => i.code === 'duplicate'))
  }
  assert.equal(items[5].config?.name, 'ok')
  for (const text of [
    '{"servers":{"x":{"command":"node","command":"other"}}}',
    '{"servers":{},"mcpServers":{}}',
    '[mcp_servers.x]\ncommand="node"\ncommand="other"',
  ]) {
    assert.throws(() => parseMcpImport(text), invalid)
  }
  for (const body of [
    'env_vars=["TOKEN"]\nenv={TOKEN="x"}\ncommand="node"',
    'http_headers={X="a"}\nenv_http_headers={x="B"}\nurl="https://example.org"',
    'command="node"\nenv_vars=[{name="A",source="remote"}]',
  ]) {
    assert.equal(parseMcpImport('[mcp_servers.x]\n' + body).items[0].config, undefined)
  }
})

test('拒绝嵌套原型键、混淆键、深层输入和 TOML 重定义', () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    for (const text of [
      `{"servers":{"x":{"command":"node","env":{"${key}":"bad"}}}}`,
      `{"mcpServers":{"x":{"command":"node","extra":[{"${key}":{"polluted":true}}]}}}`,
      `[mcp_servers.x]\ncommand="node"\nenv={${key}="bad"}`,
      `[mcp_servers.x.${key}]\npolluted=true`,
    ])
      assert.throws(() => parseMcpImport(text), invalid)
  }
  for (const text of [
    '{"servers":{"x":{"command":"node","\\u005f_proto__":true}}}',
    '{"servers":{"x":' + '['.repeat(50) + '1' + ']'.repeat(50) + '}}',
    '[mcp_servers.x]\na=' + '['.repeat(33) + '1' + ']'.repeat(33),
  ])
    assert.throws(() => parseMcpImport(text), invalid)
  assert.equal(Reflect.get({}, 'polluted'), undefined)
})

test('两种 JSON 可还原 SSE 和环境别名，Codex 拒绝不支持的映射，秘密槽只按同名变量导出', () => {
  const legacy = { ...remote, legacySse: true as const }
  const alias = { ...local, args: [], env: { MCP_SOURCE: env('MCP_TARGET'), KEY: secret } }
  for (const format of ['claude', 'vscode'] as const) {
    const exported = exportMcpConfigs([legacy, alias], format)
    assert.deepEqual(structuredClone(parseMcpImport(exported).items.map((i) => i.config)), [
      legacy,
      alias,
    ])
  }
  for (const cfg of [legacy, alias])
    assert.throws(() => exportMcpConfigs([cfg], 'codex'), { code: 'mcp_unsupported_content' })
  const text = exportMcpConfigs([{ ...alias, env: { KEY: secret } }], 'codex')
  assert.match(text, /env_vars = \[ "KEY" \]/)
  const {
    items: [item],
  } = parseMcpImport(text)
  assert.deepEqual(structuredClone(item.config), { ...alias, env: { KEY: env('KEY') } })
  assert.deepEqual(item.issues, [{ code: 'variable', field: 'KEY' }])
})
