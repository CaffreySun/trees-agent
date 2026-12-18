import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function scanner(fingerprints) {
  const lengths = new Set()
  const blocked = new Set()
  for (const [n, digest] of fingerprints) {
    assert(Number.isInteger(n) && n >= 2 && n <= 64 && /^[a-f0-9]{64}$/.test(digest))
    lengths.add(n)
    blocked.add(digest)
  }
  assert(blocked.size, 'Missing private release checks')
  const seen = new Set()
  return (text) => {
    const normalized = text.normalize('NFKC').toLowerCase()
    if (
      /\/(?:users|home)\/[\w.-]+\/|-----begin [\w ]*private key-----|(?:gh[pousr]_|github_pat_|sk-)[\w-]{28,}|#pair=[\w-]{22,}/i.test(
        normalized,
      )
    )
      throw Error('Potential private path or credential')
    for (const [word] of normalized.matchAll(/[a-z0-9\p{Script=Han}]+/gu)) {
      if (seen.has(word)) continue
      seen.add(word)
      for (const n of lengths)
        for (let i = 0; i + n <= word.length; i++)
          if (blocked.has(hash('sha256', word.slice(i, i + n)))) throw Error('Private identifier')
    }
  }
}

function verify() {
  const check = scanner(JSON.parse(process.env.RELEASE_DENY_HASHES || '[]'))
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const out = join(process.env.RUNNER_TEMP, 'release')
  const tarball = join(out, 'package.tgz')
  const members = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).trim().split('\n')
  const files = git('ls-files', '-z').split('\0').filter(Boolean)
  for (const file of files) {
    check(file)
    check(readFileSync(file, 'utf8'))
  }
  check(git('log', '--format=%B%n%an%n%cn'))
  for (const addr of git('log', '--format=%ae%n%ce').trim().split('\n')) {
    if (!/^(?:[^@\s]+@users\.noreply\.github\.com|noreply@github\.com)$/i.test(addr))
      throw Error('Non-private commit email')
  }
  // A legacy Zod class name contains a coincidental substring across two English words.
  // Exempt just that upstream identifier in the bundled CLI, never source files.
  const legacy = readFileSync('node_modules/zod/v4/core/index.js', 'utf8').match(
    /^export \{ (JSONSchema\w+) \} from /m,
  )?.[1]
  for (const file of members) {
    check(file)
    let text = execFileSync('tar', ['-xOzf', tarball, file], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    })
    if (file === 'package/dist/bin/trees-agent.js' && legacy)
      text = text.replaceAll(new RegExp('\\b' + legacy + '\\b', 'g'), '')
    check(text)
  }
  check(readFileSync(join(out, 'notes.md'), 'utf8'))
  const patch = git(
    'diff',
    '--no-ext-diff',
    '--binary',
    '--',
    'CHANGELOG.md',
    'package.json',
    'package-lock.json',
    'docs/guide/en.md',
    'docs/guide/zh-CN.md',
  )
  check(patch)
  writeFileSync(join(out, 'release.patch'), patch)
  const digest = hash('sha256', readFileSync(tarball))
  if (process.env.EXPECTED_SHA256)
    assert.equal(digest, process.env.EXPECTED_SHA256, 'Artifact differs from the rehearsal')
  appendFileSync(process.env.GITHUB_OUTPUT, 'digest=' + digest + '\n')
  const summary =
    'Checked ' +
    files.length +
    ' tracked files, commit metadata and ' +
    members.length +
    ' package files.\n\nSHA-256 `' +
    digest +
    '`\n'
  console.log(summary)
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    readFileSync(join(out, 'notes.md'), 'utf8') + '\n' + summary,
  )
}
if (import.meta.main) verify()
