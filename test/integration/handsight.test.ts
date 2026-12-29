import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

test('Handsight 回执后宿主立即退出，服务保存最后一条记忆并释放占用', async (t) => {
  if (!process.env.TREES_HANDSIGHT_TEST_ENTRY)
    return t.skip('指定 TREES_HANDSIGHT_TEST_ENTRY 可验证真实 Handsight 服务')
  const home = mkdtempSync(join(tmpdir(), 'trees-memory-'))
  const db = join(home, '.hindsight', 'hindsight.db')
  const lock = join(home, '.hindsight', 'hindsight.lock')
  const plugin = new URL('../../examples/plugins/handsight/service.mjs', import.meta.url)
  // Terminate our disposable host as soon as the plugin receives the service
  // reply. A normal shutdown or a delayed check would hide a lost final write.
  const host = spawn(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import { resolveEntry, start } from ${JSON.stringify(plugin.href)}
    const entry=resolveEntry(process.env.TREES_HANDSIGHT_TEST_ENTRY)
    const signal=AbortSignal.timeout(15000)
    const server=await start(entry,process.cwd(),'qa',signal,()=>{})
    const row=await server.add('decision','before interruption',signal)
    console.log(row.id)
  `,
    ],
    { cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const exited = once(host, 'close')
  t.after(async () => {
    if (host.exitCode === null && !host.signalCode) host.kill()
    await exited
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const reply = await Promise.race([
    once(host.stdout, 'data').then(([chunk]) => String(chunk).trim()),
    exited.then(() => undefined),
  ])
  assert.equal(reply, '1')
  const { pid } = JSON.parse(readFileSync(lock, 'utf8'))
  assert.ok(Number.isSafeInteger(pid) && pid > 0)
  host.kill('SIGKILL')
  await exited
  await t.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }), {
    timeout: 6000,
    interval: 30,
  })
  assert.equal(existsSync(lock), false)
  assert.equal(existsSync(db), true)
  const store = new DatabaseSync(db, { readOnly: true })
  try {
    assert.equal(
      store.prepare("SELECT content FROM memories WHERE project = 'qa' AND id = 1").get()?.content,
      'before interruption',
    )
  } finally {
    store.close()
  }
})
