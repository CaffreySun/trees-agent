import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { planVersion } from './plan.mjs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd()
const main = 'refs/heads/main'
const bot = 'github-actions[bot]'

// Rebuild locally at both ends of the gate. The timestamp is the only
// non-deterministic input and is retained for retries and offline inspection.
function buildCommit(base, channel, bump, version, timestamp) {
  assert.equal(git('rev-parse', 'HEAD'), base, 'Unexpected release parent')
  git('diff', '--quiet', 'HEAD')
  const { notes, apply } = planVersion(channel, bump, version)
  assert(readFileSync('candidate/notes.md').equals(Buffer.from(notes)), 'Unexpected release notes')
  apply()
  git(
    'add',
    '--',
    'package.json',
    'package-lock.json',
    'CHANGELOG.md',
    'docs/guide/en.md',
    'docs/guide/zh-CN.md',
  )
  git('diff', '--cached', '--check')
  const patch = execFileSync('git', ['diff', '--cached', '--no-ext-diff', '--binary'])
  assert(
    patch.length && patch.equals(readFileSync('candidate/release.patch')),
    'Unexpected release patch',
  )
  const env = { ...process.env }
  for (const role of ['AUTHOR', 'COMMITTER']) {
    env['GIT_' + role + '_NAME'] = bot
    env['GIT_' + role + '_EMAIL'] = '41898282+' + bot + '@users.noreply.github.com'
    env['GIT_' + role + '_DATE'] = timestamp
  }
  const args = ['commit-tree', git('write-tree'), '-p', base, '-m', 'chore(release): ' + version]
  return execFileSync('git', args, { env, encoding: 'utf8' }).trim()
}

function candidate(action) {
  const { GITHUB_SHA: base, CHANNEL, BUMP, VERSION, CHECKED_SHA, GITHUB_OUTPUT } = process.env
  const timestamp = action === 'prepare' ? new Date().toISOString() : process.env.COMMIT_TIME
  assert(VERSION && timestamp && ['prepare', 'record', 'rebuild'].includes(action))
  const sha = buildCommit(base, CHANNEL, BUMP, VERSION, timestamp)
  if (action !== 'prepare') assert.equal(sha, CHECKED_SHA, 'Version commit differs from checked SHA')
  if (action === 'rebuild') return console.log('Rebuilt', sha)

  const tag = 'refs/tags/v' + VERSION
  const refs = new Map(
    git('ls-remote', '--refs', 'origin', main, tag)
      .split('\n')
      .map((row) => row.split('\t').reverse()),
  )
  if (action === 'record' && refs.has(tag)) {
    // A retry after a successful atomic push must not create a different tag.
    assert.equal(refs.get(tag), sha, 'Existing tag points to another commit')
    git('merge-base', '--is-ancestor', sha, refs.get(main))
    return
  }
  assert.equal(refs.get(main), base, 'main advanced, stop the release')
  assert(!refs.has(tag), 'Release tag already exists')
  if (action === 'prepare') {
    appendFileSync(GITHUB_OUTPUT, 'sha=' + sha + '\ntime=' + timestamp + '\n')
    console.log('Candidate', sha, 'parent', base, 'commit time', timestamp)
    return
  }
  // Both leases must match. The commit was just reconstructed as a direct child of base.
  git(
    'push',
    '--atomic',
    '--force-with-lease=' + main + ':' + base,
    '--force-with-lease=' + tag + ':',
    'origin',
    sha + ':' + main,
    sha + ':' + tag,
  )
}

if (import.meta.main) candidate(process.argv[2])
