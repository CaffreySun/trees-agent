import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { TreesError } from '../../src/core/ledger.ts'
import type { McpStdioOptions } from '../../src/sdk/mcp-runtime.ts'
import { StdioTransport } from '../../src/sdk/mcp-transport-stdio.ts'

const args = [
  '',
  '  原值  ',
  '& | ^ (X) %PATH% \\ "quoted"',
  '--registry=https://example.org',
  'one two',
]
const env = { SAMPLE_MODE: '  alpha  & %PATH%  ', DOC_TOKEN: 'synthetic-test-only' }
const failed = { code: 'mcp_connection_failed' }
const request = {
  jsonrpc: '2.0' as const,
  method: 'tools/call',
  id: 1,
  params: { name: 'sample', arguments: {} },
}

// A real process reports only synthetic inputs and records each received frame.
// The second case deliberately echoes a credential as a nested property name.
const service = `
import {createInterface} from 'node:readline'
import {appendFileSync} from 'node:fs'
const info={
  cwd: process.cwd(),
  argv: process.argv.slice(2),
  mode: process.env.SAMPLE_MODE,
  tokenPresent: !!process.env.DOC_TOKEN,
  inherited: process.env.TREES_STDIO_PARENT,
  ssh: process.env.SSH_AUTH_SOCK,
  home: process.env.HOME ?? process.env.USERPROFILE,
  nodeEnv: process.env.NODE_ENV,
}
createInterface({input:process.stdin}).on('line',line=>{
 const {id}=JSON.parse(line)
 appendFileSync('calls.log',id+'\\n')
 const result={resultType:'complete',content:[{type:'text',text:JSON.stringify(info)}]}
 if(id===2)result.structuredContent={[process.env.DOC_TOKEN]:true}
 console.log(JSON.stringify({id,jsonrpc:'2.0',result}))
})
`

function workspace(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trees-stdio test & ')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'info.mjs'), service)
  return dir
}

async function inspect(transport: StdioTransport) {
  const reply = Promise.withResolvers<unknown>()
  transport.onmessage = (m) => reply.resolve(m)
  transport.onclose = () => reply.reject(new Error('unexpected close'))
  await transport.start()
  await transport.send(request)
  const response = await reply.promise
  const {
    result: {
      content: [{ text }],
    },
  } = JSON.parse(JSON.stringify(response))
  return JSON.parse(text)
}

test('stdio 继承用户完整环境、默认项目根目录、保留参数和环境覆盖，撤权后不再发送', async (t) => {
  const root = workspace(t)
  const sub = join(root, 'sub')
  mkdirSync(sub)
  const parent = process.env.TREES_STDIO_PARENT
  const ssh = process.env.SSH_AUTH_SOCK
  const home = process.env.HOME ?? process.env.USERPROFILE
  process.env.TREES_STDIO_PARENT = 'parent-value'
  process.env.SSH_AUTH_SOCK = 'synthetic-agent-socket'
  t.after(() => {
    if (parent === undefined) delete process.env.TREES_STDIO_PARENT
    else process.env.TREES_STDIO_PARENT = parent
    if (ssh === undefined) delete process.env.SSH_AUTH_SOCK
    else process.env.SSH_AUTH_SOCK = ssh
  })
  let valid = true
  const verify = () => {
    if (!valid) throw new TreesError('stale_mcp')
  }
  const transport = new StdioTransport('node', ['info.mjs', ...args], {
    root,
    env: { ...env, NODE_ENV: 'test' },
    verify,
  })
  t.after(() => transport.close())
  const info = await inspect(transport)
  assert.equal(info.cwd, root)
  assert.deepEqual(info.argv, args)
  assert.equal(info.mode, env.SAMPLE_MODE)
  assert.equal(info.tokenPresent, true)
  assert.equal(info.inherited, 'parent-value')
  assert.equal(info.ssh, 'synthetic-agent-socket')
  assert.equal(info.home, home)
  assert.equal(info.nodeEnv, 'test')
  valid = false
  await assert.rejects(transport.send({ ...request, id: 3 }), { code: 'stale_mcp' })
  await transport.close()
  assert.equal(readFileSync(join(root, 'calls.log'), 'utf8'), '1\n')
  const stale = new StdioTransport('node', ['info.mjs'], { root, verify })
  await assert.rejects(stale.start(), { code: 'stale_mcp' })
  assert.equal(stale.pid, undefined)

  const explicit = new StdioTransport(process.execPath, [join(root, 'info.mjs')], {
    root,
    cwd: sub,
    env,
  })
  t.after(() => explicit.close())
  const inSub = await inspect(explicit)
  assert.equal(inSub.cwd, sub)
  await explicit.close()
})

