import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { serve } from '../../src/server/http.ts'
import { capture, fixture, frames } from '../support/completions.ts'

type Snapshot = {
  sessionId: string
  epoch: string
  initialBranchId: string
  version: number
  info: { revision: number }
  branches: {
    id: string
    name: string
    source: string
    actions: { kind: string; guard: string }[]
  }[]
  deletedBranches: { id: string; name: string }[]
}

test('删除分支的 HTTP 命令路由、回执与同一操作重放，置顶和已删除分支的读取路由同步失效', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-service-delete-'))
  const workspace = join(home, 'project')
  mkdirSync(workspace)
  const provider = capture(() => frames('收到'))
  const server = await serve(
    await openTrees({
      home,
      workspace,
      trusted: true,
      connections: [{ id: 'local', ...fixture }],
      fetch: provider.fetch,
    }),
  )
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  let secret = ''
  const call = async (path: string, body?: unknown) =>
    fetch(server.origin + '/v1' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: server.origin,
        Authorization: 'Bearer ' + secret,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const ticket = new URLSearchParams(new URL(server.openUrl).hash.slice(1)).get('pair')
  const paired = await call('/pair', { ticket })
  assert.equal(paired.status, 200)
  secret = ((await paired.json()) as { token: string }).token
  const createdResponse = await call('/sessions', { name: '服务删除', operationId: 'create' })
  assert.equal(createdResponse.status, 200)
  const created = (await createdResponse.json()) as Snapshot
  const base = '/sessions/' + created.sessionId
  const forkGuard = created.branches[0].actions.find((x) => x.kind === 'forkSegment')?.guard
  assert.ok(forkGuard)
  const fork = await call(base + '/commands', {
    sessionId: created.sessionId,
    epoch: created.epoch,
    operationId: 'fork',
    body: {
      kind: 'forkSegment',
      branch: created.initialBranchId,
      at: 'root',
      name: 'HTTP待删',
      guard: forkGuard,
    },
  })
  assert.equal(fork.status, 200)
  const forked = (await fork.json()) as { branchId: string }
  assert.ok(forked.branchId)
  const snapshotResponse = await call(base + '/snapshot')
  assert.equal(snapshotResponse.status, 200)
  const snapshot = (await snapshotResponse.json()) as Snapshot
  const target = snapshot.branches.find((x) => x.id === forked.branchId)
  assert.ok(target)
  const guard = target.actions.find((x) => x.kind === 'deleteBranch')?.guard
  assert.ok(guard)
  const pin = await call(base + '/lifecycle', {
    kind: 'pin',
    id: created.sessionId,
    revision: snapshot.info.revision,
    operationId: 'pin-branch',
    branch: target.id,
    pinned: true,
  })
  assert.equal(pin.status, 200)
  const listed = (await (await call('/sessions')).json()) as {
    items: { pinnedBranches?: string[] }[]
  }
  assert.deepEqual(listed.items[0]?.pinnedBranches, [target.id])
  const before = snapshot.version
  const body = { kind: 'deleteBranch', branch: target.id, guard, confirmed: true }
  const command = {
    sessionId: created.sessionId,
    epoch: created.epoch,
    operationId: 'delete-http',
    body,
  }
  const firstResponse = await call(base + '/commands', command)
  assert.equal(firstResponse.status, 200)
  const first = (await firstResponse.json()) as {
    operationId: string
    version: number
    current?: { phase: string }
  }
  assert.equal(first.operationId, 'delete-http')
  assert.equal(first.current?.phase, 'done')
  const after = (await (await call(base + '/snapshot')).json()) as Snapshot
  assert.ok(after.version > before)
  assert.deepEqual(
    after.branches.map((x) => x.id),
    [created.initialBranchId],
  )
  assert.deepEqual(after.deletedBranches, [{ id: target.id, name: 'HTTP待删' }])
  const secondResponse = await call(base + '/commands', command)
  assert.equal(secondResponse.status, 200)
  const second = (await secondResponse.json()) as { operationId: string; version: number }
  assert.equal(second.operationId, first.operationId)
  assert.equal(((await (await call(base + '/snapshot')).json()) as Snapshot).version, after.version)
  const conflict = await call(base + '/commands', {
    ...command,
    body: { ...body, confirmed: true, stop: true },
  })
  assert.equal(conflict.status, 409)
  assert.deepEqual(await conflict.json(), { code: 'id_conflict' })
  const invalid = await call(base + '/commands', {
    ...command,
    operationId: 'delete-invalid',
    body: { ...body, confirmed: false },
  })
  assert.equal(invalid.status, 422)
  assert.deepEqual(await invalid.json(), { code: 'invalid_request' })
  const again = await call(base + '/commands', {
    ...command,
    operationId: 'delete-again',
  })
  assert.equal(again.status, 404)
  assert.deepEqual(await again.json(), { code: 'missing_branches' })
  const queue = await call(base + '/read', { kind: 'queue', branch: target.id })
  assert.equal(queue.status, 404)
  assert.deepEqual(await queue.json(), { code: 'missing_branches' })
  const history = await call(base + '/read', { kind: 'history', selection: { current: target.id } })
  assert.equal(history.status, 404)
  const afterList = (await (await call('/sessions')).json()) as {
    items: { pinnedBranches?: string[] }[]
  }
  assert.equal(afterList.items[0]?.pinnedBranches?.includes(target.id) ?? false, false)
})
