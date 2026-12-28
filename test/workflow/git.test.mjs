import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

// The baseline has no test. Both runs must use the committed candidate's files.
const file = 'test/business/sample.test.ts'
const source = [
  "import { test } from 'node:test'",
  "import assert from 'node:assert/strict'",
  "import { fixed } from '../../src/core/sample.ts'",
  "test('发送 [A]+', () => assert.equal(fixed, true, 'private fixture'))",
  "test('发送 A', () => assert.fail())",
  "test('always green', () => assert.ok(true))",
  "test('still red', () => assert.fail())",
  "test('exception', () => { throw Error('not the defect') })",
  "test('skipped', { skip: fixed }, () => assert.ok(fixed))",
  "test('todo', { todo: !fixed }, () => assert.ok(fixed))",
  "test('duplicate', () => assert.ok(fixed))",
  "test('duplicate', () => assert.ok(fixed))",
  "test('hook', t => { t.after(() => assert.ok(!fixed)); assert.ok(fixed) })",
  "test('code only', () => { if (!fixed) throw Object.assign(Error(), { code: 'ERR_ASSERTION' }) })",
  "test('name and code', () => { if (!fixed) throw Object.assign(Error(), { name: 'AssertionError', code: 'ERR_ASSERTION' }) })",
].join('\n')

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'trees-workflow-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }))
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(GIT_|NODE_TEST_CONTEXT)/i.test(key)),
  )
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = join(cwd, 'empty-gitconfig')
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  const write = (path, contents) => writeFileSync(join(cwd, path), contents)
  git('init', '-q')
  for (const dir of ['src/core', 'scripts', 'test/business'])
    mkdirSync(join(cwd, dir), { recursive: true })
  return { cwd, env, git, write }
}

test('a Windows checkout preserves LF for Biome even with core.autocrlf=true', (t) => {
  const { cwd, git, write } = repository(t)
  copyFileSync('.gitattributes', join(cwd, '.gitattributes'))
  const files = ['src/core/sample.ts', 'scripts/sample.mjs', file]
  for (const path of files) write(path, 'export {}\n')
  git('add', '.')
  git('-c', 'core.autocrlf=true', 'checkout-index', '--all', '--prefix=checkout/')
  for (const path of files)
    assert.equal(readFileSync(join(cwd, 'checkout', path), 'utf8'), 'export {}\n', path)
})

test('replay accepts only the expected assertion and a clean pass of the same test', (t) => {
  const { cwd, env, git, write } = repository(t)
  const snapshot = (fixed) => {
    write('src/core/sample.ts', 'export const fixed = ' + fixed)
    git('add', '-f', '.')
    return git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit-tree',
      git('write-tree'),
      '-m',
      'snapshot',
    )
  }
  write('tsconfig.json', '{}')
  write(
    'scripts/isolate.mjs',
    "import '../tsconfig.json' with { type: 'json' }\n" + readFileSync('scripts/isolate.mjs', 'utf8'),
  )
  write('package.json', '{"type":"module"}')
  write('package-lock.json', '{"packages":{"":{}}}')
  const base = snapshot(false)
  write(file, source)
  const candidate = snapshot(true)
  write(file, 'uncommitted changes')
  function replay(name, line, after = candidate) {
    const result = spawnSync(
      process.execPath,
      [resolve('scripts/verify-fix.mjs'), base, after, file + ':' + line, name],
      { cwd, env, encoding: 'utf8', timeout: 20000 },
    )
    assert.ifError(result.error)
    assert.doesNotMatch(result.stdout + result.stderr, /private fixture/)
    return result
  }
  const pass = replay('发送 [A]+', 4)
  assert.equal(pass.status, 0, pass.stderr)
  assert.ok(pass.stdout.includes(base) && pass.stdout.includes(candidate))
  assert.match(pass.stdout, /RED:.*GREEN:/s)
  for (const [name, line, after] of [
    ['发送 [A]+', 4, base],
    ['发送 [A]+', 5],
    ['missing', 4],
    ['always green', 6],
    ['still red', 7],
    ['exception', 8],
    ['skipped', 9],
    ['todo', 10],
    ['duplicate', 11],
    ['hook', 13],
    ['code only', 14],
    ['name and code', 15],
  ]) {
    const failure = replay(name, line, after)
    assert.equal(failure.status, 1, name)
    assert.doesNotMatch(failure.stdout, /GREEN:/, name)
  }
  assert.equal(readFileSync(join(cwd, file), 'utf8'), 'uncommitted changes')
})
