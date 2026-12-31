import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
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

for (const action of ['write', 'edit']) {
  test(`${action} 覆盖文件保留访问控制、扩展属性和基本权限`, async (t) => {
    if (!['darwin', 'linux'].includes(process.platform)) return t.skip()
    const root = fs.mkdtempSync(join(tmpdir(), 'trees-attributes-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const path = '-p 有空格.txt'
    const target = join(root, path)
    fs.writeFileSync(target, 'initial contents')
    fs.chmodSync(target, 0o754)
    const mac = process.platform === 'darwin'
    if (mac) {
      execFileSync('/bin/chmod', ['+a', 'everyone deny execute', target])
      execFileSync('/usr/bin/xattr', ['-w', 'com.example.trees', 'tag', target])
    } else {
      if (!fs.existsSync('/usr/bin/python3')) return t.skip('需要 Python 读取 Linux 文件扩展属性')
      execFileSync('/usr/bin/python3', [
        '-c',
        'import os,sys;os.setxattr(sys.argv[1],"user.trees",b"tag")',
        target,
      ])
    }
    const attributes = () =>
      mac
        ? [
            execFileSync('/bin/ls', ['-le', target], { encoding: 'utf8' }).split('\n').slice(1),
            execFileSync('/usr/bin/xattr', ['-p', 'com.example.trees', target], { encoding: 'utf8' }),
          ]
        : execFileSync(
            '/usr/bin/python3',
            ['-c', 'import os,sys;print(os.getxattr(sys.argv[1],"user.trees"))', target],
            { encoding: 'utf8' },
          )
    const before = attributes()
    if (mac) assert.match(JSON.stringify(before), /deny execute/)
    const branch = workspaceTools(root, { allowShell: false }).forBranch('a')
    if (action === 'write') await branch.write.execute('write', { path, content: 'xy' })
    else {
      await branch.read.execute('read', { path })
      await branch.edit.execute('edit', {
        path,
        edits: [{ oldText: 'initial contents', newText: 'xy' }],
      })
    }
    assert.equal(fs.readFileSync(target, 'utf8'), 'xy')
    assert.equal(fs.statSync(target).mode & 0o777, 0o754)
    assert.deepEqual(attributes(), before)
    assert.deepEqual(fs.readdirSync(root), [path])
  })

  // Only macOS needs to truncate the staging copy before writing.
  const failures = ['partial', 'flush', 'rename', 'external']
  if (process.platform === 'darwin') failures.push('truncate')
  for (const failure of failures) {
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
        else if (failure === 'truncate') t.mock.method(fs, 'ftruncateSync', fault)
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

test('复制文件属性失败或报告警告时放弃覆盖，原件完整且没有遗留文件', async (t) => {
  if (!['darwin', 'linux'].includes(process.platform)) return t.skip()
  const root = fs.mkdtempSync(join(tmpdir(), 'trees-attributes-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const path = 'source.txt'
  const target = join(root, path)
  fs.writeFileSync(target, 'original')
  const branch = workspaceTools(root, { allowShell: false }).forBranch('a')
  await branch.read.execute('read', { path })
  for (const result of [
    { status: 1, stderr: Buffer.alloc(0) },
    { status: 0, stderr: Buffer.from('warning') },
  ]) {
    try {
      t.mock.method(childProcess, 'spawnSync', () => result)
      syncBuiltinESMExports()
      await assert.rejects(branch.write.execute('write', { path, content: 'xy' }), /file_attributes/)
    } finally {
      t.mock.restoreAll()
      syncBuiltinESMExports()
    }
    assert.equal(fs.readFileSync(target, 'utf8'), 'original')
    assert.deepEqual(fs.readdirSync(root), [path])
  }
})
