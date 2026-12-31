import assert from 'node:assert/strict'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { createWorkspaceOpener } from '../../src/sdk/index.ts'
import {
  managedProjects,
  projectPath,
  recentProjects,
  workbenchState,
} from '../../src/server/projects.ts'
import { manage } from '../../src/server/workspaces.ts'
import { capture, fixture, frames, pauseStream } from '../support/completions.ts'
import { linkDirectory } from '../support/links.ts'
import { allowOtherReaders, assertPrivateFile, replaceOnOpen } from '../support/private-file.ts'

async function setup(t: TestContext, provider?: ReturnType<typeof capture>) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'trees-projects-')))
  const a = join(home, 'alpha'),
    b = join(home, 'beta'),
    c = join(b, 'nested'),
    alias = join(home, 'link'),
    data = join(home, '.trees')
  for (const dir of [a, b, c, data]) mkdirSync(dir)
  linkDirectory(b, alias)
  const recent = recentProjects(data, () => {})
  const opener = () =>
    createWorkspaceOpener({
      home,
      trusted: true,
      ...(provider ? { connections: [{ id: 'A', ...fixture }], fetch: provider.fetch } : {}),
    })
  const host = await managedProjects(opener(), projectPath(a), 'write', {
    recent,
    workbench: workbenchState(data, () => {}),
  })
  assert.ok(host.initial)
  const spaces = await manage(host.initial.app, undefined, host)
  let active = spaces
  t.after(async () => {
    await active.close()
    rmSync(home, { recursive: true, force: true })
  })
  async function restart(target?: string) {
    await active.close()
    const next = await managedProjects(opener(), target ? projectPath(target) : undefined, undefined, {
      recent: recentProjects(data, () => {}),
      workbench: workbenchState(data, () => {}),
    })
    active = await manage(next.initial?.app, undefined, next)
    return active
  }
  return { home, a, b, c, data, alias, spaces, recent, restart }
}
test('后台重启按工作区顺序恢复项目，保留信任并换发授权，临时写权限失效', async (t) => {
  const { a, b, alias, spaces, restart } = await setup(t)
  const first = await spaces.add({
    ...spaces.inspect({ directory: alias }),
    confirmed: true,
    trust: 'remember',
  })
  assert.equal(first.access, 'trusted')
  const next = await restart()
  const { spaces: restored, recent } = await next.desktop()
  assert.deepEqual(
    restored.map((s) => s.root),
    [a, b],
  )
  assert.deepEqual(recent, [])
  assert.equal(restored[0].access, 'read')
  const reopened = restored[1]
  assert.equal(reopened.id, first.id)
  assert.notEqual(reopened.grant, first.grant)
  assert.equal(reopened.access, 'trusted')
  assert.equal(reopened.allowShell, true)
  assert.equal(reopened.readOnly, false)
  await assert.rejects(next.remove(first.id, first.grant, { confirmed: true }), /stale_grant/)
  const directed = await restart(b)
  assert.deepEqual(
    (await directed.list()).map((s) => [s.root, s.access]),
    [
      [a, 'read'],
      [b, 'trusted'],
    ],
  )
})

test('打开列表不受最近 20 项限制，信任被淘汰的项目只读恢复且不挤掉新记录', async (t) => {
  const { a, b, home, spaces, recent, restart } = await setup(t)
  const roots = [a, b]
  await spaces.add({ ...projectPath(b), confirmed: true, trust: 'remember' })
  for (let i = 0; i < 20; i++) {
    const root = join(home, 'project-' + i)
    mkdirSync(root)
    roots.push(root)
    await spaces.terminal(projectPath(root))
  }
  const history = recent.list()
  assert.equal(history.length, 20)
  assert.ok(!history.includes(b))
  const next = await restart()
  const all = await next.list()
  assert.deepEqual(
    all.map((s) => s.root),
    roots,
  )
  assert.equal(all[1].access, 'read')
  assert.deepEqual(recent.list(), history)
})

