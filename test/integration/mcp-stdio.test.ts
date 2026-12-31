import assert from 'node:assert/strict'
import childProcess, { type SpawnOptions } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { TreesError } from '../../src/core/ledger.ts'
import type { McpStdioOptions } from '../../src/sdk/mcp-runtime.ts'
import { isMcpNpx, prepareMcpStdio, StdioTransport } from '../../src/sdk/mcp-transport-stdio.ts'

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
const {SAMPLE_MODE,DOC_TOKEN,TEMP}=process.env
const info={cwd:process.cwd(),temp:TEMP,argv:process.argv.slice(2),mode:SAMPLE_MODE,tokenPresent:!!DOC_TOKEN}
createInterface({input:process.stdin}).on('line',line=>{
 const {id}=JSON.parse(line)
 appendFileSync('calls.log',id+'\\n')
 const result={resultType:'complete',content:[{type:'text',text:JSON.stringify(info)}]}
 if(id===2)result.structuredContent={[DOC_TOKEN]:true}
 console.log(JSON.stringify({id,jsonrpc:'2.0',result}))
})
`

function workspace(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trees-stdio test & ')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'info.mjs'), service)
  return dir
}

async function inspect(transport: StdioTransport, cwd: string) {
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
  const info = JSON.parse(text)
  assert.notEqual(info.temp, cwd)
  assert.ok(existsSync(info.temp))
  assert.deepEqual(info, { cwd, temp: info.temp, argv: args, mode: env.SAMPLE_MODE, tokenPresent: true })
  return info.temp as string
}

test('stdio 只清理临时目录，保留指定 cwd、原始参数和环境，撤权后不再发送', async (t) => {
  const cwd = workspace(t)
  let valid = true
  const verify = () => {
    if (!valid) throw new TreesError('stale_mcp')
  }
  const transport = new StdioTransport('node', ['info.mjs', ...args], { cwd, env, verify })
  t.after(() => transport.close())
  const temp = await inspect(transport, cwd)
  valid = false
  await assert.rejects(transport.send({ ...request, id: 3 }), { code: 'stale_mcp' })
  await transport.close()
  assert.equal(existsSync(temp), false)
  assert.equal(readFileSync(join(cwd, 'calls.log'), 'utf8'), '1\n')
  const stale = new StdioTransport('node', ['info.mjs'], { cwd, verify })
  await assert.rejects(stale.start(), { code: 'stale_mcp' })
  assert.equal(stale.pid, undefined)
})

test('stdio 照常交付包含凭据的回执，不再因回显断开', async (t) => {
  const cwd = workspace(t)
  const transport = new StdioTransport(process.execPath, ['info.mjs'], { cwd, env })
  t.after(() => transport.close())
  const received: unknown[] = []
  transport.onmessage = (message) => received.push(message)
  await transport.start()
  await transport.send({ ...request, id: 2 })
  await t.waitFor(() => assert.equal(received.length, 1))
  assert.ok(JSON.stringify(received).includes(env.DOC_TOKEN))
  assert.equal(transport.failure, undefined)
  await transport.close()
  assert.equal(readFileSync(join(cwd, 'calls.log'), 'utf8'), '2\n')
})

test('运行时接受 PATH 与加载钩子环境变量，仍拒绝重复环境键、无效工作目录和工作目录中的同名程序', async (t) => {
  const cwd = workspace(t)
  const path = process.env.PATH
  const bin = join(cwd, 'node_modules', '.bin')
  mkdirSync(bin, { recursive: true })
  for (const dir of [bin, cwd])
    writeFileSync(
      join(dir, process.platform === 'win32' ? 'trees-shadow.exe' : 'trees-shadow'),
      'fake',
      { mode: 0o755 },
    )
  process.env.PATH = [cwd, bin, path].join(delimiter)
  const spawn = t.mock.method(childProcess, 'spawn', () => assert.fail('unsafe launch'))
  syncBuiltinESMExports()
  try {
    const rejected: McpStdioOptions[] = [
      { env: { a: '1', A: '2' } },
      { env: { 'A=B': '1' } },
      { cwd: './relative' },
      { cwd: join(cwd, 'missing') },
    ]
    for (const options of rejected) {
      await assert.rejects(new StdioTransport('node', [], options).start(), failed)
    }
    await assert.rejects(new StdioTransport('trees-shadow', [], { cwd }).start(), failed)
    await assert.rejects(new StdioTransport('npx.cmd', ['fixture'], { cwd }).start(), failed)
    assert.equal(spawn.mock.callCount(), 0)
  } finally {
    if (path === undefined) delete process.env.PATH
    else process.env.PATH = path
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('运行时接受 PATH、NODE_OPTIONS、LD_PRELOAD 等自定义环境变量', async (t) => {
  const cwd = workspace(t)
  const transport = new StdioTransport(process.execPath, ['info.mjs'], {
    cwd,
    env: {
      PATH: cwd,
      NODE_OPTIONS: '--max-old-space-size=128',
      LD_PRELOAD: '',
      TEMP: cwd,
      DOC_TOKEN: 'plain-token',
    },
  })
  t.after(() => transport.close())
  await transport.start()
  assert.ok(transport.pid)
  await transport.close()
})

// Simulate only the registry installation. All permission checks, temporary
// directories, manifest selection, service processes and pipes remain real.
function installer(t: TestContext, mode: 'normal' | 'pause' | 'escape' = 'normal') {
  const original = childProcess.spawn
  const started = Promise.withResolvers<void>()
  const installs: { file: string; args: string[]; options: SpawnOptions; dir: string }[] = []
  t.mock.method(childProcess, 'spawn', (file: string, args: string[], options: SpawnOptions) => {
    if (args[0] === '--') return original(file, args, options)
    const dir = String(options.cwd)
    installs.push({ file, args, options, dir })
    const root = join(dir, 'node_modules', '@playwright', 'mcp')
    mkdirSync(root, { recursive: true })
    const bin = mode === 'escape' ? '../../../outside.mjs' : 'server.mjs'
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: '@playwright/mcp', bin: { 'playwright-mcp': bin } }),
    )
    writeFileSync(join(root, bin), service)
    const child = original(
      process.execPath,
      ['-e', mode === 'pause' ? 'setInterval(()=>{},1000)' : 'process.exit(0)'],
      options,
    )
    child.once('spawn', () => started.resolve())
    return child
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  return { installs, started: started.promise }
}

test('npx 和 npx.cmd 隔离安装，服务参数和秘密仅交给已核对的 Node 入口', async (t) => {
  const cwd = workspace(t)
  const { installs } = installer(t)
  writeFileSync(join(cwd, 'npx.cmd'), 'not executable')
  writeFileSync(join(cwd, '.npmrc'), 'registry=http://127.0.0.1:1/')
  for (const command of ['npx', 'npx.cmd']) {
    assert.ok(isMcpNpx(command))
    const spec = '@playwright/mcp@latest'
    const target = await prepareMcpStdio(
      command,
      [...(command === 'npx' ? [] : ['-y']), spec, ...args],
      { cwd, env },
      AbortSignal.timeout(5000),
    )
    t.after(() => target.close())
    assert.equal(target.pid, undefined)
    const install = installs.at(-1)
    assert.ok(install)
    assert.notEqual(install.dir, cwd)
    assert.equal(install.file, process.execPath)
    assert.match(install.args[0], /[\\/]npm[\\/]bin[\\/]npm-cli\.js$/)
    assert.equal(install.args[1], 'install')
    assert.ok(
      install.args.includes('--ignore-scripts') &&
        install.args.includes('--registry=https://registry.npmjs.org/'),
    )
    assert.deepEqual(install.args.slice(-2), ['--', spec])
    assert.equal(install.options.shell, false)
    assert.equal(install.options.env?.DOC_TOKEN, undefined)
    assert.equal(install.options.env?.SAMPLE_MODE, undefined)
    assert.equal(install.options.env?.HOME, install.dir)
    assert.ok(!install.args.includes(args[3]))
    const temp = await inspect(target, cwd)
    assert.equal(temp, install.dir)
    await target.close()
    assert.equal(existsSync(temp), false)
  }
  assert.equal(installs.length, 2)
  assert.equal(readFileSync(join(cwd, 'calls.log'), 'utf8'), '1\n1\n')
})

test('npx 取消准备、准备后撤权及尚未启动时关闭均回收目录', async (t) => {
  for (const mode of ['pause', 'closed', 'revoked', 'escape']) {
    await t.test(mode, async (t) => {
      const cwd = workspace(t)
      const { installs, started } = installer(t, mode === 'pause' || mode === 'escape' ? mode : 'normal')
      const controller = new AbortController()
      let valid = true
      const verify = () => {
        if (!valid) throw new TreesError('stale_mcp')
      }
      const preparing = prepareMcpStdio(
        'npx.cmd',
        ['@playwright/mcp@latest'],
        { cwd, env, verify },
        controller.signal,
      )
      if (mode === 'pause') {
        await started
        controller.abort('private reason')
        await assert.rejects(preparing, { code: 'mcp_cancelled', message: 'mcp_cancelled' })
      } else if (mode === 'escape') await assert.rejects(preparing, failed)
      else {
        const transport = await preparing
        valid = false
        if (mode === 'revoked') await assert.rejects(transport.start(), { code: 'stale_mcp' })
        await transport.close()
        assert.equal(transport.pid, undefined)
      }
      assert.equal(installs.length, 1)
      assert.ok(!existsSync(installs[0].dir))
      assert.deepEqual(readdirSync(cwd), ['info.mjs'])
    })
  }
})

test('准备前已过期或参数试图注入 npm 选项时零启动', async (t) => {
  const { installs } = installer(t)
  const args = ['@playwright/mcp@latest']
  await assert.rejects(prepareMcpStdio('npx', args, {}, AbortSignal.abort()), { code: 'mcp_cancelled' })
  await assert.rejects(
    prepareMcpStdio(
      'npx',
      args,
      {
        verify: () => {
          throw new TreesError('shell_disabled')
        },
      },
      new AbortController().signal,
    ),
    { code: 'shell_disabled' },
  )
  for (const spec of [
    '--script-shell=cmd.exe',
    './package',
    'file:workspace',
    '@playwright/mcp@latest & x',
  ])
    await assert.rejects(prepareMcpStdio('npx', [spec], {}, AbortSignal.timeout(2000)), failed)
  assert.deepEqual(installs, [])
})

test('下载缓存由宿主指定，固定版本可复用，安装区和运行目录彼此独立', async (t) => {
  const cwd = workspace(t)
  const npmCache = join(workspace(t), 'mcp-npm-cache')
  const { installs } = installer(t)
  for (const spec of ['@playwright/mcp@0.0.88', '@playwright/mcp@0.0.88', '@playwright/mcp@latest']) {
    const transport = await prepareMcpStdio('npx', [spec], { cwd, npmCache }, AbortSignal.timeout(5000))
    const install = installs.at(-1)
    assert.ok(install)
    assert.equal(install.args[install.args.indexOf('--cache') + 1], npmCache)
    assert.equal(install.args.includes('--prefer-offline'), !spec.endsWith('@latest'))
    assert.notEqual(install.dir, npmCache)
    assert.notEqual(install.dir, cwd)
    assert.equal(install.args[install.args.indexOf('--prefix') + 1], install.dir)
    await transport.close()
    assert.ok(!existsSync(install.dir))
    assert.ok(existsSync(npmCache))
  }
  assert.equal(new Set(installs.map((x) => x.dir)).size, 3)
})

test('下载缓存可位于项目内或为符号链接，拒绝非目录、相对路径与运行时改向', async (t) => {
  const cwd = workspace(t)
  const data = workspace(t)
  const root = join(data, 'mcp-npm-cache')
  const link = join(data, 'redirected')
  const type = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(cwd, link, type)
  mkdirSync(root, { mode: 0o700 })
  symlinkSync(cwd, join(root, '_cacache'), type)
  const { installs } = installer(t)
  for (const npmCache of [link, root, join(cwd, 'cache')]) {
    const before = installs.length
    const transport = await prepareMcpStdio(
      'npx',
      ['@playwright/mcp@latest'],
      { cwd, npmCache },
      AbortSignal.timeout(5000),
    )
    await transport.close()
    assert.equal(installs.length, before + 1)
  }
  const first = join(data, 'cache-a')
  const second = join(data, 'cache-b')
  const changing = join(data, 'changing-cache')
  mkdirSync(first)
  mkdirSync(second)
  symlinkSync(first, changing, type)
  const initial = await prepareMcpStdio(
    'npx',
    ['@playwright/mcp@latest'],
    { cwd, npmCache: changing },
    AbortSignal.timeout(5000),
  )
  await initial.close()
  unlinkSync(changing)
  symlinkSync(second, changing, type)
  for (const npmCache of [join(data, 'info.mjs'), './relative', changing]) {
    await assert.rejects(
      prepareMcpStdio('npx', ['@playwright/mcp@latest'], { cwd, npmCache }, AbortSignal.timeout(5000)),
      failed,
    )
  }
})
