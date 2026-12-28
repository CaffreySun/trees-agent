import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const repository = 'CaffreySun/trees-agent'
const api = 'https://api.github.com/repos/' + repository
const workflow = '.github/workflows/checks.yml'

export const ruleId = 30709248

export async function checkProtection(proof, get = request) {
  assert(/^release-proof\/\d+-\d+$/.test(proof), 'Unexpected proof branch')
  for (const branch of ['main', proof]) {
    // This endpoint returns only active rules and works before a branch exists.
    const rules = await get('/rules/branches/' + encodeURIComponent(branch))
    const rule = rules.find((r) => r.ruleset_id === ruleId && r.type === 'required_status_checks')
    const config = rule?.parameters
    assert(
      config?.strict_required_status_checks_policy === true &&
        config.do_not_enforce_on_create === false &&
        config.required_status_checks.some((s) => s.context === 'verify' && s.integration_id === 15368),
      'Missing strict GitHub Actions verify rule ' + ruleId + ' on ' + branch,
    )
  }
}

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
export async function checkRun({ sha, branch, runId, expectedStatus }, get = request, wait = delay) {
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
    for (const name of ['suite', 'verify-version', 'report-version']) {
      const matches = jobs.filter((job) => job.name === name)
      assert(
        matches.length === 1 && matches[0].run_id === runId && matches[0].head_sha === sha,
        'Missing or ambiguous ' + name + ' job',
      )
      success(matches[0], name)
    }
    const verify = jobs.find((job) => job.name === 'verify-version')
    const checks = await get('/commits/' + sha + '/check-runs?check_name=verify-version&filter=latest')
    const [check] = checks.check_runs
    assert(
      checks.total_count === 1 &&
        check?.name === 'verify-version' &&
        check.head_sha === sha &&
        check.app?.id === 15368 &&
        check.app.slug === 'github-actions' &&
        run.check_suite_id &&
        check.check_suite?.id === run.check_suite_id &&
        Number.isSafeInteger(check.id) &&
        verify.check_run_url === api + '/check-runs/' + check.id,
      'Missing, ambiguous or unrelated GitHub Actions verify-version check',
    )
    success(check, 'Version check')
    // Newest first, including later failures. Never search past a bad status
    // for an older success or use a dispatch job as the required status.
    const statuses = await get('/commits/' + sha + '/statuses?per_page=100')
    const status = statuses.find((s) => s.context.toLowerCase() === 'verify')
    assert(
      status?.context === 'verify' &&
        status.state === 'success' &&
        status.creator?.login === 'github-actions[bot]' &&
        status.creator.id === 41898282 &&
        status.target_url === 'https://github.com/' + repository + path + '/attempts/1' &&
        Number.isSafeInteger(status.id) &&
        status.id > 0,
      'Missing or unrelated verify commit status',
    )
    if (!dispatch) assert.equal(status.id, expectedStatus, 'The verified status has changed')
    return { runId, checkId: check.id, statusId: status.id }
  }
}

if (import.meta.main) {
  const {
    GITHUB_REPOSITORY,
    CHECKED_SHA: sha,
    BRANCH: branch,
    CHECK_RUN,
    CHECK_STATUS,
    GITHUB_OUTPUT,
    GITHUB_STEP_SUMMARY,
    GITHUB_SHA,
    COMMIT_TIME,
  } = process.env
  const dispatch = process.argv[2] === 'dispatch'
  assert.equal(GITHUB_REPOSITORY, repository)
  assert(dispatch || process.argv[2] === 'confirm')
  const { runId, checkId, statusId } = await checkRun({
    sha,
    branch,
    runId: dispatch ? undefined : Number(CHECK_RUN),
    expectedStatus: Number(CHECK_STATUS),
  })
  if (dispatch) {
    appendFileSync(GITHUB_OUTPUT, 'run=' + runId + '\nstatus=' + statusId + '\n')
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
          '/attempts/1) · verify-version check ' +
          checkId +
          ' · verify status ' +
          statusId,
        '',
      ].join('\n'),
    )
  } else await checkProtection(branch.replace('release-checks/', 'release-proof/'))
}
