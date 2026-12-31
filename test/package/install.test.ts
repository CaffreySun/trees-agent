import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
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

test('模型接入保留 pi-ai，直接和间接依赖均不再引入旧 Agent 运行时和工具包', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  const ai = '@earendil-works/pi-ai'
  assert.ok(manifest.devDependencies[ai])
  assert.equal(packages['node_modules/' + ai].version, manifest.devDependencies[ai])
  for (const name of ['@earendil-works/pi-agent-core', '@earendil-works/pi-coding-agent']) {
    assert.ok(!JSON.stringify(manifest).includes(name), name)
    assert.deepEqual(
      Object.keys(packages).filter((path) => path.endsWith('node_modules/' + name)),
      [],
    )
  }
})

test('离线安装 trees 和 trees-agent 共用后台，卸载保留用户数据', { timeout: 90_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-package-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const prefix = join(home, 'npm prefix')
  // The CLI follows the terminal language; pin it so these assertions don’t
  // depend on the machine running the tests.
  const env = { HOME: home, PATH: process.env.PATH, LANG: 'zh_CN.UTF-8' }
  const npm = (cwd: string, ...args: string[]) =>
    execFileSync(
      'npm',
      [...args, '--offline', '--cache', join(home, 'cache'), '--no-audit', '--no-fund'],
      {
        cwd,
        env,
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 45_000,
      },
    )
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(manifest.license, 'Apache-2.0')
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  assert.equal(lock.name, manifest.name)
  assert.equal(lock.version, manifest.version)
  assert.equal(lock.packages[''].version, manifest.version)
  assert.match(manifest.version, /^\d+\.\d+\.\d+(?:-(?:preview|rc)\.\d+)?$/)
  assert.notEqual(manifest.private, true)
  assert.deepEqual(manifest.publishConfig, {
    registry: 'https://registry.npmjs.org/',
    access: 'public',
    tag: manifest.version.split('-')[1]?.split('.')[0] ?? 'latest',
  })
  assert.equal(lock.packages[''].license, manifest.license)
  assert.deepEqual(Object.keys(manifest.bin).sort(), ['trees', 'trees-agent'])
  assert.deepEqual(lock.packages[''].bin, manifest.bin)
  const [packed] = JSON.parse(npm(resolve('.'), 'pack', '--json', '--pack-destination', home))
  // Release CI keeps the exact tarball used below. No second build before publishing.
  if (process.env.TREES_TESTED_PACKAGE)
    copyFileSync(join(home, packed.filename), process.env.TREES_TESTED_PACKAGE)
  const files = packed.files.map((f: { path: string }) => f.path).sort()
  assert.ok(files.includes('dist/bin/trees-agent.js'), 'npm 包缺少可执行入口')
  assert.deepEqual(files, [
    'LICENSE',
    'README.md',
    'dist/THIRD-PARTY-NOTICES.txt',
    'dist/bin/trees-agent.js',
    'dist/public/app.css',
    'dist/public/app.js',
    'dist/public/icon.svg',
    'dist/public/index.html',
    'package.json',
    'scripts/postinstall.mjs',
  ])
  const bin = join(prefix, 'bin', 'trees')
  const fullBin = join(prefix, 'bin', 'trees-agent')
  await t.test('全局安装遇到已有的其他 trees 命令时保留原文件', () => {
    const otherPrefix = join(home, 'other cli')
    const other = join(otherPrefix, 'bin', 'trees')
    mkdirSync(dirname(other), { recursive: true })
    writeFileSync(other, 'other cli', { mode: 0o755 })
    assert.throws(
      () => npm(home, 'install', '--global', '--prefix', otherPrefix, join(home, packed.filename)),
      /EEXIST/,
    )
    assert.equal(readFileSync(other, 'utf8'), 'other cli')
  })
  npm(home, 'install', '--global', '--prefix', prefix, join(home, packed.filename))
  assert.ok(existsSync(bin), '全局安装后应能直接运行 trees')
  assert.equal(lstatSync(join(prefix, 'bin', 'treesa'), { throwIfNoEntry: false }), undefined)
  const installed = join(dirname(realpathSync(bin)), '../..')
  assert.equal(readFileSync(join(installed, 'LICENSE'), 'utf8'), readFileSync('LICENSE', 'utf8'))
  assert.equal(
    JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).license,
    manifest.license,
  )
  const run = (...args: string[]) => execFileSync(bin, args, { cwd: home, env, encoding: 'utf8' })
  const fullCommand = (...args: string[]) =>
    execFileSync(fullBin, args, { cwd: home, env, encoding: 'utf8' })
  assert.equal(run('--version').trim(), manifest.version)
  assert.equal(fullCommand('--version').trim(), manifest.version)
  assert.match(run('--help'), /^trees .*--read-only/)
  await t.test('项目权限和独立前台模式必须指定目录，空路径也不能打开当前目录', () => {
    for (const args of [
      ['--read-only'],
      ['--write'],
      ['--allow-shell'],
      ['--single-workspace'],
      ['--workspace=', '--write'],
      ['', '--read-only'],
    ]) {
      const result = spawnSync(bin, args, { cwd: home, env, encoding: 'utf8', timeout: 3000 })
      assert.equal(result.status, 1, args.join(' '))
      assert.match(result.stderr, /缺少项目目录/)
      assert.equal(result.stdout, '')
    }
  })
  assert.match(run('--status'), /未运行/)
  for (const args of [
    ['.', '--workspace', 'other'],
    ['.', '--read-only', '--allow-shell'],
  ]) {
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
  // Use an actual controlling terminal. npm's default install scripts have piped stdio.
  const interactive = async (reply?: () => string, destination = prefix) => {
    // macOS script cannot use the socket pair Node supplies as stdin. cat gives it a pipe.
    const install = 'npm install -g --prefix "$PREFIX" --offline "$TARBALL"'
    const command = [
      'before=$(stty -g) || exit 100',
      reply ? install : install + ' </dev/null',
      'result=$?',
      'echo npm-finished',
      // macOS marks pending input when leaving raw mode until the next read.
      'IFS= read -r check || check=EOF',
      'echo input-read',
      'test "$check" = restored || exit 102',
      'test "$before" = "$(stty -g)" || exit 101',
      'exit "$result"',
    ].join('\n')
    const args =
      process.platform === 'darwin'
        ? ['-c', 'cat | /usr/bin/script -q /dev/null /bin/sh -c "$1"', 'terminal', command]
        : ['-qefc', command, '/dev/null']
    const terminal = spawn(process.platform === 'darwin' ? '/bin/sh' : 'script', args, {
      cwd: home,
      env: {
        ...env,
        PREFIX: destination,
        TARBALL: join(home, packed.filename),
        TREES_API_KEY: 'special-secret',
        npm_config_color: 'false',
        npm_config_progress: 'true',
        TERM: 'xterm-256color',
      },
      timeout: 15_000,
    })
    let output = '',
      asked = false,
      checked = false,
      stuck = false
    let rescue: NodeJS.Timeout | undefined
    const done = once(terminal, 'close')
    terminal.stdout.setEncoding('utf8')
    for await (const text of terminal.stdout) {
      output += text
      if (!asked && output.includes('[y/N]')) {
        asked = true
        // A line ending or EOF here masks the bug in which npm erases the
        // echoed key while the installer is still waiting for Enter.
        terminal.stdin.write(reply?.() ?? 'n')
        rescue = setTimeout(() => {
          stuck = true
          terminal.stdin.write('\n')
        }, 5000)
      }
      if (/已确认|已取消|Confirmed|Cancelled|npm-finished/.test(output)) clearTimeout(rescue)
      if (output.includes('npm-finished') && !checked) {
        checked = true
        // macOS script can inject Ctrl+D ahead of a final write sent with EOF.
        terminal.stdin.write('restored\n')
      }
      if (output.includes('input-read') && !terminal.stdin.writableEnded) terminal.stdin.end()
    }
    const [code] = await done
    clearTimeout(rescue)
    assert.equal(stuck, false, '按键后安装仍在等待回车或 EOF')
    assert.notEqual(code, 101, '安装改变了终端模式')
    assert.notEqual(code, 102, '安装后的下一行输入受到影响\n' + output)
    assert.equal(asked, !!reply, output)
    assert.doesNotMatch(output, /#pair=|试用 项目|special-secret/)
    return { code, output }
  }
  await t.test('没有交互终端时不能代替用户批准重启', () => {
    run('--no-open')
    try {
      const before = run('--status')
      const result = spawnSync(
        'npm',
        [
          'install',
          '--location=global',
          '--prefix',
          prefix,
          '--offline',
          '--yes',
          join(home, packed.filename),
        ],
        {
          cwd: home,
          env: { ...env, CI: '1' },
          encoding: 'utf8',
          timeout: 15_000,
        },
      )
      assert.equal(result.status, 1)
      assert.match(result.stderr, /trees-agent --stop/)
      assert.equal(run('--status'), before)
    } finally {
      run('--stop')
    }
  })
  await t.test('从终端重定向 npm 的输入时不能另行索取确认', async () => {
    run('--no-open')
    try {
      const before = run('--status')
      const result = await interactive()
      assert.equal(result.code, 1, result.output)
      assert.match(result.output, /--foreground-scripts/)
      assert.equal(run('--status'), before)
    } finally {
      run('--stop')
    }
  })
  await t.test('单按 N、回车或 Ctrl+C 取消，原后台及命令仍可用', async () => {
    run('--no-open')
    try {
      const before = run('--status')
      for (const key of ['n', '\r', '\x03', '\x1b']) {
        const result = await interactive(() => key)
        assert.equal(result.code, 1, result.output)
        assert.match(result.output, /已取消/)
        assert.equal(run('--status'), before)
      }
    } finally {
      run('--stop')
    }
  })
  await t.test('等待确认期间换了后台，不能停止新实例', async () => {
    run('--no-open')
    try {
      let replacement = ''
      const result = await interactive(() => {
        run('--stop')
        run('--no-open')
        replacement = run('--status')
        return 'y'
      })
      assert.equal(result.code, 1, result.output)
      assert.match(result.output, /后台已更换/)
      assert.equal(run('--status'), replacement)
    } finally {
      run('--stop')
    }
  })
  await t.test('保存英文偏好时，安装确认和重启提示也使用英文', async () => {
    // The background service and this install process share the saved
    // preference, even though the terminal here stays Chinese.
    const setLanguage = (value: string) => {
      const db = new DatabaseSync(join(home, '.trees', 'catalog.db'))
      try {
        db.prepare(
          "INSERT INTO settings VALUES('language',?,0) ON CONFLICT(key) DO UPDATE SET value=excluded.value, revision=excluded.revision",
        ).run(JSON.stringify(value))
      } finally {
        db.close()
      }
    }
    run('--no-open')
    try {
      setLanguage('en')
      const result = await interactive(() => 'y')
      assert.equal(result.code, 0, result.output)
      assert.match(
        result.output,
        /Trees \d+\.\d+\.\d+(?:-preview\.\d+)? is running \(PID \d+, 0 projects\)/,
      )
      assert.match(result.output, /Stop the background service, install /)
      assert.match(result.output, /Press Y to confirm now, no Enter needed\./)
      assert.match(result.output, /\[y\/N\]/)
      assert.match(result.output, /Confirmed\. Checking and stopping the running background service/)
      assert.match(result.output, /The old background service stopped\. Starting Trees /)
      assert.match(
        result.output,
        /Trees \d+\.\d+\.\d+(?:-preview\.\d+)? restarted automatically\. Open workbenches reconnect on their own\./,
      )
      assert.match(run('--status'), /0 projects/)
    } finally {
      const db = new DatabaseSync(join(home, '.trees', 'catalog.db'))
      try {
        db.prepare("UPDATE settings SET value='\"auto\"' WHERE key='language'").run()
      } finally {
        db.close()
      }
      run('--stop')
    }
  })
  await t.test('项目依赖安装不干预后台，其他全局前缀无法停止原实例', async () => {
    run('--no-open')
    try {
      const before = run('--status')
      const local = join(home, 'local')
      mkdirSync(local)
      npm(local, 'install', '--prefix', local, join(home, packed.filename))
      assert.equal(run('--status'), before)
      const result = await interactive(() => 'yes', join(home, 'other prefix'))
      assert.equal(result.code, 1, result.output)
      assert.match(result.output, /其他安装目录/)
      assert.equal(run('--status'), before)
    } finally {
      run('--stop')
    }
  })
  const notice = readFileSync(join(dirname(realpathSync(bin)), '..', 'THIRD-PARTY-NOTICES.txt'), 'utf8')
  assert.match(notice, /^@earendil-works\/pi-ai@/m)
  assert.doesNotMatch(notice, /^@earendil-works\/pi-(?:agent-core|coding-agent)@/m)
  assert.match(notice, /lucide-react@/)
  const project = join(home, '试用 项目')
  mkdirSync(project)
  // Running `trees` at HOME without a path must not opt home into project access.
  // Explicit `trees .` at HOME opens it, with data inside the project allowed.
  try {
    const output = run()
    assert.match(output, /^http:\/\/127\.0\.0\.1:\d+\/#pair=/m)
    assert.match(run('--status'), /0 个项目/)
    assert.ok(!existsSync(join(home, '.trees', 'recent.json')))
    assert.ok(!existsSync(join(home, '.trees', 'sessions')))
    const again = execFileSync(fullBin, ['--no-open'], { cwd: project, env, encoding: 'utf8' })
    assert.match(again, /^http:\/\/127\.0\.0\.1:\d+\/#pair=/m)
    assert.equal(fullCommand('--status'), run('--status'))
    assert.match(fullCommand('--status'), /0 个项目/)
    const homeData = join(home, 'home-data')
    try {
      const openedHome = run('.', '--data-dir', homeData, '--no-open')
      assert.match(openedHome, /^http:\/\/127\.0\.0\.1:\d+\/\?space=[0-9a-f]{32}#pair=/m)
      assert.match(run('--status', '--data-dir', homeData), /1 个项目/)
    } finally {
      run('--stop', '--data-dir', homeData)
    }
  } finally {
    run('--stop')
  }
  await t.test('覆盖安装自动按原顺序恢复项目和信任，旧授权、临时写权限与旧链接失效', async () => {
    const options = ['--parallelism', '2', '--calls', '9', '--no-open']
    const url = new URL(run(project, '--write', ...options).match(/^http:.*$/m)?.[0] ?? '')
    try {
      const before = run('--status')
      assert.match(before, /可读写/)
      const headers = {
        origin: url.origin,
        'x-trees-browser': randomUUID(),
        'content-type': 'application/json',
        connection: 'close',
      }
      const login = await fetch(url.origin + '/v1/pair', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ticket: url.hash.slice(6) }),
      })
      assert.equal(login.status, 200)
      const cookie = login.headers.get('set-cookie')?.split(';')[0]
      assert.ok(cookie)
      const desktop = async () => {
        const response = await fetch(url.origin + '/v1/desktop', { headers: { ...headers, cookie } })
        assert.equal(response.status, 200)
        return response.json()
      }
      assert.equal((await desktop()).spaces[0].access, 'write')
      const post = async (route: string, body: unknown) => {
        const response = await fetch(url.origin + '/v1/workspaces' + route, {
          method: 'POST',
          headers: { ...headers, cookie },
          body: JSON.stringify(body),
        })
        assert.equal(response.status, 200)
        return response.json()
      }
      const directory = join(home, '网页已信任的项目')
      mkdirSync(directory)
      const web = await post('', {
        ...(await post('/inspect', { directory })),
        trust: 'remember',
        confirmed: true,
      })
      assert.equal(web.access, 'trusted')
      const unused = new URL(run('--no-open').match(/^http:.*$/m)?.[0] ?? '')
      const result = await interactive(() => 'y')
      assert.equal(result.code, 0, result.output)
      assert.match(result.output, /无需回车[\s\S]*已确认[\s\S]*原后台已停止[\s\S]*已自动重启/)
      assert.match(result.output, /自动重连/)
      assert.doesNotMatch(result.output, /重新打开工作台|打开新版工作台/)
      const after = run('--status')
      assert.ok(after.includes(url.host))
      assert.match(after, /2 个项目/)
      const [terminal, opened] = (await desktop()).spaces
      assert.equal(terminal.root, realpathSync(project))
      assert.equal(terminal.access, 'read')
      assert.equal(opened.root, realpathSync(directory))
      assert.notEqual(after.match(/PID \d+/)?.[0], before.match(/PID \d+/)?.[0])
      const pair = await fetch(url.origin + '/v1/pair', {
        method: 'POST',
        headers: { origin: url.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ ticket: unused.hash.slice(6) }),
      })
      assert.equal(pair.status, 403)
      assert.equal((await post('/inspect', { directory: project })).reuse, undefined)
      assert.equal(opened.id, web.id)
      assert.equal(opened.access, 'trusted')
      assert.notEqual(opened.grant, web.grant)
      assert.match(run(...options), /已就绪/)
      const active = { ...headers, cookie, 'x-trees-workspace': web.id, 'x-trees-grant': opened.grant }
      const created = await fetch(url.origin + '/v1/sessions', {
        method: 'POST',
        headers: active,
        body: JSON.stringify({ name: '安装前正在看的会话', operationId: 'upgrade-location' }),
      })
      assert.equal(created.status, 200)
      const snapshot = await created.json()
      const position = { session: snapshot.sessionId, branch: snapshot.branches[0].id }
      const locate = (grant: string) =>
        fetch(url.origin + '/v1/workspaces/location', {
          method: 'POST',
          headers: { ...active, 'x-trees-grant': grant },
          body: JSON.stringify(position),
        })
      assert.equal((await locate(web.grant)).status, 409)
      assert.equal((await locate(opened.grant)).status, 200)
      const state = join(home, '.trees', 'workbench.json')
      renameSync(state, state + '.backup')
      mkdirSync(state)
      try {
        const refused = await interactive(() => 'y')
        assert.equal(refused.code, 1, refused.output)
        assert.match(refused.output, /后台未停止/)
        assert.equal(run('--status'), after)
        assert.equal((await desktop()).spaces[1].grant, opened.grant)
      } finally {
        rmSync(state, { recursive: true, force: true })
      }
      // A restart must preserve the selected location even if the last
      // on-disk snapshot disappears while the service is still running.
      const installedAgain = await interactive(() => 'y')
      assert.equal(installedAgain.code, 0, installedAgain.output)
      assert.deepEqual((await desktop()).workbench.location, { workspace: web.id, ...position })
      run('--stop')
      assert.ok(run('--no-open').includes(url.origin + '/#pair='))
      const again = (await desktop()).spaces
      assert.deepEqual(
        again.map((s: { id: string }) => s.id),
        [terminal.id, opened.id],
      )
      assert.notEqual(again[1].grant, opened.grant)
    } finally {
      run('--stop')
    }
  })
  await t.test('上次端口被占用时自动换端口，明确指定被占端口时不改用其他地址', async () => {
    const address = new URL(run('--no-open').match(/^http:.*$/m)?.[0] ?? '')
    run('--stop')
    const busy = createServer()
    busy.listen(Number(address.port), '127.0.0.1')
    await once(busy, 'listening')
    try {
      const failed = spawnSync(bin, ['--no-open', '--port', address.port], {
        cwd: home,
        env,
        encoding: 'utf8',
        timeout: 5000,
      })
      assert.equal(failed.status, 1)
      assert.match(failed.stderr, /EADDRINUSE/)
      const next = new URL(run('--no-open').match(/^http:.*$/m)?.[0] ?? '')
      assert.notEqual(next.port, address.port)
      assert.equal((await fetch(next.origin)).status, 200)
      run('--stop')
      assert.ok(run('--no-open').includes(next.origin + '/#pair='))
    } finally {
      busy.close()
      run('--stop')
    }
  })
  await t.test('登录记录拒绝符号链接和损坏内容，硬链接与放宽权限仍读取，保留原文件', () => {
    for (const kind of ['symlink', 'hardlink', 'shared', 'broken']) {
      const data = join(home, 'login-' + kind)
      const file = join(data, 'run', 'browser.json')
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const source = join(data, 'sample')
      writeFileSync(source, 'private-test-data', { mode: 0o600 })
      if (kind === 'symlink') symlinkSync(source, file)
      else if (kind === 'hardlink') linkSync(source, file)
      else writeFileSync(file, 'private-test-data', { mode: 0o600 })
      if (kind === 'shared') chmodSync(file, 0o644)
      const result = spawnSync(bin, ['--data-dir', data, '--no-open'], {
        cwd: home,
        env,
        encoding: 'utf8',
        timeout: 5000,
      })
      assert.equal(result.status, 1)
      assert.match(
        result.stderr,
        kind === 'symlink' ? /unsafe_browser_logins/ : /invalid_browser_logins/,
      )
      assert.doesNotMatch(result.stderr, /private-test-data/)
      assert.equal(readFileSync(file, 'utf8'), 'private-test-data')
      if (kind === 'hardlink') assert.equal(readFileSync(source, 'utf8'), 'private-test-data')
    }
  })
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
    const [a, b] = await Promise.all([
      launch(project, '.', '--write'),
      launch(second, '.', '--read-only'),
    ])
    assert.equal(a.origin, b.origin)
    assert.notEqual(a.searchParams.get('space'), b.searchParams.get('space'))
    const status = run('--status')
    assert.equal(fullCommand('--status'), status)
    const controlDir = join(home, '.trees', 'run')
    assert.equal(lstatSync(controlDir).mode & 0o077, 0)
    assert.equal(lstatSync(join(controlDir, 'control.sock')).mode & 0o077, 0)
    assert.match(status, /试用 项目.*可读写/)
    assert.match(status, /另一个项目.*锁定/)
    assert.doesNotMatch(status, /pair=|bearer|apiKey/i)
    const missing = spawnSync(fullBin, ['--write'], {
      cwd: second,
      env,
      encoding: 'utf8',
      timeout: 3000,
    })
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /缺少项目目录/)
    assert.equal(run('--status'), status)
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
    assert.equal((await launch(project, '.')).origin, a.origin)
    assert.equal((await launch(project, '--no-open')).origin, a.origin)
    assert.equal((await launch(second, '.', '--new-window')).origin, a.origin)
    const privateData = join(home, 'another account')
    try {
      const isolated = await launch(project, '.', '--data-dir', privateData, '--read-only')
      assert.notEqual(isolated.origin, a.origin)
      const separate = run('--data-dir', privateData, '--status')
      assert.match(separate, /试用 项目.*锁定/)
      assert.doesNotMatch(separate, /另一个项目/)
      assert.match(run('--status'), /试用 项目.*可读写/)
    } finally {
      run('--data-dir', privateData, '--stop')
    }
    assert.equal((await launch(project)).origin, a.origin)
    assert.equal((await launch(project, '.', '--allow-shell')).origin, a.origin)
    assert.match(run('--status'), /试用 项目.*逐条确认/)
    assert.match(run('--status'), /另一个项目.*锁定/)
    assert.match(run('--stop'), /已停止/)
    assert.match(run('--status'), /未运行/)
    await launch(second, '.')
    const restored = run('--status')
    assert.doesNotMatch(restored, /逐条确认/)
    assert.match(restored, /试用 项目.*只读/)
    assert.match(restored, /另一个项目.*锁定/)
    assert.ok(!existsSync(join(second, '.trees')))
    const pid = Number(/PID (\d+)/.exec(restored)?.[1])
    assert.ok(Number.isInteger(pid) && pid > 1)
    // Only the daemon just created in this test's private, disposable HOME.
    process.kill(pid, 'SIGKILL')
    await new Promise((done) => setTimeout(done, 150))
    await launch(project, '.')
    const recovered = run('--status')
    assert.ok(!recovered.includes('PID ' + pid + ' '))
    assert.match(recovered, /试用 项目.*只读/)
    assert.match(recovered, /另一个项目.*锁定/)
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
  for (const executable of [bin, fullBin])
    assert.equal(lstatSync(executable, { throwIfNoEntry: false }), undefined)
  assert.ok(existsSync(join(home, '.trees')))
})
