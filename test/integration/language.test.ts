import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { fixture } from '../support/completions.ts'

test('语言偏好全局保存，跨项目可见，冲突和非法语言被拒绝，恢复默认不影响外观', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-language-')),
    workspace = join(home, 'project'),
    second = join(home, 'second'),
    dataDir = join(home, 'trees')
  mkdirSync(workspace)
  mkdirSync(second)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const options = { home, dataDir, trusted: true, connections: [{ id: 'local', ...fixture }] }
  const a = await openTrees({ ...options, workspace })
  const b = await openTrees({ ...options, workspace: second })
  t.after(async () => {
    await Promise.all([a.close(), b.close()])
  })
  const appearance = await a.settings.appearance()
  const initial = await a.settings.language()
  assert.deepEqual(initial, { revision: 0, value: 'auto' })
  const saved = await a.settings.setLanguage({ value: 'zh-CN', revision: initial.revision })
  assert.deepEqual(saved, { revision: 1, value: 'zh-CN' })
  assert.deepEqual(await b.settings.language(), saved)
  await assert.rejects(a.settings.setLanguage({ value: 'en', revision: 0 }), /revision_conflict/)
  await assert.rejects(
    b.settings.setLanguage({ value: 'fr' as never, revision: saved.revision }),
    /invalid_language/,
  )
  assert.deepEqual((await a.settings.language()).value, 'zh-CN')
  const english = await b.settings.setLanguage({ value: 'en', revision: saved.revision })
  assert.deepEqual(english, { revision: 2, value: 'en' })
  assert.deepEqual((await a.settings.language()).value, 'en')
  const reset = await a.settings.setLanguage({ value: 'reset', revision: english.revision })
  assert.deepEqual(reset, { revision: 3, value: 'auto' })
  assert.deepEqual(await a.settings.appearance(), appearance)
  assert.equal((await a.workspace()).model, 'local')
})

test('保存的语言值无效或来自更新版本时按跟随系统读取，仍可被覆盖', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-language-stored-')),
    workspace = join(home, 'project'),
    dataDir = join(home, 'trees')
  mkdirSync(workspace)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const app = await openTrees({
    home,
    dataDir,
    workspace,
    trusted: true,
    connections: [{ id: 'local', ...fixture }],
  })
  t.after(() => app.close())
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(dataDir, 'catalog.db'))
  db.prepare(
    "INSERT INTO settings VALUES('language',?,7) ON CONFLICT(key) DO UPDATE SET value=excluded.value, revision=excluded.revision",
  ).run('"xx-YY"')
  db.close()
  assert.deepEqual(await app.settings.language(), { revision: 7, value: 'auto' })
  assert.deepEqual(await app.settings.setLanguage({ value: 'en', revision: 7 }), {
    revision: 8,
    value: 'en',
  })
})
