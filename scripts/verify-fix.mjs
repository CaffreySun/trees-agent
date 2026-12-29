// Run one candidate test against two trusted commits, without changing the caller's checkout.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from 'node:test'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const commit = (ref) => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}')

function dependencies(file) {
  const lock = JSON.parse(readFileSync(file, 'utf8'))
  // Publishing changes the package's own version even when dependencies stay identical.
  lock.version = lock.packages[''].version = ''
  return lock
}

async function check(cwd, group, file, line, name, before) {
  const path = join(cwd, file)
  const results = run({
    cwd,
    files: [path],
    execArgv: group === 'business' ? ['--import', './scripts/isolate.mjs'] : [],
    testNamePatterns: new RegExp('^' + RegExp.escape(name) + '$'),
    timeout: 30000,
  })
  let summary
  let result
  for await (const { type, data } of results) {
    if (type === 'test:summary' && !data.file) summary = data
    if ((type === 'test:pass' || type === 'test:fail') && data.name === name) result = data
  }
  const counts = summary?.counts
  if (!result || counts?.tests !== 1 || counts.skipped || counts.todo || counts.cancelled)
    throw Error('Expected exactly one executed top-level test. Check its name, imports and environment.')
  const error = result.details.error
  if (before) {
    // node:test transfers errors across processes, losing the AssertionError prototype.
    const cause = error?.cause
    const assertion =
      error?.failureType === 'testCodeFailure' &&
      cause?.name === 'AssertionError' &&
      cause.code === 'ERR_ASSERTION' &&
      typeof cause.operator === 'string' &&
      typeof cause.generatedMessage === 'boolean'
    const frame = cause?.stack?.split('\n').find((s) => s.trimStart().startsWith('at '))
    const actual = frame?.split(pathToFileURL(path).href + ':')[1]?.match(/^\d+(?=:)/)?.[0]
    if (counts.failed !== 1 || !assertion || actual !== line) {
      const reason = !error
        ? 'test passed'
        : assertion && actual
          ? 'assertion failed at line ' + actual
          : 'unexpected error or hook failure'
      throw Error('Baseline did not fail at the specified assertion (' + reason + ').')
    }
  } else if (!summary.success || counts.passed !== 1 || error) {
    throw Error('Candidate did not pass cleanly.')
  }
}

async function verify([baseRef, candidateRef, location, name, ...extra]) {
  const match =
    /^(test\/(business|integration|service|web)\/(?:[\w.-]+\/)*[\w.-]+\.test\.ts):([1-9]\d*)$/.exec(
      location,
    )
  if (
    !match ||
    match[1].split('/').some((part) => part === '.' || part === '..') ||
    !name?.trim() ||
    extra.length
  )
    throw Error(
      'Usage: npm run verify:fix -- <base> <candidate> <test/path.test.ts:assertion-line> "<exact test name>"',
    )
  const [, file, group, line] = match
  const base = commit(baseRef)
  const candidate = commit(candidateRef)
  if (base === candidate) throw Error('Choose two distinct commits.')
  const root = mkdtempSync(join(tmpdir(), 'trees-verify-'))
  try {
    const archive = join(root, 'source.tar')
    const tests = join(root, 'tests.tar')
    git('archive', '--format=tar', '-o', tests, candidate, '--', 'test')
    console.log(
      name,
      location,
      'test tree',
      git('rev-parse', candidate + ':test'),
      process.version,
      process.platform,
    )
    for (const [phase, sha] of [
      ['baseline', base],
      ['candidate', candidate],
    ]) {
      console.log(phase, sha)
      const cwd = join(root, phase)
      mkdirSync(cwd)
      // Include root build settings (notably JSX) without unpacking unrelated docs on Windows.
      const files = ['src', 'scripts', ':(top,glob)*.json']
      // Examples are executable plugins. Exercise the code from each tested commit.
      if (git('ls-tree', '-d', '--name-only', sha, '--', 'examples/plugins'))
        files.push('examples/plugins')
      git('archive', '--format=tar', '-o', archive, sha, '--', ...files)
      for (const source of [archive, tests]) execFileSync('tar', ['-xf', source], { cwd })
      if (group !== 'business') {
        if (
          !isDeepStrictEqual(
            dependencies('package-lock.json'),
            dependencies(join(cwd, 'package-lock.json')),
          )
        )
          throw Error('Dependency locks differ. Verify in separate installations.')
        symlinkSync(realpathSync('node_modules'), join(cwd, 'node_modules'), 'junction')
      }
      if (group === 'web') execFileSync(process.execPath, ['scripts/build.mjs'], { cwd })
      await check(cwd, group, file, line, name, phase === 'baseline')
      console.log(phase === 'baseline' ? 'RED: expected assertion failed' : 'GREEN: same test passed')
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

try {
  await verify(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