test('stdio 返回值包含秘密时先断开，原始消息和错误均不带回显', async (t) => {
  const root = workspace(t)
  const transport = new StdioTransport(process.execPath, ['info.mjs'], {
    root,
    env,
    checkEcho(message) {
      if (JSON.stringify(message).includes(env.DOC_TOKEN)) throw new TreesError('mcp_invalid_response')
    },
  })
  t.after(() => transport.close())
  const received: unknown[] = []
  const closed = Promise.withResolvers<void>()
  transport.onmessage = (message) => received.push(message)
  transport.onclose = () => closed.resolve()
  await transport.start()
  await transport.send({ ...request, id: 2 })
  await closed.promise
  await transport.close()
  assert.deepEqual(received, [])
  assert.equal(transport.failure?.message, 'mcp_invalid_response')
  assert.ok(!JSON.stringify(transport.failure).includes(env.DOC_TOKEN))
  assert.equal(readFileSync(join(root, 'calls.log'), 'utf8'), '2\n')
})

test('运行时拒绝无效环境键、重复键和无效工作目录，命令缺失时给出原因', async (t) => {
  const root = workspace(t)
  const rejected: McpStdioOptions[] = [
    { env: { Path: root } },
    { env: { NODE_OPTIONS: '--eval' } },
    { env: { a: '1', A: '2' } },
    { cwd: './relative' },
    { cwd: join(root, 'missing') },
    { root: './relative' },
  ]
  for (const options of rejected) {
    await assert.rejects(new StdioTransport('node', [], options).start(), failed)
  }
  await assert.rejects(
    new StdioTransport('missing-trees-stdio-command', [], { root }).start(),
    (error) => {
      assert.ok(error instanceof TreesError)
      assert.equal(error.code, 'mcp_connection_failed')
      assert.match(error.message, /Command not found: missing-trees-stdio-command/)
      return true
    },
  )
})

test('启动失败和进程退出报错带标准错误摘要与退出原因', async (t) => {
  const root = workspace(t)
  writeFileSync(
    join(root, 'fail.mjs'),
    "process.stderr.write('synthetic startup failure\\nsecond line\\n'); process.exit(3)\n",
  )
  const transport = new StdioTransport(process.execPath, ['fail.mjs'], { root })
  const closed = Promise.withResolvers<void>()
  transport.onclose = () => closed.resolve()
  await transport.start()
  await closed.promise
  assert.equal(transport.failure?.code, 'mcp_disconnected')
  assert.match(transport.failure?.detail ?? '', /Process exited with code 3/)
  assert.match(
    transport.failure?.detail ?? '',
    /stderr:[\s\S]*synthetic startup failure[\s\S]*second line/,
  )
  await transport.close()
})

test('npx 直接运行用户的 npx 与参数，不在临时目录安装包', { skip: false }, async (t) => {
  const root = workspace(t)
  const bin = join(root, 'fake-bin')
  mkdirSync(bin)
  const oldPath = process.env.PATH
  const oldPathext = process.env.PATHEXT
  t.after(() => {
    if (oldPath === undefined) delete process.env.PATH
    else process.env.PATH = oldPath
    if (oldPathext === undefined) delete process.env.PATHEXT
    else process.env.PATHEXT = oldPathext
  })
  const npxArgs = ['--registry=https://my.mirror', '-y', '@acme/mcp-server', '--flag', 'one two']
  if (process.platform === 'win32') {
    writeFileSync(
      join(bin, 'npx.cmd'),
      `@echo off\r\n"${process.execPath}" "${join(root, 'info.mjs')}" %*\r\n`,
    )
    process.env.PATH = [bin, oldPath].filter(Boolean).join(delimiter)
    process.env.PATHEXT = '.COM;.EXE;.BAT;.CMD'
  } else {
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
    const fake = join(bin, 'npx')
    writeFileSync(
      fake,
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(root, 'info.mjs'))} "$@"\n`,
    )
    chmodSync(fake, 0o755)
    process.env.PATH = [bin, oldPath].filter(Boolean).join(delimiter)
  }
  const transport = new StdioTransport('npx', npxArgs, { root, env })
  t.after(() => transport.close())
  const info = await inspect(transport)
  assert.equal(info.cwd, root)
  assert.deepEqual(info.argv, npxArgs)
  await transport.close()
})

test('相对命令按工作目录解析', { skip: process.platform === 'win32' }, async (t) => {
  const root = workspace(t)
  const bin = join(root, 'bin')
  mkdirSync(bin)
  symlinkSync(process.execPath, join(bin, 'node'))
  const transport = new StdioTransport('bin/node', ['info.mjs'], { root })
  t.after(() => transport.close())
  const info = await inspect(transport)
  assert.equal(info.cwd, root)
  await transport.close()
})

test('Windows 显式配置的 .cmd 通过 cmd.exe 启动', { skip: process.platform !== 'win32' }, async (t) => {
  const root = workspace(t)
  writeFileSync(
    join(root, 'local.cmd'),
    `@echo off\r\n"${process.execPath}" "${join(root, 'info.mjs')}" %*\r\n`,
  )
  const transport = new StdioTransport('./local.cmd', ['alpha'], { root })
  t.after(() => transport.close())
  const info = await inspect(transport)
  assert.equal(info.cwd, root)
  assert.deepEqual(info.argv, ['alpha'])
  await transport.close()
})
