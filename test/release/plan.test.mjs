import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextRelease, releaseNotes, updateChangelog } from '../../scripts/release/plan.mjs'

test('preview and RC advance independently before an explicit stable promotion', () => {
  assert.deepEqual(nextRelease('0.4.13-preview.1', 'preview'), {
    version: '0.4.13-preview.2',
    tag: 'preview',
  })
  assert.deepEqual(nextRelease('0.4.13-preview.2', 'rc'), { version: '0.4.13-rc.1', tag: 'rc' })
  assert.equal(nextRelease('1.0.0-rc.9', 'rc').version, '1.0.0-rc.10')
  assert.deepEqual(nextRelease('1.0.0-rc.2', 'stable'), { version: '1.0.0', tag: 'latest' })
  assert.equal(nextRelease('1.0.0', 'preview').version, '1.0.1-preview.1')
})

test('explicit increments start a fresh series', () => {
  assert.equal(nextRelease('0.4.13-preview.2', 'preview', 'minor').version, '0.5.0-preview.1')
  assert.equal(nextRelease('0.4.13-preview.2', 'rc', 'major').version, '1.0.0-rc.1')
  assert.equal(nextRelease('1.0.0-rc.2', 'preview', 'patch').version, '1.0.1-preview.1')
})

test('reject unintended versions, unstable promotions and unknown inputs', () => {
  assert.throws(() => nextRelease('1.0.0-preview.1', 'stable'))
  assert.throws(() => nextRelease('1.0.0-rc.1', 'stable', 'patch'))
  assert.throws(() => nextRelease('1.0.0-rc.1', 'preview'))
  assert.throws(() => nextRelease('1.0.0', 'preview', 'auto', '2.0.0-preview.1'))
  assert.throws(() => nextRelease('1.0.0', 'latest'))
  assert.throws(() => nextRelease('0.1.2', 'preview', 'unexpected'))
  assert.throws(() => nextRelease('0.1.2-next.1', 'preview'))
})

test('notes pin the exact version, preserve changes and avoid user mentions', () => {
  const text = releaseNotes('preview', '0.4.13-preview.2', ['fix: keep @user settings'])
  assert.match(text, /trees-agent@0\.4\.13-preview\.2/)
  assert.match(text, /fix: keep/)
  assert(!text.includes('@user'))
})

test('the preview owns its user-facing changes, and the next release preserves that boundary', () => {
  const title = '# Changelog\n\n'
  const previous = '## 1.0.0 · Stable · 正式版\n\n- Earlier change\n'
  const changes = '- 两种压缩命令\n\n- English prompts\n\n'
  const log = title + '## Unreleased · 未发布\n\n' + changes + previous
  const version = '1.0.1-preview.1'
  const preview = releaseNotes('preview', version, ['feat: add commands'])
  const published = updateChangelog(log, version, preview)
  const section = preview + '\n### Changes for users · 用户可见的变化\n\n' + changes
  assert.equal(published, title + section + previous)
  assert.throws(() => updateChangelog(published, version, preview))
  const next = releaseNotes('rc', '1.0.1-rc.1', [])
  assert.equal(updateChangelog(published, '1.0.1-rc.1', next), title + next + '\n' + section + previous)
})

test('new RC changes stay with the RC when it is promoted to stable', () => {
  const title = '# Changelog\n\n'
  const preview =
    '## 1.0.1-preview.1 · Preview · 预览版\n\n### Changes for users · 用户可见的变化\n\n- 压缩命令\n'
  const pending = '## Unreleased · 未发布\n\n- 保留阅读位置\n\n'
  const rc = releaseNotes('rc', '1.0.1-rc.1', ['fix: restore the reading position'])
  const candidate = updateChangelog(title + pending + preview, '1.0.1-rc.1', rc)
  const changes = '\n### Changes for users · 用户可见的变化\n\n- 保留阅读位置\n\n'
  assert.equal(candidate, title + rc + changes + preview)
  const stable = releaseNotes('stable', '1.0.1', [])
  assert.equal(
    updateChangelog(candidate, '1.0.1', stable),
    title + stable + '\n' + rc + changes + preview,
  )
})

test('privacy checks fail closed without configuration and do not echo matches', async () => {
  const { scanner } = await import('../../scripts/release/privacy.mjs')
  const { hash } = await import('node:crypto')
  assert.throws(() => scanner([]))
  const check = scanner([[6, hash('sha256', 'sample')]])
  assert.throws(() => check('xSaMpleTest'), /^Error: Private identifier$/)
  assert.throws(() => check('ＳＡＭＰＬＥ'), /Private identifier/)
  assert.throws(() => check('sk-' + 'x'.repeat(36)), /credential/)
  check('Trees Agent')
})
