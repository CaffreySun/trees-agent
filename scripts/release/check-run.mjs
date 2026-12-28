import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const repository = 'CaffreySun/trees-agent'
const api = 'https://api.github.com/repos/' + repository
const workflow = '.github/workflows/checks.yml'

async function request(path, body) {
  const response = await fetch(api + path, {
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
    headers: {
      Authorization: 'Bearer ' + process.env.GH_TOKEN,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2026-03-10',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw Error('GitHub API ' + path + ' failed: ' + response.status)
  return response.json()
}

function success(item, name) {
  assert(item?.status === 'completed' && item.conclusion === 'success', name + ' did not succeed')
}

// The dispatch response identifies one run. Never accept an earlier green run
// for this branch, an unrelated workflow or a different attempt of this run.
export async function checkRun({ sha, branch, runId }, get = request, wait = delay) {
  assert(/^[a-f0-9]{40}$/.test(sha) && /^release-checks\/\d+-\d+$/.test(branch))
  const dispatch = runId === undefined
  if (dispatch) {
    const result = await get('/actions/workflows/checks.yml/dispatches', { ref: branch })
    runId = result.workflow_run_id
  }
  assert(Number.isSafeInteger(runId) && runId > 0, 'Missing Actions run ID')
  const path = '/actions/runs/' + runId
  if (import.meta.main) console.log('Verifying', sha, 'https://github.com/' + repository + path)
  for (let remaining = dispatch ? 120 : 0; ; remaining--) {
    const run = await get(path)
    assert(
      run.id === runId &&
        run.run_attempt === 1 &&
        run.event === 'workflow_dispatch' &&
        run.repository?.full_name === repository &&
        run.path === workflow &&
        run.head_sha === sha &&
        run.head_branch === branch,
      'Unexpected workflow, attempt or candidate',
    )
    if (run.status !== 'completed' && remaining > 0) {
      await wait(10000)
      continue
    }
    success(run, 'Workflow')
    const { jobs } = await get(path + '/attempts/1/jobs')
    for (const name of ['suite', 'verify']) {
      const matches = jobs.filter((job) => job.name === name)
      assert(
        matches.length === 1 && matches[0].run_id === runId && matches[0].head_sha === sha,
        'Missing or ambiguous ' + name + ' job',
      )
      success(matches[0], name)
    }
    const verify = jobs.find((job) => job.name === 'verify')
    const checks = await get('/commits/' + sha + '/check-runs?check_name=verify&filter=latest')
    const [check] = checks.check_runs
    assert(
      checks.total_count === 1 &&
        check?.name === 'verify' &&
        check.head_sha === sha &&
        check.app?.id === 15368 &&
        check.app.slug === 'github-actions' &&
        run.check_suite_id &&
        check.check_suite?.id === run.check_suite_id &&
        Number.isSafeInteger(check.id) &&
        verify.check_run_url === api + '/check-runs/' + check.id,
      'Missing, ambiguous or unrelated GitHub Actions verify check',
    )
    success(check, 'Required verify check')
    return { runId, checkId: check.id }
  }
}

if (import.meta.main) {
  const {
    GITHUB_REPOSITORY,
    CHECKED_SHA: sha,
    BRANCH: branch,
    CHECK_RUN,
    GITHUB_OUTPUT,
    GITHUB_STEP_SUMMARY,
    GITHUB_SHA,
    COMMIT_TIME,
  } = process.env
  const dispatch = process.argv[2] === 'dispatch'
  assert.equal(GITHUB_REPOSITORY, repository)
  assert(dispatch || process.argv[2] === 'confirm')
  const { runId, checkId } = await checkRun({
    sha,
    branch,
    runId: dispatch ? undefined : Number(CHECK_RUN),
  })
  if (dispatch) {
    appendFileSync(GITHUB_OUTPUT, 'run=' + runId + '\n')
    appendFileSync(
      GITHUB_STEP_SUMMARY,
      [
        '### Verified version commit · 版本提交检查通过',
        '',
        'Parent ' + GITHUB_SHA + ' → ' + sha + ' (' + COMMIT_TIME + ')',
        '',
        branch +
          ' · [Run ' +
          runId +
          ', attempt 1](https://github.com/' +
          repository +
          '/actions/runs/' +
          runId +
          '/attempts/1) · GitHub Actions verify #' +
          checkId,
        '',
      ].join('\n'),
    )
  }
}