test('主动关闭和替换的目录不恢复，单项失败不影响其余项目，锁定只读仍然有效', async (t) => {
  const { a, b, home, spaces, restart } = await setup(t)
  const other = join(home, 'other')
  mkdirSync(other)
  const first = (await spaces.list())[0]
  await spaces.add({ ...projectPath(b), confirmed: true, trust: 'remember' })
  await spaces.terminal(projectPath(other), 'locked')
  await spaces.remove(first.id, first.grant, { confirmed: true })
  renameSync(b, b + '-old')
  mkdirSync(b)
  const next = await restart()
  const { spaces: restored, recent } = await next.desktop()
  assert.deepEqual(
    restored.map((s) => [s.root, s.access]),
    [[other, 'locked']],
  )
  assert.ok(recent.includes(a) && recent.includes(b))
  assert.equal(next.inspect({ directory: b }).reuse, undefined)
  await next.remove(restored[0].id, restored[0].grant, { confirmed: true })
  assert.deepEqual(await (await restart()).list(), [])
})

test('恢复项目和位置后打开被中断的分支，不请求模型也不处理排队消息', async (t) => {
  const started = Promise.withResolvers<void>()
  const provider = capture((_, index, signal) => {
    if (index) return frames('不应自动执行')
    started.resolve()
    return new Promise<Response>((_, reject) => {
      signal?.throwIfAborted()
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  const { b, spaces, restart } = await setup(t, provider)
  const project = await spaces.add({ ...projectPath(b), confirmed: true, trust: 'remember' })
  const session = await spaces.get(project.id).app.sessions.create({ name: '中断时的位置' })
  const to = session.initialBranchId
  await spaces.locate(project.id, project.grant, { session: session.id, branch: to })
  await session.send({ to, text: '等待回复' })
  await started.promise
  await session.send({ to, text: '留在队列' })
  const next = await restart()
  const saved = (await next.desktop()).workbench?.location
  assert.deepEqual(saved, { workspace: project.id, session: session.id, branch: to })
  const restored = await next.get(saved.workspace).app.sessions.open(saved.session)
  await restored.idle()
  const [branch] = (await restored.snapshot()).branches
  assert.equal(branch.id, saved.branch)
  assert.equal(branch.state, 'idle')
  assert.equal(branch.queue.length, 1)
  assert.equal(provider.packets.length, 1)
})

test('工作台记录不能代替信任，权限放宽仍可读取，损坏后不从最近项目猜测打开列表', async (t) => {
  const { b, data, spaces, restart, recent } = await setup(t)
  await spaces.add({ ...projectPath(b), confirmed: true, trust: 'remember' })
  recent.update(b, 'forget')
  const next = await restart()
  assert.equal((await next.list())[1].access, 'read')
  const before = await next.desktop()
  const path = join(data, 'workbench.json')
  assertPrivateFile(path)
  const restore = allowOtherReaders(path)
  const warn = t.mock.method(console, 'warn', () => {})
  try {
    const loose = await (await restart()).desktop()
    assert.deepEqual(
      loose.spaces.map((x) => x.root),
      before.spaces.map((x) => x.root),
    )
    assert.equal(loose.workbench?.unavailable, false)
    // Loose POSIX permissions get a warning; Windows ACLs are not inspected.
    if (process.platform !== 'win32') {
      assert.equal(warn.mock.callCount(), 1)
      assert.match(String(warn.mock.calls[0].arguments[0]), /chmod 600/)
    }
  } finally {
    t.mock.restoreAll()
    restore()
  }
  writeFileSync(path, '{')
  const broken = await restart()
  const invalid = await broken.desktop()
  assert.deepEqual(invalid.spaces, [])
  assert.equal(invalid.workbench?.unavailable, true)
  await assert.rejects(broken.prepareUpgrade(), { code: 'invalid_workbench' })
  assert.equal(readFileSync(path, 'utf8'), '{')
})
test('最近记录移除和重开按提交顺序处理，撤销后先前的预览失效', async (t) => {
  const { spaces, b } = await setup(t)
  const path = projectPath(b)
  const first = await spaces.add({ ...path, confirmed: true, trust: 'remember' })
  await spaces.remove(first.id, first.grant, { confirmed: true })
  const saved = spaces.inspect({ directory: b })
  assert.ok(saved.reuse)
  const forget = () => spaces.forget({ directory: b, confirmed: true })
  const reopen = () => spaces.add({ ...saved, confirmed: true })
  const [next] = await Promise.all([reopen(), assert.rejects(forget(), /stale_project_preview/)])
  await spaces.remove(next.id, next.grant, { confirmed: true })
  const before = spaces.inspect({ directory: b })
  assert.ok(before.reuse)
  await forget()
  assert.equal(spaces.inspect({ directory: b }).reuse, undefined)
  await assert.rejects(spaces.add({ ...before, confirmed: true }), /stale_project_preview/)
  const fresh = await spaces.add({ ...path, confirmed: true, trust: 'remember' })
  await spaces.remove(fresh.id, fresh.grant, { confirmed: true })
  await assert.rejects(reopen(), /stale_project_preview/)
})

test('最近路径和终端权限不授予长期信任，降权或更换目录后旧预览不可用', async (t) => {
  const { a, b, spaces, restart } = await setup(t)
  const preview = () => spaces.inspect({ directory: b })
  const terminal = await spaces.terminal(projectPath(b), 'write')
  await spaces.remove(terminal.id, terminal.grant, { confirmed: true })
  assert.equal(preview().reuse, undefined)
  for (const access of ['write', 'read']) {
    const added = await spaces.add({ ...preview(), confirmed: true, trust: 'remember' })
    const changed = await spaces.change(added.id, added.grant, { confirmed: true, access })
    await spaces.remove(changed.id, changed.grant, { confirmed: true })
    assert.equal(preview().reuse, undefined)
  }
  const trusted = await spaces.add({ ...preview(), confirmed: true, trust: 'remember' })
  await spaces.remove(trusted.id, trusted.grant, { confirmed: true })
  const saved = preview()
  assert.ok(saved.reuse)
  await assert.rejects(
    spaces.add({ ...saved, confirmed: true, trust: 'remember' }),
    /stale_project_preview/,
  )
  renameSync(b, b + '-old')
  mkdirSync(b)
  assert.equal(preview().reuse, undefined)
  await assert.rejects(spaces.add({ ...saved, confirmed: true }), /workspace_changed/)
  await assert.rejects(
    spaces.add({ ...preview(), confirmed: true, reuse: saved.reuse }),
    /stale_project_preview/,
  )
  const next = await restart()
  assert.equal(next.inspect({ directory: a }).reuse, undefined)
  assert.equal(next.inspect({ directory: b }).reuse, undefined)
})

test('仅含路径的旧列表可以读取但不授予信任，明确记住后写入私有文件', (t) => {
  const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'trees-legacy-')))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const file = join(data, 'recent.json')
  const directory = join(data, '项目')
  mkdirSync(directory)
  writeFileSync(file, JSON.stringify([directory]))
  allowOtherReaders(file)
  const recent = recentProjects(data, () => {})
  const target = projectPath(directory)
  assert.deepEqual(recent.list(), [directory])
  assert.equal(recent.reuse(target), undefined)
  recent.update(directory, 'remember', target.identity)
  assertPrivateFile(file)
  assert.ok(recent.reuse(target))
})

test('工作台核对权限后文件被替换，即使内容相同也不能沿用原检查', (t) => {
  const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'trees-load-')))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const state = workbenchState(data, () => {})
  state.save({ projects: [] })
  replaceOnOpen(t, join(data, 'workbench.json'), () => {
    assert.throws(() => state.read(), { code: 'file_changed' })
  })
})

