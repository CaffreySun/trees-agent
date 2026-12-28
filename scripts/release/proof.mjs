import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { checkProtection, ruleId } from './check-run.mjs'

export async function temporaryBranch(action, env, get, cwd = process.cwd()) {
  const {
    GITHUB_RUN_ID,
    GITHUB_RUN_ATTEMPT,
    GITHUB_SHA: base,
    CHECKED_SHA: sha,
    BRANCH,
    PROOF,
    GITHUB_OUTPUT,
    GITHUB_STEP_SUMMARY,
  } = env
  const suffix = GITHUB_RUN_ID + '-' + GITHUB_RUN_ATTEMPT
  assert(
    /^\d+-\d+$/.test(suffix) &&
      BRANCH === 'release-checks/' + suffix &&
      PROOF === 'release-proof/' + suffix,
    'Unexpected temporary branch',
  )
  assert(/^[0-9a-f]{40}$/.test(base) && /^[0-9a-f]{40}$/.test(sha))
  assert(['open', 'prove'].includes(action))
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trimEnd()
  assert.equal(git('rev-parse', 'HEAD'), base, 'Unexpected checkout')
  assert.equal(git('show', '-s', '--format=%P', sha), base, 'Version must be a direct child of main')
  const prove = action === 'prove'
  const ref = 'refs/heads/' + (prove ? PROOF : BRANCH)
  const main = 'refs/heads/main'
  function read(expected) {
    const refs = new Map(
      git('ls-remote', '--refs', 'origin', main, ref)
        .split('\n')
        .map((line) => line.split('\t').reverse()),
    )
    assert.equal(refs.get(main), base, 'main advanced, stop the release')
    assert.equal(refs.get(ref), expected, 'Unexpected remote tip for ' + ref)
  }
  function push(from, to, flag, output) {
    const result = git(
      'push',
      '--porcelain',
      '--force-with-lease=' + ref + ':' + from,
      'origin',
      to + ':' + ref,
    )
    // Reject "up to date" even if a racing writer chose the same SHA.
    assert(
      result.split('\n').some((line) => line.startsWith(flag + '\t' + to + ':' + ref + '\t')),
      'Expected a new branch or a fast-forward',
    )
    appendFileSync(GITHUB_OUTPUT, output + '=' + to + '\n')
    read(to)
  }
  if (prove) await checkProtection(PROOF, get)
  read(undefined)
  push('', prove ? base : sha, '*', 'created')
  if (!prove) return
  push(base, sha, ' ', 'advanced')
  await checkProtection(PROOF, get)
  appendFileSync(GITHUB_OUTPUT, 'proven=' + sha + '\n')
  appendFileSync(
    GITHUB_STEP_SUMMARY,
    '\nProtected fast-forward · ' + PROOF + ' · rule ' + ruleId + ' · ' + base + ' → ' + sha + '\n',
  )
}

if (import.meta.main) await temporaryBranch(process.argv[2], process.env)
