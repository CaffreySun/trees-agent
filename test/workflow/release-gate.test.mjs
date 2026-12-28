import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
// Already pinned in the npm ci tree used by the workbench.
import { parse } from 'yaml'

const read = (path) => readFileSync(path, 'utf8')
const checks = parse(read('.github/workflows/checks.yml'))
const release = parse(read('.github/workflows/release.yml'))
const { scripts } = JSON.parse(read('package.json'))

test('PR, candidate, main, manual and release checks require both settings gates after install', () => {
  assert.ok(scripts.check.split(' && ').includes('npm run check:settings'), 'Missing settings check')
  assert.deepEqual(checks.on.push, { branches: ['main', 'candidate/**'] })
  assert.equal(checks.on.pull_request, null)
  assert.equal(checks.on.workflow_dispatch, null)
  assert.ok(checks.on.workflow_call)
  assert.deepEqual(checks.permissions, { contents: 'read' })
  const { suite, verify } = checks.jobs
  assert.equal(suite.if, undefined)
  assert.deepEqual(suite.permissions, { contents: 'read' })
  assert.equal(suite['continue-on-error'], undefined)
  const install = suite.steps.findIndex((s) => s.run?.startsWith('npm ci '))
  assert(install >= 0)
  for (const [command, id] of [
    ['test:workflow'],
    ['check:settings', 'settings'],
    ['test:web:required', 'web'],
  ]) {
    const index = suite.steps.findIndex((s) => s.run === 'npm run ' + command)
    assert(index > install, command)
    const step = suite.steps[index]
    assert.equal(step.id, id)
    assert.equal(step.if, undefined)
    assert.equal(step['continue-on-error'], undefined)
  }
  assert.equal(scripts['check:settings'], 'node scripts/check-settings.mjs')
  assert(scripts.check.split(' && ').includes('npm run test:workflow'))
  assert.match(scripts['test:web:required'], /^npm run test:web -- /)
  assert.equal(suite.outputs.settings, '$' + '{{ steps.settings.outcome }}')
  assert.equal(suite.outputs.scope, '$' + '{{ steps.web.outputs.scope }}')
  assert.equal(verify.needs, 'suite')
  assert.equal(verify.if, 'always()')
  assert.equal(
    verify.name,
    '$' +
      "{{ github.event_name == 'workflow_dispatch' && startsWith(github.ref, 'refs/heads/release-checks/') && 'verify-version' || 'verify' }}",
  )
  assert.equal(verify['continue-on-error'], undefined)
  assert.deepEqual(verify.steps[0].env, {
    RESULT: '$' + '{{ needs.suite.result }}',
    SETTINGS: '$' + '{{ needs.suite.outputs.settings }}',
    SCOPE: '$' + '{{ needs.suite.outputs.scope }}',
  })
  assert.equal(verify.steps[0].if, undefined)
  assert.equal(verify.steps[0]['continue-on-error'], undefined)
  assert.deepEqual(verify.steps[0].run.trim().split('\n'), [
    'test "$RESULT" = success',
    'test "$SETTINGS" = success',
    'test "$SCOPE" = passed',
  ])
})

test('only a fully verified version dispatch reports a commit status on its own SHA', () => {
  const { verify, 'report-version': report } = checks.jobs
  assert.deepEqual(verify.permissions, {})
  assert.equal(verify.outputs.version_branch, '$' + '{{ steps.branch.outputs.version_branch }}')
  const branch = verify.steps[1]
  assert.equal(branch.id, 'branch')
  assert.equal(
    branch.if,
    "github.repository == 'CaffreySun/trees-agent' && github.event_name == 'workflow_dispatch'",
  )
  assert.deepEqual(branch.run.trim().split('\n'), [
    'if [[ "$GITHUB_REF" =~ ^refs/heads/release-checks/[0-9]+-[0-9]+$ ]]; then',
    '  echo \'version_branch=true\' >> "$GITHUB_OUTPUT"',
    'fi',
  ])
  assert.deepEqual(report.needs, ['suite', 'verify'])
  assert.equal(
    report.if,
    "github.run_attempt == 1 && needs.suite.result == 'success' && needs.verify.result == 'success' && needs.verify.outputs.version_branch == 'true'",
  )
  assert.deepEqual(report.permissions, { statuses: 'write' })
  assert.equal(report.steps.length, 1)
  const [step] = report.steps
  assert.equal(step.uses, undefined)
  assert.equal(step.if, undefined)
  assert.equal(step['continue-on-error'], undefined)
  assert.equal(report['continue-on-error'], undefined)
  assert.deepEqual(step.env, { GH_TOKEN: '$' + '{{ github.token }}' })
  assert(step.run.startsWith('gh api --method POST "repos/$GITHUB_REPOSITORY/statuses/$GITHUB_SHA"'))
  assert(step.run.includes('-f context=verify -f state=success'))
  assert(
    step.run.includes(
      '-f target_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT"',
    ),
  )
  assert(!step.run.includes('${{'))
})