test('保存中途放宽原件权限或替换临时文件都不能覆盖工作台', (t) => {
  const data = realpathSync.native(mkdtempSync(join(tmpdir(), 'trees-save-')))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const file = join(data, 'workbench.json')
  const state = workbenchState(data, () => {})
  state.save({ projects: [] })
  const before = readFileSync(file)
  const save = (change: (temp: string) => void) => {
    const writer = workbenchState(data, () => {
      const temp = readdirSync(data).find((name) => name.startsWith('workbench.json.'))
      if (temp) change(join(data, temp))
    })
    writer.save({ projects: [{ ...projectPath(data), access: 'read' }] })
  }
  let restore: (() => void) | undefined
  assert.throws(
    () =>
      save(() => {
        restore = allowOtherReaders(file)
      }),
    { code: 'file_changed' },
  )
  assert.deepEqual(readFileSync(file), before)
  assert.deepEqual(readdirSync(data), ['workbench.json'])
  assert.ok(restore)
  restore()
  const other = join(data, 'other')
  writeFileSync(other, 'other')
  assert.throws(
    () =>
      save((temp) => {
        rmSync(temp)
        linkSync(other, temp)
      }),
    { code: 'file_changed' },
  )
  assert.deepEqual(readFileSync(file), before)
  assert.equal(readFileSync(other, 'utf8'), 'other')
  assert.deepEqual(state.read(), { projects: [] })
})

