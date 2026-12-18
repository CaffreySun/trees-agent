import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

const project = resolve('empty-project')
mkdirSync(project, { recursive: true })
const cli = resolve(
  'prefix',
  process.platform === 'win32' ? '' : 'lib',
  'node_modules/trees-agent/dist/bin/trees-agent.js',
)
const service = spawn(
  process.execPath,
  [cli, project, '--read-only', '--single-workspace', '--port', '0'],
  {
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 30000,
  },
)
const exit = once(service, 'close')
try {
  let url
  for await (const line of createInterface({ input: service.stdout })) {
    if (line.startsWith('http://127.0.0.1:')) {
      url = new URL(line)
      break
    }
  }
  assert(url, 'Missing workbench URL')
  for (const path of ['/', '/app.js', '/app.css', '/icon.svg']) {
    const response = await fetch(url.origin + path, { signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200, path)
    assert((await response.text()).length > 0)
  }
  console.log('Read-only workbench served all four assets')
} finally {
  service.kill('SIGINT')
  await exit
}
if (process.platform !== 'win32') assert.equal(service.exitCode, 0)
