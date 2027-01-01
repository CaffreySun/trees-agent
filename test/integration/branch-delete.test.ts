import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { read } from '../../src/server/read.ts'
import { channel } from '../../src/server/session.ts'
import { capture, fixture, frames } from '../support/completions.ts'

function environment(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'trees-branch-delete-'))
  const workspace = join(home, 'project')
  const dataDir = join(home, 'trees')
  mkdirSync(workspace)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return { home, workspace, dataDir }
}

test('分支删除经 SDK 清理目录置顶，归档与只读项目阻止，重启后不恢复且起始分支顺延', async (t) => {
  const { home, workspace, dataDir } = environment(t)
  const provider = capture(() => frames('收到'))
  const boot = (extra: { readOnly?: boolean } = {}) =>
    openTrees({
      home,
      dataDir,
      workspace,
      trusted: true,
      connections: [{ id: 'local', ...fixture }],
      fetch: provider.fetch,
      ...extra,
    })
  let app = await boot()
  const close = async () => {
    await app.close()
  }
  t.after(close)
  const created = await app.sessions.create({ name: '删除分支' })
  const a = created.initialBranchId
  const b = (await created.fork({ from: { start: a }, name: '已置顶待删' })).branchId
  const e = (await created.fork({ from: { start: a }, name: '归档对照' })).branchId
  const listed = (await app.sessions.list()).items[0]
  assert.ok(listed)
  await app.sessions.pin({ id: created.id, revision: listed.revision, branch: b, pinned: true })
  assert.deepEqual((await app.sessions.list()).items[0]?.pinnedBranches, [b])
  const opened = await app.sessions.open(created.id)
  const branch = (await opened.snapshot()).branches.find((x) => x.id === b)
  assert.equal(branch?.busy, false)
  const guard = await opened.guard(b, 'deleteBranch')
  const op = 'delete-branch-once'
  const request = {
    kind: 'deleteBranch' as const,
    branch: b,
    guard,
    confirmed: true as const,
    operationId: op,
  }
  const first = await opened.control(request)
  const version = (await opened.snapshot()).version
  const replay = await opened.control(request)
  assert.equal(replay.operationId, first.operationId)
  assert.equal((await opened.snapshot()).version, version)
  const after = await opened.snapshot()
  assert.deepEqual(
    after.branches.map((x) => x.id),
    [a, e],
  )
  assert.deepEqual(after.deletedBranches, [{ id: b, name: '已置顶待删' }])
  assert.equal((await app.sessions.list()).items[0]?.pinnedBranches?.includes(b) ?? false, false)
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const catalog = new DatabaseSync(join(dataDir, 'catalog.db'), { readOnly: true })
  try {
    const row = catalog
      .prepare('SELECT count(*) AS count FROM sidebar_pins WHERE session=? AND branch=?')
      .get(created.id, b) as { count: number }
    assert.equal(Number(row.count), 0)
  } finally {
    catalog.close()
  }
  await app.sessions.archive(await app.sessions.preview(created.id, 'archive'))
  const archivedList = (await app.sessions.list({ archived: true })).items[0]
  assert.ok(archivedList?.branches?.some((x) => x.id === e))
  await assert.rejects(
    opened.control({
      kind: 'deleteBranch',
      branch: e,
      guard: await opened.guard(e, 'deleteBranch'),
      confirmed: true,
    }),
    { code: 'archived' },
  )
  assert.ok((await app.sessions.list({ archived: true })).items[0]?.branches?.some((x) => x.id === e))
  await app.sessions.restore({ id: created.id, revision: archivedList.revision, operationId: 'restore' })
  await close()
  app = await boot({ readOnly: true })
  const readOnly = await app.sessions.open(created.id)
  const readOnlySnapshot = await readOnly.snapshot()
  assert.ok(readOnlySnapshot.branches.some((x) => x.id === e))
  await assert.rejects(
    readOnly.control({
      kind: 'deleteBranch',
      branch: e,
      guard: await readOnly.guard(e, 'deleteBranch'),
      confirmed: true,
    }),
    { code: 'branch_read_only' },
  )
  assert.ok((await readOnly.snapshot()).branches.some((x) => x.id === e))
  await close()
  app = await boot()
  const restored = await app.sessions.open(created.id)
  await restored.control({
    kind: 'deleteBranch',
    branch: e,
    guard: await restored.guard(e, 'deleteBranch'),
    confirmed: true,
  })
  const g = (await restored.fork({ from: { start: a }, name: '顺延起始' })).branchId
  await restored.control({
    kind: 'deleteBranch',
    branch: a,
    guard: await restored.guard(a, 'deleteBranch'),
    confirmed: true,
  })
  const shifted = await restored.snapshot()
  assert.equal(shifted.initialBranchId, g)
  assert.deepEqual(
    shifted.branches.map((x) => x.id),
    [g],
  )
  await close()
  app = await boot()
  const restarted = await app.sessions.open(created.id)
  const snapshot = await restarted.snapshot()
  assert.equal(snapshot.initialBranchId, g)
  assert.deepEqual(
    snapshot.branches.map((x) => x.id),
    [g],
  )
  assert.deepEqual(
    snapshot.deletedBranches.map((x) => x.name).sort(),
    ['已置顶待删', '归档对照', '起始分支'].sort(),
  )
  assert.equal(
    (await app.sessions.list()).items[0]?.branches?.some((x) => x.id === b),
    false,
  )
  await app.sessions
    .pin({
      id: created.id,
      revision: (await app.sessions.list()).items[0].revision,
      branch: b,
      pinned: true,
    })
    .then(
      () => assert.fail('deleted branch pin must be rejected'),
      (error: Error) => assert.match(error.message, /missing_branches/),
    )
})

