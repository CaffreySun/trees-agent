import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import type { IncomingHttpHeaders } from 'node:http'
import { join } from 'node:path'
import { z } from 'zod'
import { fingerprint, id, requireThat, TreesError } from '../core/ledger.ts'
import { readRegular } from '../sdk/regular-file.ts'

const lifetime = 30 * 24 * 60 * 60
const browserProof = z.uuidv4()
const login = z.strictObject({
  browser: z.string().regex(/^[a-f0-9]{64}$/),
  key: z.string().regex(/^[\w-]{43}$/),
  expires: z.number().int().positive(),
})
const schema = z.strictObject({
  port: z.number().int().min(1).max(65535),
  logins: z.array(login),
})
type State = z.infer<typeof schema>
type Login = z.infer<typeof login>

// Only the owner of the background lock writes this file, in its private run directory.
// Each login has its own signing key. Removing it also revokes copied cookies after restart.
export function browserLogins(directory: string, verify: () => void) {
  const file = join(directory, 'browser.json')
  function check() {
    verify()
    const info = lstatSync(file, { throwIfNoEntry: false })
    if (info)
      requireThat(
        info.isFile() && info.nlink === 1 && info.uid === process.getuid?.() && !(info.mode & 0o077),
        'unsafe_browser_logins',
      )
    return info
  }
  let state: State = { port: 0, logins: [] }
  if (check()) {
    try {
      state = schema.parse(JSON.parse(readRegular(file, 1024 * 1024).toString('utf8')))
    } catch {
      throw new TreesError('invalid_browser_logins')
    }
  }
  function save(next: State) {
    check()
    const content = JSON.stringify(next)
    requireThat(content.length <= 1024 * 1024, 'storage_full')
    const temp = file + '.' + id()
    writeFileSync(temp, content, { flag: 'wx', mode: 0o600, flush: true })
    try {
      check()
      renameSync(temp, file)
      state = next
    } catch (error) {
      unlinkSync(temp)
      throw error
    }
  }
  function update(browser: string, entry?: Login) {
    const logins = state.logins.filter((x) => x.browser !== browser && x.expires > Date.now())
    if (entry) logins.push(entry)
    save({ port: state.port, logins })
  }
  // Cookies are shared across ports. Require a second, origin-local random value
  // that never appears in the cookie, in a URL or in the on-disk record.
  function proof(headers: IncomingHttpHeaders) {
    const value = headers['x-trees-browser']
    requireThat(typeof value === 'string' && browserProof.safeParse(value).success, 'access_denied')
    return value
  }
  function signature(entry: Login, value: string) {
    return createHmac('sha256', Buffer.from(entry.key, 'base64url'))
      .update(JSON.stringify(['trees-browser-v1', directory, state.port, value, entry.expires]))
      .digest('base64url')
  }
  const name = () => 'trees_login_' + state.port + '='
  const cookie = (value: string, age: number) =>
    name() + value + '; Path=/v1/; HttpOnly; SameSite=Strict; Max-Age=' + age
  const find = (browser: string) =>
    state.logins.find((x) => x.browser === browser && x.expires > Date.now())
  return {
    port: state.port,
    bind(port: number) {
      if (state.port !== port) save({ port, logins: [] })
    },
    issue(headers: IncomingHttpHeaders) {
      const value = proof(headers)
      const browser = fingerprint(value)
      const entry = {
        browser,
        key: randomBytes(32).toString('base64url'),
        expires: Date.now() + lifetime * 1000,
      }
      update(browser, entry)
      return { cookie: cookie(signature(entry, value), lifetime), expires: entry.expires }
    },
    authenticate(headers: IncomingHttpHeaders) {
      const value = proof(headers)
      const entry = find(fingerprint(value))
      const matches = headers.cookie?.split(/;\s*/).filter((x) => x.startsWith(name()))
      requireThat(entry && matches?.length === 1, 'access_denied')
      const actual = Buffer.from(matches[0].slice(name().length))
      const expected = Buffer.from(signature(entry, value))
      requireThat(
        actual.length === expected.length && timingSafeEqual(actual, expected),
        'access_denied',
      )
      return entry.browser
    },
    active: (browser: string) => !!find(browser),
    revoke(browser: string) {
      update(browser)
      return cookie('', 0)
    },
  }
}
export type BrowserLogins = ReturnType<typeof browserLogins>
