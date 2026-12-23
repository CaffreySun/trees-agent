import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { serve } from '../../src/server/http.ts'
import { capture, fixture, frames } from '../support/completions.ts'

test('HTTP 语言偏好：读取、保存、冲突和非法值', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-language-http-')),
    workspace = join(home, 'project')
  mkdirSync(workspace)
  const f = capture(() => frames('结果'))
  const server = await serve(
    await openTrees({
      workspace,
      home,
      trusted: true,
      connections: [{ id: 'test', ...fixture }],
      fetch: f.fetch,
    }),
  )
  let secret = ''
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const ticket = new URLSearchParams(new URL(server.openUrl).hash.slice(1)).get('pair')
  const paired = await fetch(server.origin + '/v1/pair', {
    method: 'POST',
    headers: { origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket }),
  })
  secret = ((await paired.json()) as { token: string }).token
  const call = (path: string, method = 'GET', body?: unknown) =>
    fetch(server.origin + '/v1/' + path, {
      method,
      headers: {
        origin: server.origin,
        Authorization: 'Bearer ' + secret,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const desktop = (await (await call('desktop')).json()) as {
    spaces: { id: string }[]
    language?: unknown
  }
  assert.equal(desktop.language, undefined)
  const headers = { 'X-Trees-Workspace': desktop.spaces[0].id }
  const scoped = (path: string, method = 'GET', body?: unknown) =>
    fetch(server.origin + '/v1/' + path, {
      method,
      headers: {
        origin: server.origin,
        Authorization: 'Bearer ' + secret,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const initial = (await (await scoped('language')).json()) as { revision: number; value: string }
  assert.deepEqual(initial, { revision: 0, value: 'auto' })
  const saved = await scoped('language', 'PUT', { value: 'en', revision: 0 })
  assert.equal(saved.status, 200)
  assert.deepEqual(await saved.json(), { revision: 1, value: 'en' })
  assert.equal((await scoped('language', 'PUT', { value: 'en', revision: 0 })).status, 409)
  assert.equal((await scoped('language', 'PUT', { value: 'fr', revision: 1 })).status, 422)
  assert.equal((await scoped('language', 'PUT', { value: 'auto', revision: 1 })).status, 200)
  assert.deepEqual(await (await scoped('language')).json(), { revision: 2, value: 'auto' })
})
