import assert from 'node:assert/strict'
import { test } from 'node:test'
import { approvalQueue, permission } from '../../src/policy/project-access.ts'

test('网页只在新项目明确受信时给予完整权限，切换保留原授权且不能越过终端锁', () => {
  assert.equal(permission('web', undefined, 'trusted'), 'trusted')
  assert.equal(permission('web', 'trusted'), 'trusted')
  assert.equal(permission('web', 'trusted', 'write'), 'write')
  assert.throws(() => permission('web', 'locked', 'trusted'), /terminal_required/)
  assert.equal(permission('terminal'), 'read')
  assert.equal(permission('terminal', 'write'), 'write')
  assert.equal(permission('terminal', 'shell', 'locked'), 'locked')
  assert.equal(permission('terminal', 'locked', 'write'), 'write')
  assert.equal(permission('web', 'shell', 'read'), 'read')
  assert.equal(permission('web', 'locked', 'read'), 'locked')
  for (const mode of ['shell', 'locked'] as const)
    assert.throws(() => permission('web', 'read', mode), /terminal_required/)
  assert.throws(() => permission('web', 'locked', 'write'), /terminal_required/)
  assert.equal(permission('web', 'read', 'write'), 'write')
})

test('审批逐项目逐条消费，取消、重复决定、关闭和超时都不能再放行', async () => {
  let changes = 0
  const a = approvalQueue(() => {
      changes++
    }),
    b = approvalQueue(() => {})
  const command = { branch: 'main', command: 'echo ok' }
  const abort = new AbortController()
  const first = a.ask(command),
    second = a.ask(command, abort.signal)
  const [p, q] = a.list()
  assert.equal(p.command, command.command)
  assert.notEqual(p.id, q.id)
  assert.throws(() => b.decide(p.id, true), /stale_approval/)
  abort.abort()
  assert.equal(await second, false)
  assert.throws(() => a.decide(q.id, true), /stale_approval/)
  a.decide(p.id, true)
  assert.equal(await first, true)
  assert.throws(() => a.decide(p.id, true), /stale_approval/)
  assert.equal(changes, 4)
  const next = a.ask(command)
  a.close()
  assert.equal(await next, false)
  assert.equal(await a.ask(command), false)
  assert.equal(await approvalQueue(() => {}, 5).ask(command), false)
  assert.equal(await b.ask({ ...command, command: 'echo ok\u202e' }), false)
  assert.equal(await b.ask({ ...command, command: 'echo ok\rhidden' }), false)
  assert.equal(await b.ask({ ...command, command: 'a'.repeat(8193) }), false)
  assert.deepEqual(b.list(), [])
})
