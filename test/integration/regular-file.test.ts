import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { workspaceTools } from '../../src/sdk/workspace-tools.ts'

test('创建新文件时写入失败会清理不完整的文件，重试仍能独占创建', async (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), 'trees-create-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const branch = workspaceTools(root, { allowShell: false }).forBranch('a')
  const input = { path: 'new.txt', content: '完整内容' }
  const original = fs.writeFileSync
  try {
    t.mock.method(fs, 'writeFileSync', (fd: number) => {
      original(fd, '部')
      throw new Error('simulated EIO')
    })
    syncBuiltinESMExports()
    await assert.rejects(branch.write.execute('create', input), /EIO/)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  assert.deepEqual(fs.readdirSync(root), [])
  await branch.write.execute('retry', input)
  assert.equal(fs.readFileSync(join(root, input.path), 'utf8'), input.content)
})

// Inject faults in this test process only. Restore the ESM bindings before
// reading back the original and retrying the operation.
for (const action of ['write', 'edit']) {
  for (const failure of ['partial', 'flush', 'rename', 'external']) {
    test(`${action} 覆盖写入期间发生 ${failure}，保留完整原件或外部新版本`, async (t) => {
      const root = fs.mkdtempSync(join(tmpdir(), 'trees-file-'))
      t.after(() => fs.rmSync(root, { recursive: true, force: true }))
      const path = 'original.txt'
      const target = join(root, path)
      const initial = 'ABCDEFGHIJ'
      fs.writeFileSync(target, initial, { mode: 0o600 })
      const branch = workspaceTools(root, { allowShell: false }).forBranch('a')
      await branch.read.execute('read', { path })
      const write = () =>
        action === 'write'
          ? branch.write.execute('write', { path, content: 'xy' })
          : branch.edit.execute('edit', { path, edits: [{ oldText: initial, newText: 'xy' }] })
      const fault = () => {
        throw Object.assign(new Error('simulated EIO'), { code: 'EIO' })
      }
      const original = fs.writeFileSync
      try {
        if (failure === 'partial')
          t.mock.method(fs, 'writeFileSync', (fd: number) => {
            original(fd, 'x')
            fault()
          })
        else if (failure === 'flush') t.mock.method(fs, 'fsyncSync', fault)
        else if (failure === 'rename') t.mock.method(fs, 'renameSync', fault)
        else
          t.mock.method(fs, 'writeFileSync', (fd: number, data: string) => {
            original(fd, data)
            original(target, '来自别处')
          })
        syncBuiltinESMExports()
        await assert.rejects(write(), failure === 'external' ? /file_changed/ : /EIO/)
      } finally {
        t.mock.restoreAll()
        syncBuiltinESMExports()
      }
      assert.equal(fs.readFileSync(target, 'utf8'), failure === 'external' ? '来自别处' : initial)
      assert.deepEqual(fs.readdirSync(root), [path])
      if (failure === 'external') return
      await write()
      assert.equal(fs.readFileSync(target, 'utf8'), 'xy')
      if (process.platform !== 'win32') assert.equal(fs.statSync(target).mode & 0o777, 0o600)
      assert.deepEqual(fs.readdirSync(root), [path])
    })
  }
}