test('最近记录权限放宽仍沿用信任，损坏后不沿用信任，旧预览不能代替确认', async (t) => {
  const { b, data, spaces } = await setup(t)
  const added = await spaces.add({ ...projectPath(b), confirmed: true, trust: 'remember' })
  await spaces.remove(added.id, added.grant, { confirmed: true })
  const saved = spaces.inspect({ directory: b })
  assert.ok(saved.reuse)
  const file = join(data, 'recent.json')
  assertPrivateFile(file)
  const restore = allowOtherReaders(file)
  const warn = t.mock.method(console, 'warn', () => {})
  try {
    assert.ok(spaces.inspect({ directory: b }).reuse)
    assert.equal((await spaces.desktop()).recentUnavailable, false)
    // Loose POSIX permissions get a warning; Windows ACLs are not inspected.
    if (process.platform !== 'win32') {
      assert.equal(warn.mock.callCount(), 1)
      assert.match(String(warn.mock.calls[0].arguments[0]), /chmod 600/)
    }
  } finally {
    t.mock.restoreAll()
    restore()
  }
  writeFileSync(file, '{')
  assert.equal(spaces.inspect({ directory: b }).reuse, undefined)
  assert.equal((await spaces.desktop()).recentUnavailable, true)
  await assert.rejects(spaces.add({ ...saved, confirmed: true }), /invalid_recent/)
})

test('取消信任未能写入时停止项目并报告问题，不能再静默重开', async (t) => {
  const { spaces, data, b } = await setup(t)
  const opened = await spaces.add({ ...projectPath(b), confirmed: true, trust: 'remember' })
  const file = join(data, 'recent.json')
  const backup = file + '.backup'
  renameSync(file, backup)
  mkdirSync(file)
  try {
    await assert.rejects(
      spaces.change(opened.id, opened.grant, { confirmed: true, access: 'read' }),
      /trust_not_revoked/,
    )
    assert.throws(() => spaces.get(opened.id), /missing_workspace/)
  } finally {
    rmSync(file, { recursive: true, force: true })
    renameSync(backup, file)
  }
  assert.equal(spaces.inspect({ directory: b }).reuse, undefined)
})

test('终端按只读重开已关闭的项目，最近记录暂时不可写也不能恢复之前的信任', async (t) => {
  const { spaces, data, b } = await setup(t)
  const target = projectPath(b)
  const opened = await spaces.add({ ...target, confirmed: true, trust: 'remember' })
  await spaces.remove(opened.id, opened.grant, { confirmed: true })
  const saved = spaces.inspect({ directory: b })
  assert.ok(saved.reuse)
  const file = join(data, 'recent.json')
  const backup = file + '.backup'
  renameSync(file, backup)
  mkdirSync(file)
  try {
    const reader = await spaces.terminal(target)
    assert.equal(reader.access, 'read')
    assert.equal((await spaces.desktop()).recentUnavailable, true)
    await spaces.remove(reader.id, reader.grant, { confirmed: true })
  } finally {
    rmSync(file, { recursive: true, force: true })
    renameSync(backup, file)
  }
  assert.equal(spaces.inspect({ directory: b }).reuse, undefined)
  await assert.rejects(spaces.add({ ...saved, confirmed: true }), /stale_project_preview/)
})

test('超出最近 20 个项目时，淘汰的目录不再沿用已保存的信任', async (t) => {
  const { spaces, home, recent, b } = await setup(t)
  const opened = await spaces.add({ ...projectPath(b), confirmed: true, trust: 'remember' })
  await spaces.remove(opened.id, opened.grant, { confirmed: true })
  for (let i = 1; i < 20; i++) recent.update(join(home, String(i)), 'once')
  const saved = spaces.inspect({ directory: b })
  assert.ok(saved.reuse)
  recent.update(join(home, '20'), 'once')
  assert.equal(recent.list().length, 20)
  assert.equal(spaces.inspect({ directory: b }).reuse, undefined)
  await assert.rejects(spaces.add({ ...saved, confirmed: true }), /stale_project_preview/)
})

