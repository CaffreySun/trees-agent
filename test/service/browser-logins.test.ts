import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { browserLogins } from '../../src/server/browser-logins.ts'
import { serve } from '../../src/server/http.ts'
import { allowOtherReaders, assertPrivateFile, replaceOnOpen } from '../support/private-file.ts'

async function fixture(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'trees-logins-')))
  const workspace = join(home, 'project')
  const directory = join(home, 'run')
  mkdirSync(workspace)
  mkdirSync(directory, { mode: 0o700 })
  const boot = async (dir = directory, port?: number) =>
    serve(await openTrees({ home, workspace, trusted: true }), {
      port,
      logins: browserLogins(dir, () => {}),
    })
  let service = await boot()
  t.after(async () => {
    await service.close()
    rmSync(home, { recursive: true, force: true })
  })
  const { origin } = service
  const call = (path: string, headers: Record<string, string>, body?: object) =>
    fetch(origin + '/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin, connection: 'close', 'content-type': 'application/json', ...headers },
      body: body && JSON.stringify(body),
    })
  async function login() {
    const browser = randomUUID()
    const proof = { 'x-trees-browser': browser }
    const ticket = new URL(service.issue()).hash.slice(6)
    const response = await call('pair', proof, { ticket })
    assert.equal(response.status, 200)
    assert.equal((await call('pair', proof, { ticket })).status, 403)
    const set = response.headers.get('set-cookie') ?? ''
    assert.ok(set.includes('HttpOnly') && set.includes('SameSite=Strict') && set.includes('Path=/v1/'))
    assert.ok(set.includes('Max-Age=2592000') && !/Domain=/i.test(set))
    assert.ok(!set.includes(browser))
    assert.deepEqual(Object.keys(await response.json()), ['expires'])
    const cookie = set.split(';')[0]
    const file = join(directory, 'browser.json')
    assertPrivateFile(file)
    const disk = readFileSync(file, 'utf8')
    for (const secret of [browser, cookie.split('=')[1], ticket]) assert.ok(!disk.includes(secret))
    return { ...proof, cookie }
  }
  async function restart(another = false) {
    await service.close()
    if (another) {
      const dir = join(home, 'other')
      mkdirSync(dir, { mode: 0o700 })
      service = await boot(dir, Number(new URL(origin).port))
    } else service = await boot()
    assert.equal(service.origin, origin)
  }
  return { call, login, restart }
}

test('登录记录核对权限后文件被替换，不载入替代文件', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trees-login-read-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const open = () => browserLogins(dir, () => {})
  open().bind(12345)
  replaceOnOpen(t, join(dir, 'browser.json'), () => {
    assert.throws(open, { code: 'invalid_browser_logins' })
  })
})

test('登录记录权限放宽时提示但仍可读取和覆盖，保存后恢复私有权限', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trees-login 文件-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const open = () => browserLogins(dir, () => {})
  const logins = open()
  logins.bind(12345)
  const file = join(dir, 'browser.json')
  const headers = { 'x-trees-browser': randomUUID() }
  const restore = allowOtherReaders(file)
  const warn = t.mock.method(console, 'warn', () => {})
  try {
    const opened = open()
    // Loose POSIX permissions get a warning; Windows ACLs are not inspected.
    if (process.platform !== 'win32') {
      assert.equal(warn.mock.callCount(), 1)
      assert.match(String(warn.mock.calls[0].arguments[0]), /chmod 600/)
    }
    const { cookie } = opened.issue(headers)
    assertPrivateFile(file)
    assert.ok(open().authenticate({ ...headers, cookie: cookie.split(';')[0] }))
  } finally {
    t.mock.restoreAll()
    restore()
  }
})

test('登录须同时有签名 Cookie 和当前来源的随机值，跨站、伪造和过期请求均拒绝', async (t) => {
  const { call, login, restart } = await fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const auth = await login()
  const second = await login()
  assert.equal((await call('desktop', auth)).status, 200)
  const denied: Record<string, string>[] = [
    { cookie: auth.cookie },
    { 'x-trees-browser': auth['x-trees-browser'] },
    { ...auth, cookie: second.cookie },
    { ...auth, cookie: auth.cookie + 'X' },
    { ...auth, cookie: auth.cookie + '; ' + auth.cookie },
    { ...auth, origin: 'http://127.0.0.1:1' },
    { ...auth, 'sec-fetch-site': 'cross-site' },
    { ...auth, 'sec-fetch-site': 'same-site' },
    { ...auth, authorization: 'Bearer invalid' },
  ]
  for (const headers of denied) assert.equal((await call('desktop', headers)).status, 403)
  assert.equal((await call('tickets', auth, {})).status, 403)
  now += 29 * 86400_000
  await restart()
  assert.equal((await call('desktop', auth)).status, 200)
  now += 86400_000
  assert.equal((await call('desktop', auth)).status, 403)
})

test('退出会断开订阅，重启后旧登录不可恢复，同端口的其他数据目录不接受原登录', async (t) => {
  const { call, login, restart } = await fixture(t)
  const auth = await login()
  const other = await login()
  const stream = (await call('events', auth)).body?.getReader()
  assert.ok(stream)
  await stream.read()
  assert.equal((await call('logout', auth, {})).status, 422)
  const result = await call('logout', auth, { confirmed: true })
  assert.equal(result.status, 200)
  assert.ok(result.headers.get('set-cookie')?.includes('Max-Age=0'))
  assert.equal((await stream.read()).done, true)
  assert.equal((await call('desktop', auth)).status, 403)
  await restart()
  assert.equal((await call('desktop', auth)).status, 403)
  assert.equal((await call('desktop', other)).status, 200)
  await restart(true)
  assert.equal((await call('desktop', other)).status, 403)
})
