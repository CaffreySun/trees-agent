import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'

const group = process.argv[2]
const files = globSync('test/' + group + '/**/*.test.ts').sort()
if (files.length === 0) throw Error('No tests in ' + group)
const args = group === 'business' ? ['--import', './scripts/isolate.mjs'] : []
const control =
  group === 'model' || group === 'live-web'
    ? ['--test-timeout=720000', '--test-concurrency=1']
    : ['--test-timeout=30000']
// Simultaneous Chrome launches can race macOS's code-signing clone.
// Keep multi-window scenarios intact, but launch one test file at a time.
if (
  group === 'web' &&
  process.platform === 'darwin' &&
  !process.argv.some((arg) => arg.startsWith('--test-concurrency'))
)
  control.push('--test-concurrency=1')
const result = spawnSync(
  process.execPath,
  [...args, '--test', ...control, ...process.argv.slice(3), ...files],
  { stdio: 'inherit' },
)
if (result.error) throw result.error
process.exitCode = result.status ?? 1