test('从最近路径打开时若目录变成指向另一个已信任项目的链接，仍须核对目标', async (t) => {
  const { spaces, home, b } = await setup(t)
  const other = join(home, 'another')
  mkdirSync(other)
  for (const root of [b, other]) {
    const opened = await spaces.add({ ...projectPath(root), confirmed: true, trust: 'remember' })
    await spaces.remove(opened.id, opened.grant, { confirmed: true })
  }
  renameSync(b, b + '-old')
  linkDirectory(other, b)
  const changed = spaces.inspect({ directory: b })
  assert.equal(changed.directory, other)
  assert.equal(changed.reuse, undefined)
  assert.ok(spaces.inspect({ directory: other }).reuse)
})

test('网页只在明确确认信任后添加项目，命令可直接执行，其他项目权限不变', async (t) => {
  const provider = capture((_, i) =>
    i ? frames('已完成') : frames('', [{ name: 'bash', args: { command: 'printf done > proof' } }]),
  )
  const { a, b, spaces, recent } = await setup(t, provider)
  const preview = { ...projectPath(b), confirmed: true }
  await assert.rejects(spaces.add(preview))
  for (const trust of [false, true]) {
    await assert.rejects(spaces.add({ ...preview, trust }), { code: 'invalid_request' })
  }
  assert.equal((await spaces.list()).length, 1)
  assert.ok(!recent.list().includes(b))
  const added = await spaces.add({ ...preview, trust: 'remember' })
  assert.equal(added.readOnly, false)
  assert.equal(added.allowShell, true)
  const session = await spaces.get(added.id).app.sessions.create({ name: '验证项目权限' })
  await session.send({ to: session.initialBranchId, text: '写入样例文件' })
  await session.idle()
  assert.equal(readFileSync(join(b, 'proof'), 'utf8'), 'done')
  assert.ok(!existsSync(join(a, 'proof')))
  assert.equal((await spaces.terminal(projectPath(a))).allowShell, false)
  assert.deepEqual((await spaces.list()).find((s) => s.id === added.id)?.approvals, [])
  const restricted = await spaces.change(added.id, added.grant, { confirmed: true, access: 'write' })
  assert.equal(restricted.allowShell, false)
  assert.notEqual(restricted.grant, added.grant)
})
test('运行中可立即提升权限并在下一轮生效，降级立即撤销待批命令，重开不会自行继续队列', async (t) => {
  const response = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const command = 'echo no > should-never-exist'
  let phase: 'first' | 'writing' | 'done' | 'pending' = 'first'
  const provider = capture(() => {
    if (phase === 'first') {
      phase = 'writing'
      started.resolve()
      return pauseStream(
        frames('reading', [{ name: 'read', args: { path: 'README.md' } }]),
        response.promise,
      )
    }
    if (phase === 'writing') {
      phase = 'done'
      return frames('', [{ name: 'write', args: { path: 'proof.txt', content: 'done' } }])
    }
    if (phase === 'done') {
      phase = 'pending'
      return frames('worked')
    }
    return frames('', [{ name: 'bash', args: { command } }])
  })
  const { b, spaces } = await setup(t, provider)
  const primary = (await spaces.list())[0]
  writeFileSync(join(b, 'README.md'), 'hello\n')
  const low = await spaces.terminal(projectPath(b))
  assert.equal(low.access, 'read')
  assert.equal(low.readOnly, true)
  const old = await spaces.get(low.id).app.sessions.create({ name: 'running' })
  await old.send({ to: old.initialBranchId, text: 'start' })
  await started.promise
  const raised = await spaces.terminal(projectPath(b), 'write')
  assert.equal(raised.id, low.id)
  assert.equal(raised.access, 'write')
  assert.equal(raised.readOnly, false)
  assert.equal(raised.allowShell, false)
  assert.notEqual(raised.grant, low.grant)
  await assert.rejects(
    spaces.change(low.id, low.grant, { confirmed: true, access: 'read' }),
    /stale_grant/,
  )
  response.resolve()
  await old.idle()
  assert.equal(readFileSync(join(b, 'proof.txt'), 'utf8'), 'done')
  assert.ok(!provider.packets[0].tools?.some((tool) => tool.function.name === 'write'))
  assert.ok(provider.packets[1].tools?.some((tool) => tool.function.name === 'write'))
  const second = await spaces.terminal(projectPath(b), 'shell')
  const current = await spaces.get(second.id).app.sessions.create({ name: 'pending' })
  const requested = Promise.withResolvers<void>()
  const off = spaces.subscribe(() => {
    if (spaces.get(second.id).project?.approvals.list().length) requested.resolve()
  })
  await current.send({ to: current.initialBranchId, text: 'review' })
  await requested.promise
  off()
  const sent = provider.packets.length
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
  assert.equal(provider.packets.length, sent)
  assert.ok(!existsSync(join(b, 'should-never-exist')))
})
test('不区分大小写的卷不能用大小写变体重复打开项目', async (t) => {
  const { a, home, spaces } = await setup(t)
  const other = join(home, 'ALPHA')
  if (!existsSync(other)) {
    t.skip('当前卷区分大小写')
    return
  }
  assert.deepEqual(projectPath(other), projectPath(a))
  const actual = await spaces.terminal(projectPath(a), 'locked')
  assert.equal((await spaces.terminal(projectPath(other))).grant, actual.grant)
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
  const nested = await spaces.terminal(projectPath(c), 'write')
  assert.equal(nested.root, c)
  assert.equal(nested.access, 'write')
  assert.equal((await spaces.list()).length, 3)
  const outer = join(home, 'outer'),
    child = join(outer, 'pkg')
  mkdirSync(child, { recursive: true })
  const inner = await spaces.terminal(projectPath(child))
  const parent = await spaces.terminal(projectPath(outer), 'write')
  assert.equal(inner.access, 'read')
  assert.equal(parent.access, 'write')
  assert.equal((await spaces.list()).length, 5)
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
test('终端锁定的项目只记录路径，关闭后不能从网页重开同一目录，子目录可独立授权', async (t) => {
  const { b, c, spaces, recent, data } = await setup(t)
  const second = await spaces.terminal(projectPath(b), 'locked')
  assert.deepEqual(spaces.inspect({ directory: b }), projectPath(b))
  await spaces.remove(second.id, second.grant, { confirmed: true })
  assert.throws(() => spaces.get(second.id), /missing_workspace/)
  assert.equal(recent.list()[0], b)
  assert.deepEqual(JSON.parse(readFileSync(join(data, 'recent.json'), 'utf8')), recent.list())
  assert.throws(() => spaces.inspect({ directory: b }), /terminal_required/)
  await assert.rejects(
    spaces.add({ ...projectPath(b), confirmed: true, trust: 'remember' }),
    /terminal_required/,
  )
  assert.deepEqual(spaces.inspect({ directory: c }), projectPath(c))
  const added = await spaces.add({ ...projectPath(c), confirmed: true, trust: 'remember' })
  assert.equal(added.access, 'trusted')
  assert.equal(added.readOnly, false)
  await spaces.remove(added.id, added.grant, { confirmed: true })
  const reopened = await spaces.terminal(projectPath(b))
  assert.notEqual(reopened.grant, second.grant)
  assert.equal(reopened.access, 'locked')
  await spaces.remove(reopened.id, reopened.grant, { confirmed: true })
  const child = await spaces.terminal(projectPath(c))
  assert.equal(child.access, 'read')
  const changed = await spaces.change(child.id, child.grant, { confirmed: true, access: 'write' })
  assert.equal(changed.access, 'write')
  assert.equal(changed.readOnly, false)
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
  await assert.rejects(
    spaces.add({ ...preview, confirmed: true, trust: 'remember' }),
    /workspace_changed/,
  )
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

test('路径段不受保护名单限制', async (t) => {
  const { home, spaces } = await setup(t)
  for (const name of ['.ssh', '.aws', '.git']) {
    const path = join(home, name)
    mkdirSync(path)
    assert.equal(projectPath(path).directory, realpathSync.native(path))
  }
  const secret = join(home, '.ssh', 'project')
  mkdirSync(secret)
  const added = await spaces.add({
    ...projectPath(secret),
    confirmed: true,
    trust: 'remember',
  })
  assert.equal(added.root, realpathSync.native(secret))
})

test('数据目录可作为项目打开', async (t) => {
  const { data, spaces } = await setup(t)
  let target: ReturnType<typeof projectPath> | undefined
  await assert.doesNotReject(async () => {
    target = projectPath(data)
  })
  assert.equal(target?.directory, data)
  const opened = await spaces.add({ ...projectPath(data), confirmed: true, trust: 'remember' })
  assert.equal(opened.root, data)
  assert.equal(opened.access, 'trusted')
})
