import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { dataDirectory } from '../../src/sdk/configuration.ts'
import { createWorkspaceOpener } from '../../src/sdk/index.ts'
import { managedProjects, projectPath, recentProjects } from '../../src/server/projects.ts'
import { manage } from '../../src/server/workspaces.ts'
import { capture, fixture, frames, pauseStream } from '../support/completions.ts'

async function setup(t: TestContext, provider?: ReturnType<typeof capture>) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'trees-projects-')))
  const a = join(home, 'alpha'),
    b = join(home, 'beta'),
    c = join(b, 'nested'),
    alias = join(home, 'link'),
    data = join(home, '.trees')
  for (const dir of [a, b, c, data]) mkdirSync(dir)
  symlinkSync(b, alias)
  const recent = recentProjects(data, () => {})
  const open = createWorkspaceOpener({
    home,
    trusted: true,
    ...(provider ? { connections: [{ id: 'A', ...fixture }], fetch: provider.fetch } : {}),
  })
  const host = await managedProjects(open, projectPath(a), 'write', { recent })
  const spaces = await manage(host.initial.app, undefined, host)
  t.after(async () => {
    await spaces.close()
    rmSync(home, { recursive: true, force: true })
  })
  return { home, a, b, c, data, alias, spaces, recent }
}
test('运行中拒绝升级，降级立即撤销待批命令，重开不会自行继续队列', async (t) => {
  const response = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const command = 'echo no > should-never-exist'
  const provider = capture((_, index) => {
    if (!index) {
      started.resolve()
      return pauseStream(frames('working'), response.promise)
    }
    return frames('', [{ name: 'bash', args: { command } }])
  })
  const { a, b, spaces } = await setup(t, provider)
  const primary = (await spaces.list())[0]
  const old = await spaces.get(primary.id).app.sessions.create({ name: 'running' })
  await old.send({ to: old.initialBranchId, text: 'start' })
  await started.promise
  await assert.rejects(spaces.terminal(projectPath(a), 'shell'), /workspace_busy/)
  response.resolve()
  await old.idle()
  const second = await spaces.terminal(projectPath(b), 'shell')
  const current = await spaces.get(second.id).app.sessions.create({ name: 'pending' })
  const requested = Promise.withResolvers<void>()
  const off = spaces.subscribe(() => {
    if (spaces.get(second.id).project?.approvals.list().length) requested.resolve()
  })
  await current.send({ to: current.initialBranchId, text: 'review' })
  await requested.promise
  off()
  await current.send({ to: current.initialBranchId, text: 'queued' })
  const catalog = await spaces.desktop()
  assert.ok(!JSON.stringify(catalog).includes(command))
  const ref = catalog.spaces.find((space) => space.id === second.id)?.approvals?.[0]
  assert.ok(ref)
  const route = new URL('http://localhost/v1/approvals/' + ref)
  const get = (target: typeof second, grant?: string) =>
    spaces.request(target.id, grant, 'GET', route, undefined)
  await assert.rejects(get(primary, primary.grant), /stale_approval/)
  await assert.rejects(get(second, primary.grant), /stale_grant/)
  const review = (await get(second, second.grant)) as { command: string; id: string; sessionId: string }
  assert.equal(review.command, command)
  assert.equal(review.sessionId, current.id)
  assert.ok(!JSON.stringify(catalog).includes(review.id))
  const next = await spaces.terminal(projectPath(b), 'locked')
  const approve = (target: typeof second) =>
    spaces.request(target.id, target.grant, 'POST', new URL('http://localhost/v1/approvals'), {
      id: review.id,
      allow: true,
      confirmed: true,
    })
  await assert.rejects(approve(second), /stale_grant/)
  await assert.rejects(approve(next), /stale_approval/)
  const reopened = await spaces.get(next.id).app.sessions.open(current.id)
  await reopened.idle()
  assert.equal((await reopened.impact()).queued, 1)
  assert.equal(provider.packets.length, 2)
  assert.ok(!existsSync(join(b, 'should-never-exist')))
})
test('不区分大小写的卷不能用大小写变体重复打开项目或把数据目录藏在项目里', async (t) => {
  const { a, home, spaces } = await setup(t)
  const other = join(home, 'ALPHA')
  if (!existsSync(other)) {
    t.skip('当前卷区分大小写')
    return
  }
  assert.deepEqual(projectPath(other), projectPath(a))
  const actual = await spaces.terminal(projectPath(a), 'locked')
  assert.equal((await spaces.terminal(projectPath(other))).grant, actual.grant)
  assert.throws(() => dataDirectory(join(other, 'data'), a), /data_in_workspace/)
  assert.ok(!existsSync(join(a, 'data')))
})
test('项目按真实路径去重，独立授权，变更只使自己的旧请求失效', async (t) => {
  const { spaces, a, b, alias, c, home } = await setup(t)
  const first = (await spaces.list())[0]
  assert.equal(first.root, a)
  const [second, again] = await Promise.all([
    spaces.terminal(projectPath(b), 'locked'),
    spaces.terminal(projectPath(alias)),
  ])
  assert.equal(second.grant, again.grant)
  assert.equal(second.access, 'locked')
  assert.equal((await spaces.list()).length, 2)
  await assert.rejects(spaces.terminal(projectPath(c), 'write'), /overlapping_workspace/)
  await assert.rejects(spaces.terminal(projectPath(home)), /overlapping_workspace/)
  const write = { access: 'write', confirmed: true }
  await assert.rejects(spaces.change(second.id, second.grant, write), /terminal_required/)
  await assert.rejects(spaces.change(second.id, first.grant, write), /stale_grant/)
  await assert.rejects(
    spaces.change(second.id, second.grant, { ...write, access: 'shell' }),
    /invalid_request/,
  )
  const changed = await spaces.terminal(projectPath(alias), 'shell')
  assert.equal(changed.allowShell, true)
  assert.notEqual(changed.grant, second.grant)
  assert.equal((await spaces.list()).find((x) => x.id === first.id)?.grant, first.grant)
  assert.equal((await spaces.terminal(projectPath(a))).allowShell, false)
  await assert.rejects(spaces.change(second.id, second.grant, write), /stale_grant/)
  await spaces.change(second.id, changed.grant, { access: 'read', confirmed: true })
  assert.equal((await spaces.terminal(projectPath(b))).allowShell, false)
})
test('关闭撤权，最近历史只保存路径，锁定不能被网页重新打开或打开子目录绕过', async (t) => {
  const { b, c, spaces, recent, data } = await setup(t)
  const second = await spaces.terminal(projectPath(b), 'locked')
  await spaces.remove(second.id, second.grant, { confirmed: true })
  assert.throws(() => spaces.get(second.id), /missing_workspace/)
  assert.equal(recent.list()[0], b)
  assert.deepEqual(JSON.parse(readFileSync(join(data, 'recent.json'), 'utf8')), recent.list())
  const reopened = await spaces.add({ ...projectPath(b), confirmed: true })
  assert.notEqual(reopened.grant, second.grant)
  assert.equal(reopened.access, 'locked')
  await spaces.remove(reopened.id, reopened.grant, { confirmed: true })
  const child = await spaces.add({ ...projectPath(c), confirmed: true })
  assert.equal(child.access, 'locked')
  await assert.rejects(
    spaces.change(child.id, child.grant, { confirmed: true, access: 'write' }),
    /terminal_required/,
  )
  await assert.rejects(
    spaces.add({ ...projectPath(c), confirmed: true, allowShell: true }),
    /invalid_request/,
  )
})
test('路径确认后被替换不能打开或沿用授权，一个项目异常不影响其他项目', async (t) => {
  const { a, b, spaces } = await setup(t)
  const first = (await spaces.list())[0]
  const preview = projectPath(b)
  renameSync(b, b + '-old')
  mkdirSync(b)
  await assert.rejects(spaces.add({ ...preview, confirmed: true }), /workspace_changed/)
  const second = await spaces.terminal(projectPath(b))
  renameSync(a, a + '-old')
  mkdirSync(a)
  await assert.rejects(
    spaces.change(first.id, first.grant, { access: 'read', confirmed: true }),
    /workspace_changed/,
  )
  await assert.rejects(spaces.terminal(projectPath(a), 'shell'), /workspace_changed/)
  assert.deepEqual(
    (await spaces.list()).map((x) => x.id),
    [second.id],
  )
  writeFileSync(join(b, 'AGENTS.md'), 'working')
  assert.equal((await spaces.terminal(projectPath(b))).instructions.length, 1)
})