test('the actual web runner rejects missing, empty, skipped, todo and failed settings files', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'trees-gate-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }))
  mkdirSync(join(cwd, 'test/web'), { recursive: true })
  mkdirSync(join(cwd, 'scripts/release'), { recursive: true })
  for (const file of ['scripts/test.mjs', 'scripts/release/require-settings.mjs'])
    copyFileSync(file, join(cwd, file))
  writeFileSync(join(cwd, 'package.json'), '{"type":"module"}')
  const prefix = "import {test} from 'node:test'\n"
  const pass = ['entry', 'catalog', 'matrix', 'sources', 'grant', 'late', 'context']
    .map((id) => "test('[settings:" + id + '] ' + id + " case', () => {})\n")
    .join('')
  writeFileSync(join(cwd, 'test/web/other.test.ts'), prefix + pass)
  const file = join(cwd, 'test/web/settings-scope.test.ts')
  const args = scripts['test:web:required'].split(' -- ')[1].split(' ')
  const output = join(cwd, 'output')
  const env = { ...process.env, GITHUB_OUTPUT: output }
  delete env.NODE_TEST_CONTEXT
  for (const [source, ok] of [
    [undefined, false],
    ['', false],
    ["import './other.test.ts'", false],
    [prefix + pass.replace('[settings:context] context case', 'unrelated'), false],
    [prefix + pass.replace('[settings:grant]', '[settings:entry]'), false],
    [prefix + pass + "test('[settings:entry] different title', () => {})", false],
    [prefix + pass.replace('[settings:catalog] ', '[settings:catalog]'), false],
    [prefix + pass.replace(/\[settings:\w+\] \w+ case/g, 'duplicate'), false],
    [prefix + "test.skip('skip', () => {})", false],
    [prefix + pass + "test('partial', t => t.skip())", false],
    [prefix + pass + "test.todo('later')", false],
    [prefix + pass + "test('failure', () => {throw Error()})", false],
    [prefix + pass, true],
    [prefix + pass + "test('[settings:future] 新增场景', () => {})", true],
  ]) {
    if (source !== undefined) writeFileSync(file, source)
    writeFileSync(output, '')
    const runner = spawnSync(process.execPath, ['scripts/test.mjs', 'web', ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 15000,
    })
    assert.ifError(runner.error)
    assert.equal(runner.status, ok ? 0 : 1, runner.stderr)
    assert.match(runner.stderr, /test\/web\/settings-scope\.test\.ts/)
    assert.equal(read(output), ok ? 'scope=passed\n' : '')
  }
})

