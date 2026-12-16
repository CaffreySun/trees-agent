import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

export function timeoutProject(t: TestContext, mode: 'manual' | 'agent') {
  const home = execFileSync(process.execPath, ['docs/verification/lab/task.mjs', '--prepare'], {
    env: { TMPDIR: process.env.TMPDIR },
    encoding: 'utf8',
  }).trim()
  const workspace = join(home, mode)
  const baseline: Record<string, string> = JSON.parse(
    readFileSync(join(home, 'baseline.json'), 'utf8'),
  ).sha256
  t.after(() => rmSync(home, { recursive: true, force: true }))
  function changed() {
    assert.deepEqual(readdirSync(workspace).sort(), Object.keys(baseline).sort())
    return Object.keys(baseline).filter(
      (f) =>
        createHash('sha256')
          .update(readFileSync(join(workspace, f)))
          .digest('hex') !== baseline[f],
    )
  }
  function validatePolicy() {
    const source = readFileSync(join(workspace, 'policy.mjs'), 'utf8')
    assert.match(
      source,
      /^\s*export\s+const\s+timeoutMs\s*=\s*\d+\s*;?\s*export\s+const\s+retryLimit\s*=\s*\d+\s*;?\s*$/,
    )
    assert.ok(changed().every((name) => name === 'policy.mjs'))
  }
  function checked() {
    validatePolicy()
    assert.deepEqual(changed(), ['policy.mjs'])
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'client.test.mjs'], {
      cwd: workspace,
      encoding: 'utf8',
      timeout: 10000,
      env: {},
    })
    assert.equal(result.status, 0, result.stdout)
    assert.match(result.stdout, /# pass 5\b/)
    assert.match(result.stdout, /# fail 0\b/)
  }
  return { workspace, baseline, changed, validatePolicy, checked }
}
export const goal = '排查请求超时，先分工，等我明确允许再修改文件。按项目约定修好，说明判断依据并复测。'
export const command = 'node --test client.test.mjs'
