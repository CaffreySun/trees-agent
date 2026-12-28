import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkRun } from '../../scripts/release/check-run.mjs'

const sha = '1'.repeat(40)
const branch = 'release-checks/100-2'
const runId = 123
const repository = 'CaffreySun/trees-agent'
const runPath = '/actions/runs/123'
const dispatch = '/actions/workflows/checks.yml/dispatches'
const jobs = runPath + '/attempts/1/jobs'
const checks = '/commits/' + sha + '/check-runs?check_name=verify-version&filter=latest'
const statuses = '/commits/' + sha + '/statuses?per_page=100'

function fixture() {
  const success = { status: 'completed', conclusion: 'success', head_sha: sha }
  const run = {
    ...success,
    id: runId,
    run_attempt: 1,
    head_branch: branch,
    event: 'workflow_dispatch',
    repository: { full_name: repository },
    path: '.github/workflows/checks.yml',
    check_suite_id: 9,
  }
  const suite = { ...success, name: 'suite', run_id: runId }
  const report = { ...suite, name: 'report-version' }
  const job = {
    ...suite,
    name: 'verify-version',
    check_run_url: 'https://api.github.com/repos/' + repository + '/check-runs/456',
  }
  const check = {
    ...success,
    name: 'verify-version',
    app: { id: 15368, slug: 'github-actions' },
    check_suite: { id: 9 },
    id: 456,
  }
  const status = {
    id: 789,
    context: 'verify',
    state: 'success',
    creator: { login: 'github-actions[bot]', id: 41898282 },
    target_url: 'https://github.com/' + repository + runPath + '/attempts/1',
  }
  const responses = {
    [dispatch]: { workflow_run_id: runId },
    [runPath]: run,
    [jobs]: { jobs: [suite, job, report] },
    [checks]: { total_count: 1, check_runs: [check] },
    [statuses]: [status],
  }
  return { responses, run, suite, job, report, check, status }
}

test('dispatch binds the version job and required status to its own SHA and attempt', async () => {
  const { responses, run } = fixture()
  const calls = []
  const api = (path, body) => {
    calls.push([path, body])
    if (calls.length === 2) return { ...run, status: 'queued', conclusion: null }
    return responses[path]
  }
  const waits = []
  const proof = await checkRun({ sha, branch }, api, (n) => waits.push(n))
  assert.deepEqual(proof, { runId, checkId: 456, statusId: 789 })
  assert.deepEqual(waits, [10000])
  assert.deepEqual(
    calls,
    [[dispatch, { ref: branch }], [runPath], [runPath], [jobs], [checks], [statuses]].map(
      ([path, body]) => [path, body],
    ),
  )
  calls.length = 0
  const confirm = await checkRun({ sha, branch, runId, expectedStatus: proof.statusId }, (path) => {
    calls.push(path)
    return responses[path]
  })
  assert.deepEqual(confirm, proof)
  assert.deepEqual(calls, [runPath, jobs, checks, statuses])
  await assert.rejects(
    checkRun({ sha, branch, runId, expectedStatus: 1 }, (path) => responses[path]),
    /status has changed/,
  )
})

test('reject wrong SHA, origin, attempt, job, check, skipped work and stale success', async () => {
  const { suite, job, check, status } = fixture()
  for (const [target, changes] of [
    ['run', { head_sha: '2'.repeat(40) }],
    ['run', { id: 1 }],
    ['run', { run_attempt: 2 }],
    ['run', { head_branch: 'main' }],
    ['run', { event: 'push' }],
    ['run', { repository: { full_name: 'other/trees-agent' } }],
    ['run', { path: '.github/workflows/other.yml' }],
    ['run', { conclusion: 'cancelled' }],
    ['suite', { conclusion: 'skipped' }],
    ['job', { status: 'in_progress' }],
    ['job', { run_id: 1 }],
    ['job', { check_run_url: 'other' }],
    ['job', { name: 'verify' }],
    ['report', { conclusion: 'skipped' }],
    ['report', { conclusion: 'failure' }],
    ['report', { head_sha: '2'.repeat(40) }],
    ['responses', { [jobs]: { jobs: [suite, job] } }],
    ['responses', { [jobs]: { jobs: [] } }],
    ['responses', { [jobs]: { jobs: [suite, job, job] } }],
    ['responses', { [checks]: { total_count: 0, check_runs: [] } }],
    ['responses', { [checks]: { total_count: 2, check_runs: [check, check] } }],
    ['check', { name: 'other' }],
    ['check', { head_sha: '2'.repeat(40) }],
    ['check', { app: { id: 1, slug: 'github-actions' } }],
    ['check', { app: { id: 15368, slug: 'other' } }],
    ['check', { check_suite: { id: 10 } }],
    ['check', { conclusion: 'neutral' }],
    ['check', { conclusion: 'skipped' }],
    ['check', { conclusion: 'failure' }],
    ['responses', { [statuses]: [] }],
    ['responses', { [statuses]: [{ ...status, state: 'failure' }, status] }],
    ['status', { context: 'other' }],
    ['status', { state: 'pending' }],
    ['status', { creator: { id: 1, login: 'github-actions[bot]' } }],
    ['status', { creator: { id: 41898282, login: 'other' } }],
    ['status', { target_url: status.target_url.replace('attempts/1', 'attempts/2') }],
    ['status', { target_url: status.target_url.replace('runs/123', 'runs/456') }],
  ]) {
    const data = fixture()
    Object.assign(data[target], changes)
    await assert.rejects(
      checkRun({ sha, branch, runId, expectedStatus: status.id }, (path) => data.responses[path]),
      /Unexpected|did not succeed|Missing/,
      target + ' ' + JSON.stringify(changes),
    )
  }
})

test('a missing dispatch ID, API error or expired wait never authorizes publishing', async () => {
  await assert.rejects(
    checkRun({ sha, branch }, () => ({})),
    /Missing Actions run ID/,
  )
  await assert.rejects(
    checkRun({ sha, branch, runId }, () => {
      throw Error('offline')
    }),
    /offline/,
  )
  const { responses, run } = fixture()
  run.status = 'in_progress'
  let waits = 0
  await assert.rejects(
    checkRun(
      { sha, branch },
      (path) => responses[path],
      () => waits++,
    ),
    /did not succeed/,
  )
  assert.equal(waits, 120)
})