test('rehearsal dispatches the same gate, removes the leased branch and cannot publish', () => {
  const { checks: source, candidate, publish, release: record } = release.jobs
  assert.equal(release.on.workflow_dispatch.inputs.dry_run.default, true)
  assert.equal(source.uses, './.github/workflows/checks.yml')
  assert.deepEqual(source.permissions, { contents: 'read', statuses: 'write' })
  assert.equal(source.steps, undefined)
  assert.ok(candidate && publish.needs.includes('candidate'), 'Missing version check before npm publish')
  assert.deepEqual(candidate.needs, ['checks', 'install'])
  assert.equal(candidate.if, source.if)
  assert.match(
    candidate.if,
    /github.ref == 'refs\/heads\/main' && github.repository == 'CaffreySun\/trees-agent'/,
  )
  assert.equal(candidate.permissions.actions, 'write')
  assert.equal(candidate.permissions.contents, 'write')
  assert.equal(candidate.steps[0].with.ref, '$' + '{{ github.sha }}')
  const commands = (job) => job.steps.filter((step) => step.run)
  const [commit, push, dispatch, prove, removeProof, cleanup, confirm] = commands(candidate)
  assert.equal(commit.run, 'node scripts/release/candidate.mjs prepare')
  assert.equal(push.run, 'node scripts/release/proof.mjs open')
  assert.equal(dispatch.run, 'node scripts/release/check-run.mjs dispatch')
  assert.equal(prove.run, 'node scripts/release/proof.mjs prove')
  assert.equal(prove.id, 'proof')
  assert.equal(prove.env.CHECKED_SHA, dispatch.env.CHECKED_SHA)
  assert.equal(prove.env.CHECKED_SHA, '$' + '{{ steps.commit.outputs.sha }}')
  assert.equal(candidate.outputs.sha, '$' + '{{ steps.proof.outputs.proven }}')
  assert.equal(confirm.env.CHECKED_SHA, candidate.outputs.sha)
  assert.equal(candidate.outputs.status, '$' + '{{ steps.check.outputs.status }}')
  assert.equal(confirm.env.CHECK_STATUS, candidate.outputs.status)
  assert.equal(removeProof.if, 'always() && steps.proof.outputs.created')
  assert.equal(
    removeProof.env.SHA,
    '$' + '{{ steps.proof.outputs.advanced || steps.proof.outputs.created }}',
  )
  assert.match(
    removeProof.run,
    /--force-with-lease="refs\/heads\/\$PROOF:\$SHA" origin ":refs\/heads\/\$PROOF"/,
  )
  assert.equal(cleanup.if, 'always() && steps.push.outputs.created')
  assert.equal(cleanup.env.SHA, '$' + '{{ steps.push.outputs.created }}')
  assert.match(
    cleanup.run,
    /--force-with-lease="refs\/heads\/\$BRANCH:\$SHA" origin ":refs\/heads\/\$BRANCH"/,
  )
  assert.equal(confirm.run, 'node scripts/release/check-run.mjs confirm')
  assert.equal(commands(candidate).length, 7)
  for (const step of [commit, push, dispatch, prove, confirm]) {
    assert.equal(step.if, undefined)
    assert.equal(step['continue-on-error'], undefined)
  }
  assert.deepEqual(publish.needs, ['checks', 'install', 'candidate'])
  assert.equal(publish.if, '$' + "{{ !inputs.dry_run && github.ref == 'refs/heads/main' }}")
  assert.equal(publish.permissions['id-token'], 'write')
  assert.equal(publish.permissions.contents, 'read')
  assert.deepEqual(release.jobs['verify-public'].needs, ['checks', 'publish'])
  assert.deepEqual(record.needs, ['checks', 'candidate', 'verify-public'])
  assert.equal(record.permissions.contents, 'write')
  for (const job of [publish, record]) {
    const [verify, change] = commands(job)
    assert.equal(verify.run, confirm.run)
    assert.equal(verify.if, undefined)
    assert.equal(verify['continue-on-error'], undefined)
    assert.equal((job.env ?? verify.env).CHECKED_SHA, '$' + '{{ needs.candidate.outputs.sha }}')
    assert.equal((job.env ?? verify.env).CHECK_RUN, '$' + '{{ needs.candidate.outputs.run }}')
    assert.equal((job.env ?? verify.env).CHECK_STATUS, '$' + '{{ needs.candidate.outputs.status }}')
    assert.match(change.run, job === publish ? /npm publish \.\/package.tgz/ : /candidate\.mjs record/)
  }
  for (const job of Object.values(release.jobs)) {
    if (job !== source) assert.notEqual(job.permissions?.statuses, 'write')
    if ([candidate, publish, record].includes(job)) assert.equal(job.permissions.statuses, 'read')
    if (job !== publish) assert.equal(job.permissions?.['id-token'], undefined)
    if (job !== candidate && job !== record) assert.notEqual(job.permissions?.contents, 'write')
  }
})
