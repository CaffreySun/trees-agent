import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

test('only retry a missing registry version, with a finite budget', {
  skip: process.platform === 'win32',
}, (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'trees-registry-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const install = resolve('scripts/release/install.sh')
  writeFileSync(join(cwd, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFileSync(
    join(cwd, 'npm'),
    `#!/bin/sh
echo "$*" >> calls
if [ "$(wc -l < calls)" -le "$STALE" ]; then
  echo "npm error code ETARGET" >&2
  exit 1
fi
echo "npm error code EINTEGRITY" >&2
exit 9
`,
    { mode: 0o755 },
  )
  function run(stale) {
    writeFileSync(join(cwd, 'calls'), '')
    const res = spawnSync('bash', [install, 'public'], {
      cwd,
      encoding: 'utf8',
      timeout: 5000,
      env: { PATH: cwd + ':' + process.env.PATH, VERSION: '0.4.13-preview.2', STALE: String(stale) },
    })
    const calls = readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n')
    for (const cmd of calls) assert.match(cmd, /^install .*trees-agent@0\.4\.13-preview\.2$/)
    return [res.status, calls.length]
  }
  assert.deepEqual(run(0), [9, 1])
  assert.deepEqual(run(2), [9, 3])
  assert.deepEqual(run(100), [1, 21])
})