test('运行中分支的新命令经服务通道路由，缺少停止确认被拒，同一操作重放不重复删除', async (t) => {
  const { home, workspace } = environment(t)
  const started = Promise.withResolvers<AbortSignal>()
  const finish = Promise.withResolvers<Response>()
  const provider = capture((_, _index, signal) => {
    if (signal) started.resolve(signal)
    return finish.promise
  })
  const app = await openTrees({
    home,
    workspace,
    trusted: true,
    connections: [{ id: 'local', ...fixture }],
    fetch: provider.fetch,
  })
  t.after(() => app.close())
  const created = await app.sessions.create({ name: '通道删除' })
  const a = created.initialBranchId
  const b = (await created.fork({ from: { start: a }, name: '运行中待删' })).branchId
  const wire = channel(created)
  t.after(() => wire.close())
  await created.send({ to: b, text: '等模型返回' })
  const signal = await started.promise
  const before = await created.snapshot()
  const row = before.branches.find((x) => x.id === b)
  assert.equal(row?.busy, true)
  const guard = await created.guard(b, 'deleteBranch')
  const route = { sessionId: created.id, epoch: created.epoch, operationId: 'delete-running' }
  const body = { kind: 'deleteBranch' as const, branch: b, guard, confirmed: true as const }
  await assert.rejects(wire.command({ ...route, body }), { code: 'stop_required' })
  assert.equal(signal.aborted, false)
  assert.ok((await created.snapshot()).branches.some((x) => x.id === b))
  const stopBody = { ...body, stop: true as const }
  const accepted = await wire.command({ ...route, body: stopBody })
  assert.equal(accepted.operationId, route.operationId)
  assert.equal(accepted.current?.phase, 'done')
  assert.equal(signal.aborted, true)
  const after = await created.snapshot()
  assert.deepEqual(
    after.branches.map((x) => x.id),
    [a],
  )
  const repeat = await wire.command({ ...route, body: stopBody })
  assert.equal(repeat.operationId, accepted.operationId)
  assert.equal((await created.snapshot()).version, after.version)
  await assert.rejects(wire.command({ ...route, body }), { code: 'id_conflict' })
  await assert.rejects(
    wire.command({
      ...route,
      operationId: 'delete-invalid',
      body: { kind: 'deleteBranch', branch: b, guard, confirmed: false },
    }),
    { code: 'invalid_request' },
  )
  await assert.rejects(
    wire.command({
      ...route,
      operationId: 'delete-again',
      body: { ...stopBody, branch: b, guard: await created.guard(a, 'deleteBranch') },
    }),
    { code: 'missing_branches' },
  )
  await assert.rejects(
    wire.command({
      ...route,
      operationId: 'delete-missing',
      body: { ...body, branch: a, guard: 'stale' },
    }),
    { code: 'stale_action' },
  )
  await assert.rejects(read(created, { kind: 'queue', branch: b }), { code: 'missing_branches' })
  await assert.rejects(read(created, { kind: 'history', selection: { current: b } }), {
    code: 'missing_branches',
  })
  await assert.rejects(read(created, { kind: 'replacements', branch: b }), {
    code: 'missing_branches',
  })
  const deletedSource = row && 'source' in row ? String(row.source) : ''
  assert.ok(deletedSource)
  const history = await read(created, { kind: 'history', selection: { source: deletedSource } })
  assert.ok('lines' in history && Array.isArray(history.lines))
  finish.resolve(frames('迟到'))
  await created.idle()
  assert.equal((await created.snapshot()).branches.length, 1)
})
