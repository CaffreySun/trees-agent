import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { promisify } from 'node:util'

async function workbench(
  bin: string,
  project: string,
  env: NodeJS.ProcessEnv,
  args: string[],
  check: (request: (path: string, data?: unknown) => Promise<Response>) => Promise<void>,
) {
  const service = spawn(bin, [...args, '--read-only', '--single-workspace', '--port', '0'], {
    cwd: project,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  })
  const exit = once(service, 'close')
  let diagnostic = ''
  service.stderr.on('data', (chunk) => {
    diagnostic += chunk
  })
  try {
    const output = createInterface({ input: service.stdout })
    let url: URL | undefined
    for await (const line of output) {
      if (line.startsWith('http://127.0.0.1:')) {
        url = new URL(line)
        break
      }
    }
    assert.ok(url, '没有收到配对链接。' + diagnostic)
    const { origin } = url
    for (const path of ['/', '/app.js', '/app.css', '/icon.svg']) {
      const response = await fetch(origin + path)
      assert.equal(response.status, 200, path)
      assert.ok((await response.text()).length > 0)
    }
    let token = '',
      target = '',
      grant = ''
    const request = (path: string, data?: unknown) =>
      fetch(origin + '/v1/' + path, {
        method: data ? 'POST' : 'GET',
        headers: {
          origin,
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          'x-trees-workspace': target,
          'x-trees-grant': grant,
        },
        body: JSON.stringify(data),
      })
    assert.equal((await request('workspaces')).status, 403)
    const pair = { ticket: new URLSearchParams(url.hash.slice(1)).get('pair') }
    token = (await (await request('pair', pair)).json()).token
    assert.equal((await request('pair', pair)).status, 403)
    const [ws] = await (await request('workspaces')).json()
    target = ws.id
    grant = ws.grant
    assert.equal(ws.root, realpathSync(project))
    assert.equal(ws.readOnly, true)
    assert.equal(ws.allowShell, false)
    assert.equal(ws.canOpen, false)
    await check(request)
  } finally {
    service.kill('SIGINT')
    await exit
  }
  assert.equal(service.exitCode, 0, diagnostic)
}

