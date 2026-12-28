import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'trees-release-'))
  const cwd = join(root, 'source')
  const remote = join(root, 'remote')
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  mkdirSync(join(cwd, 'docs/guide'), { recursive: true })
  mkdirSync(join(cwd, 'candidate'))
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(GIT_|GITHUB_|NODE_TEST_CONTEXT)/i.test(k)),
  )
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'empty-config'),
    GITHUB_OUTPUT: join(root, 'output'),
    CHANNEL: 'preview',
    BUMP: 'auto',
    VERSION: '1.0.1-preview.1',
  })
  const git = (...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trimEnd()
  const write = (name, text) => writeFileSync(join(cwd, name), text)
  git('init', '-q', '-b', 'main')
  git('init', '-q', '--bare', '-b', 'main', remote)
  git('remote', 'add', 'origin', remote)
  const notes =
    '## 1.0.1-preview.1 · Preview · 预览版\n\n' +
    '\u0060npm install -g trees-agent@1.0.1-preview.1\u0060\n'
  function files(version, title) {
    const json = (name, body) => write(name, JSON.stringify(body, null, 2) + '\n')
    json('package.json', {
      name: 'trees-agent',
      version,
      publishConfig: { registry: 'https://registry.npmjs.org/', access: 'public', tag: 'preview' },
    })
    json('package-lock.json', { version, packages: { '': { version } } })
    write('CHANGELOG.md', '# Changes\n\n' + title + '## 1.0.0 · Stable\n')
    write('docs/guide/zh-CN.md', '安装 ' + version + '\n')
    write('docs/guide/en.md', 'Install ' + version + '\n')
  }
  files('1.0.0', '')
  git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
  git('tag', 'v1.0.0')
  git('push', 'origin', 'main')
  const base = git('rev-parse', 'HEAD')
  env.GITHUB_SHA = base
  files(env.VERSION, notes + '\n')
  write('candidate/notes.md', notes)
  const patch = execFileSync('git', ['diff', '--binary'], { cwd, env })
  write('candidate/release.patch', patch)
  function run(action, extra = {}) {
    git('restore', '--source=HEAD', '--staged', '--worktree', '.')
    const result = spawnSync(process.execPath, [resolve('scripts/release/candidate.mjs'), action], {
      cwd,
      env: { ...env, ...extra },
      encoding: 'utf8',
      timeout: 20000,
    })
    assert.ifError(result.error)
    return result
  }
  const prepare = run('prepare')
  assert.equal(prepare.status, 0, prepare.stderr)
  const { sha, time } = Object.fromEntries(
    readFileSync(env.GITHUB_OUTPUT, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  )
  env.CHECKED_SHA = sha
  env.COMMIT_TIME = time
  return { run, git, sha, base, patch, write, tag: 'refs/tags/v' + env.VERSION }
}

test('rebuild, publish atomically to a disposable remote and retry only the same checked commit', (t) => {
  const { git, run, sha, base, tag } = fixture(t)
  assert.equal(git('rev-parse', sha + '^'), base)
  assert.equal(git('show', '-s', '--format=%s', sha), 'chore(release): 1.0.1-preview.1')
  const rebuild = run('rebuild')
  assert.equal(rebuild.status, 0, rebuild.stderr)
  assert.equal(git('ls-remote', 'origin'), base + '\tHEAD\n' + base + '\trefs/heads/main')
  for (const reason of ['initial push', 'retry']) {
    const result = run('record')
    assert.equal(result.status, 0, reason + ': ' + result.stderr)
    assert.equal(git('ls-remote', '--refs', 'origin'), sha + '\trefs/heads/main\n' + sha + '\t' + tag)
  }
})

test('unexpected changes, a different checked SHA, moved main and tag collisions leave both refs intact', (t) => {
  const { git, run, sha, base, tag, write, patch } = fixture(t)
  const rejected = (reason, extra) => {
    const refs = git('ls-remote', '--refs', 'origin')
    const result = run('record', extra)
    assert.equal(result.status, 1)
    assert.match(result.stderr, reason)
    assert.equal(git('ls-remote', '--refs', 'origin'), refs)
  }
  write('candidate/release.patch', Buffer.concat([patch, Buffer.from('unexpected')]))
  rejected(/Unexpected release patch/)
  write('candidate/release.patch', patch)
  rejected(/Unexpected release parent/, { GITHUB_SHA: sha })
  rejected(/differs from checked SHA/, { CHECKED_SHA: base })
  git('push', 'origin', base + ':' + tag)
  rejected(/Existing tag points to another commit/)
  git('push', 'origin', ':' + tag)
  git('push', 'origin', sha + ':refs/heads/main')
  rejected(/main advanced/)
})