test('离线安装双命令共用后台，卸载保留原有 trees', { timeout: 90_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-package-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const prefix = join(home, 'npm prefix')
  const env = { HOME: home, PATH: process.env.PATH }
  const npm = (cwd: string, ...args: string[]) =>
    execFileSync(
      'npm',
      [...args, '--offline', '--cache', join(home, 'cache'), '--no-audit', '--no-fund'],
      {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 45_000,
      },
    )
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  const [packed] = JSON.parse(npm(resolve('.'), 'pack', '--json', '--pack-destination', home))
  const files = packed.files.map((f: { path: string }) => f.path).sort()
  assert.ok(files.includes('dist/bin/trees-agent.js'), 'npm 包缺少可执行入口')
  assert.deepEqual(files, [
    ...(existsSync('LICENSE') ? ['LICENSE'] : []),
    'README.md',
    'dist/THIRD-PARTY-NOTICES.txt',
    'dist/bin/trees-agent.js',
    'dist/public/app.css',
    'dist/public/app.js',
    'dist/public/icon.svg',
    'dist/public/index.html',
    'package.json',
  ])
  const bin = join(prefix, 'bin', 'treesa')
  const original = join(prefix, 'bin', 'trees-agent')
  const unrelated = join(prefix, 'bin', 'trees')
  mkdirSync(dirname(unrelated), { recursive: true })
  writeFileSync(unrelated, 'other cli', { mode: 0o755 })
  npm(home, 'install', '--global', '--prefix', prefix, join(home, packed.filename))
  assert.equal(readFileSync(unrelated, 'utf8'), 'other cli')
  assert.ok(existsSync(bin), '全局安装后应能直接运行 treesa')
  const run = (...args: string[]) => execFileSync(bin, args, { cwd: home, env, encoding: 'utf8' })
  const legacy = (...args: string[]) =>
    execFileSync(original, args, { cwd: home, env, encoding: 'utf8' })
  assert.equal(run('--version').trim(), manifest.version)
  assert.equal(legacy('--version').trim(), manifest.version)
  assert.match(run('--help'), /^treesa .*--read-only/)
  assert.match(run('--status'), /未运行/)
  for (const args of [[], ['.', '--workspace', 'other'], ['.', '--read-only', '--allow-shell']]) {
    const invalid = spawnSync(bin, args, { cwd: home, env, timeout: 3000 })
    assert.equal(invalid.status, 1)
  }
  const repeated = spawnSync(bin, ['--workspace', 'first', '--workspace', 'second'], {
    cwd: home,
    env,
    encoding: 'utf8',
    timeout: 3000,
  })
  assert.equal(repeated.status, 1)
  assert.match(repeated.stderr, /multiple_workspaces/)
  assert.ok(!existsSync(join(home, '.trees')))
  const notice = readFileSync(join(dirname(realpathSync(bin)), '..', 'THIRD-PARTY-NOTICES.txt'), 'utf8')
  assert.match(notice, /@earendil-works\/pi-agent-core@/)
  assert.match(notice, /lucide-react@/)
  const project = join(home, '试用 项目')
  mkdirSync(project)
  let id = ''
  await workbench(bin, project, env, ['.'], async (request) => {
    const created = await request('sessions', { name: '本机试用', operationId: 'new' })
    assert.equal(created.status, 200)
    id = (await created.json()).sessionId
    assert.ok(id)
  })
  await workbench(bin, project, env, ['--workspace', project], async (request) => {
    const listing = await (await request('sessions')).json()
    assert.equal(listing.items[0].id, id)
    assert.equal((await request('sessions/' + id + '/snapshot')).status, 200)
  })
  const second = join(home, '另一个项目')
  mkdirSync(second)
  const launch = async (cwd: string, ...args: string[]) => {
    const { stdout } = await promisify(execFile)(bin, args, { cwd, env, timeout: 20000 })
    const link = stdout.split('\n').find((line) => line.startsWith('http://127.0.0.1:'))
    assert.ok(link)
    return new URL(link)
  }
  try {
    const [a, b] = await Promise.all([launch(project, '--write'), launch(second, '--read-only')])
    assert.equal(a.origin, b.origin)
    assert.notEqual(a.searchParams.get('space'), b.searchParams.get('space'))
    const status = run('--status')
    assert.equal(legacy('--status'), status)
    const controlDir = join(home, '.trees', 'run')
    assert.equal(lstatSync(controlDir).mode & 0o077, 0)
    assert.equal(lstatSync(join(controlDir, 'control.sock')).mode & 0o077, 0)
    assert.match(status, /试用 项目.*可读写/)
    assert.match(status, /另一个项目.*锁定/)
    assert.doesNotMatch(status, /pair=|bearer|apiKey/i)
    const mismatch = spawnSync(bin, ['--calls', '999'], {
      cwd: second,
      env,
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(mismatch.status, 1)
    assert.match(mismatch.stderr, /service_options_changed/)
    const fakeKey = 'not-a-real-key-for-testing'
    const different = spawnSync(bin, [], {
      cwd: project,
      env: { ...env, TREES_KEY_NEW: fakeKey },
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(different.status, 1)
    assert.match(different.stderr, /service_options_changed/)
    assert.ok(!different.stderr.includes(fakeKey))
    assert.equal((await launch(project)).origin, a.origin)
    assert.equal((await launch(project, '--no-open')).origin, a.origin)
    assert.equal((await launch(second, '--new-window')).origin, a.origin)
    const privateData = join(home, 'another account')
    try {
      const isolated = await launch(project, '--data-dir', privateData, '--read-only')
      assert.notEqual(isolated.origin, a.origin)
      const separate = run('--data-dir', privateData, '--status')
      assert.match(separate, /试用 项目.*锁定/)
      assert.doesNotMatch(separate, /另一个项目/)
      assert.match(run('--status'), /试用 项目.*可读写/)
    } finally {
      run('--data-dir', privateData, '--stop')
    }
    assert.equal((await launch(project)).origin, a.origin)
    assert.equal((await launch(project, '--allow-shell')).origin, a.origin)
    assert.match(run('--status'), /试用 项目.*逐条确认/)
    assert.match(run('--status'), /另一个项目.*锁定/)
    assert.match(run('--stop'), /已停止/)
    assert.match(run('--status'), /未运行/)
    await launch(second)
    const restored = run('--status')
    assert.doesNotMatch(restored, /试用 项目|逐条确认|锁定/)
    assert.match(restored, /另一个项目.*只读/)
    assert.ok(!existsSync(join(second, '.trees')))
    const pid = Number(/PID (\d+)/.exec(restored)?.[1])
    assert.ok(Number.isInteger(pid) && pid > 1)
    // Only the daemon just created in this test's private, disposable HOME.
    process.kill(pid, 'SIGKILL')
    await new Promise((done) => setTimeout(done, 150))
    await launch(project)
    const recovered = run('--status')
    assert.ok(!recovered.includes('PID ' + pid + ' '))
    assert.match(recovered, /试用 项目.*只读/)
  } finally {
    run('--stop')
  }
  for (const kind of ['file', 'link']) {
    const data = join(home, 'unsafe-' + kind)
    const socket = join(data, 'run', 'control.sock')
    mkdirSync(dirname(socket), { recursive: true, mode: 0o700 })
    if (kind === 'link') symlinkSync(join(home, 'unsafe-file', 'run', 'control.sock'), socket)
    else writeFileSync(socket, 'keep')
    const result = spawnSync(bin, ['--data-dir', data], {
      cwd: project,
      env,
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /unsafe_control_socket/)
    assert.equal(readFileSync(socket, 'utf8'), 'keep')
  }
  npm(home, 'uninstall', '--global', '--prefix', prefix, manifest.name)
  for (const executable of [bin, original])
    assert.equal(lstatSync(executable, { throwIfNoEntry: false }), undefined)
  assert.equal(readFileSync(unrelated, 'utf8'), 'other cli')
  assert.ok(existsSync(join(home, '.trees')))
})
