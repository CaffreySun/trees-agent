import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { serve } from '../../src/server/http.ts'
import { capture, fixture, frames } from '../support/completions.ts'
import { linkDirectory } from '../support/links.ts'

async function boot(provider: ReturnType<typeof capture>, home: string, workspace: string) {
  const app = await openTrees({
    workspace,
    home,
    trusted: true,
    connections: [{ id: 'A', ...fixture }],
    fetch: provider.fetch,
  })
  return app
}
test('附件经工作区上传后随消息交给模型，图片、文本和无法读取的文件分别处理，重开仍可查', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-attach-'))
  const workspace = join(home, '项目')
  mkdirSync(workspace)
  const provider = capture(() => frames('已核对附件'))
  let app = await boot(provider, home, workspace)
  let server = await serve(app)
  t.after(async () => {
    await server.close()
    await app.close()
    rmSync(home, { recursive: true, force: true })
  })
  const ticket = new URLSearchParams(new URL(server.openUrl).hash.slice(1)).get('pair')
  const pair = await fetch(server.origin + '/v1/pair', {
    method: 'POST',
    headers: { origin: server.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ ticket }),
  })
  const { token } = (await pair.json()) as { token: string }
  const auth = { origin: server.origin, authorization: 'Bearer ' + token }
  const anonymous = await fetch(server.origin + '/v1/attachments?name=x.txt&mime=text/plain', {
    method: 'POST',
    headers: { origin: server.origin, 'content-type': 'application/octet-stream' },
    body: new Uint8Array([1]),
  })
  assert.equal(anonymous.status, 403)
  const upload = async (name: string, mime: string, data: Buffer) => {
    const response = await fetch(
      server.origin +
        '/v1/attachments?name=' +
        encodeURIComponent(name) +
        '&mime=' +
        encodeURIComponent(mime),
      {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/octet-stream' },
        body: new Uint8Array(data),
      },
    )
    assert.equal(response.status, 200, await response.clone().text())
    return (await response.json()) as {
      id: string
      name: string
      mime: string
      size: number
      kind: 'image' | 'text' | 'binary'
    }
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('screenshot-body'),
  ])
  const image = await upload('报错截图.png', 'image/png', png)
  assert.equal(image.kind, 'image')
  const schedule = await upload(
    '排期.txt',
    'text/plain',
    Buffer.from('5 月 17 日试营业，林舟负责。', 'utf8'),
  )
  assert.equal(schedule.kind, 'text')
  await upload('旧版.txt', 'text/plain', Buffer.from('旧版内容不应出现', 'utf8'))
  const binary = await upload(
    '压缩包.zip',
    'application/zip',
    Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 1, 2]),
  )
  assert.equal(binary.kind, 'binary')
  // Metadata from the store is required, not guessed from the client.
  const created = (await (
    await fetch(server.origin + '/v1/sessions', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '附件验证', operationId: 'create-attach' }),
    })
  ).json()) as { sessionId: string; epoch: string; initialBranchId: string }
  const send = async (body: unknown, operationId: string) =>
    fetch(server.origin + '/v1/sessions/' + created.sessionId + '/commands', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: created.sessionId,
        epoch: created.epoch,
        operationId,
        body,
      }),
    })
  const forged = await send(
    {
      kind: 'send',
      to: created.initialBranchId,
      text: '伪造附件元数据',
      attachments: [{ ...schedule, size: schedule.size + 100 }],
    },
    'forged-attachment',
  )
  assert.equal(forged.status, 422)
  assert.equal(((await forged.json()) as { code: string }).code, 'invalid_attachment')
  const ok = await send(
    {
      kind: 'send',
      to: created.initialBranchId,
      text: '',
      attachments: [image, schedule, binary],
    },
    'attach-only',
  )
  assert.equal(ok.status, 200, await ok.clone().text())
  const session = await server.app.sessions.open(created.sessionId)
  await session.idle()
  assert.equal(provider.packets.length, 1)
  assert.match(provider.packets[0].messages[0].content, /Workspace .*项目/)
  const user = provider.packets[0].messages.find((m) => typeof m.content !== 'string')
  assert.ok(user, JSON.stringify(provider.packets[0].messages))
  const parts = user.content as unknown as { type: string; text?: string; image_url?: { url: string } }[]
  assert.ok(
    parts.some((p) => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/png;base64,')),
  )
  const promptText = parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text ?? '')
    .join('\n')
  assert.match(promptText, /5 月 17 日试营业，林舟负责。/)
  assert.doesNotMatch(promptText, /旧版内容不应出现/)
  assert.match(promptText, /压缩包\.zip/)
  assert.match(promptText, /Image attachment.*报错截图\.png/)
  assert.match(promptText, /<<<BEGIN ATTACHMENT>>>\n5 月 17 日试营业，林舟负责。/)
  assert.match(promptText, /<<<END ATTACHMENT>>>/)
  assert.match(promptText, /压缩包\.zip.*cannot be read/)
  const rows = await session.history({ current: created.initialBranchId })
  assert.equal(rows[0].text, '')
  assert.equal(rows[0].attachments?.length, 3)
  assert.equal(rows[0].attachments?.[0].name, '报错截图.png')

  // A follow-up message does not attach the files again.
  const follow = await send({ kind: 'send', to: created.initialBranchId, text: '继续' }, 'follow-up')
  assert.equal(follow.status, 200)
  await session.idle()
  const history = await session.history({ current: created.initialBranchId })
  const later = history.find((r) => r.text === '继续')
  assert.equal(later?.attachments, undefined)

  // Reopen the workspace and session: the stored attachments are still readable for the model.
  await server.close()
  await app.close()
  app = await boot(provider, home, workspace)
  server = await serve(app)
  const again = await server.app.sessions.open(created.sessionId)
  await again.idle()
  await again.send({ to: created.initialBranchId, text: '重开后核对' })
  await again.idle()
  const packet = provider.packets.at(-1)
  assert.ok(packet)
  const serialized = JSON.stringify(packet.messages)
  assert.match(serialized, /5 月 17 日试营业，林舟负责。/)
  assert.match(serialized, /data:image\/png;base64,/)
  const recent = await again.history({ current: created.initialBranchId })
  assert.equal(recent.at(-2)?.attachments, undefined)
  assert.equal(recent.at(-2)?.text, '重开后核对')
})

const screenshot =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

async function forwarding(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'trees-forward-'))
  const workspace = join(home, 'review')
  const another = join(home, 'other')
  mkdirSync(workspace)
  mkdirSync(another)
  const calls: Parameters<typeof frames>[1] = []
  const provider = capture((_, i) => (i ? frames('收到') : frames('', calls)))
  const app = await boot(provider, home, workspace)
  const other = await boot(provider, home, another)
  t.after(async () => {
    await other.close()
    await app.close()
    rmSync(home, { recursive: true, force: true })
  })
  const s = await app.sessions.create({ name: '原样转发' })
  const from = { start: s.initialBranchId }
  const { branchId: to } = await s.fork({ from, name: '接收' })
  await s.control({ kind: 'stop', branch: to, guard: await s.guard(to, 'stop') })
  const data = Buffer.from('E417 synthetic')
  const note = app.attachments.create({ name: 'note.txt', data })
  const foreign = other.attachments.create({ name: 'note.txt', data })
  const image = app.attachments.create({ name: 'screen.png', data: Buffer.from(screenshot, 'base64') })
  return { app, s, from, to, calls, provider, note, foreign, image }
}

test('Agent 凭原 ID 向另一分支转发附件，接收方读到原图和文本内容', async (t) => {
  const { app, s, from, to, calls, provider, note, foreign, image } = await forwarding(t)
  const binary = app.attachments.create({ name: 'trace.zip', data: Buffer.from([0, 1, 2]) })
  const attachments = [image, note, binary]
  const ids = attachments.map((file) => file.id)
  calls.push({
    name: 'send_to_trees_branch',
    id: 'send',
    args: { to, message: { text: '核对', attachments: ids } },
  })
  await s.send({ to: from.start, text: '转发', attachments })
  await s.idle()
  const [send] = (await s.history({ current: from.start })).flatMap((r) => r.calls ?? [])
  const pending = (await s.snapshot()).branches.find((b) => b.id === to)?.queue
  assert.equal(pending?.length, 1, send?.text)
  const [id] = pending ?? []
  const queued = await s.delivery(id)
  assert.equal(queued.state, 'queued')
  assert.deepEqual(queued.attachments, attachments)

  const before = provider.packets.length
  await s.control({ kind: 'drain', branch: to, guard: await s.guard(to, 'drain') })
  await s.idle()
  assert.equal((await s.delivery(id)).state, 'written')
  const [received] = await s.history({ current: to })
  assert.equal(received.messageId, id)
  assert.equal(received.text, '核对')
  assert.deepEqual(received.attachments, attachments)
  assert.equal(provider.packets.length, before + 1)
  const contents = JSON.stringify(provider.packets[before].messages)
  assert.ok(contents.includes(id))
  assert.ok(contents.includes(JSON.stringify('data:image/png;base64,' + screenshot)))
  assert.match(contents, /E417 synthetic/)
  assert.match(contents, /trace\.zip.*cannot be read/)
  assert.doesNotMatch(contents, new RegExp(foreign.id))
  assert.deepEqual(app.attachments.content(note.id).data, Buffer.from('E417 synthetic'))
})

test('Agent 分叉可只发附件，拒绝未知、跨工作区、重复和超量的附件 ID', async (t) => {
  const { s, from, to, calls, note, foreign, image } = await forwarding(t)
  const name = 'send_to_trees_branch'
  const missing = '00000000-0000-4000-8000-000000000000'
  calls.push(
    { name, id: 'missing', args: { to, message: { attachments: [note.id, missing] } } },
    { name, id: 'foreign', args: { to, message: { attachments: [foreign.id] } } },
    { name, id: 'duplicate', args: { to, message: { attachments: [note.id, note.id] } } },
    {
      name,
      id: 'tooMany',
      args: { to, message: { attachments: Array.from({ length: 21 }, (_, i) => 'file-' + i) } },
    },
    {
      name: 'fork_trees_branch',
      id: 'invalidFork',
      args: { from, name: '无效分支', task: { attachments: [note.id, foreign.id] } },
    },
    {
      name: 'fork_trees_branch',
      id: 'fork',
      args: { from, name: '截图', task: { attachments: [image.id] } },
    },
  )
  await s.send({ to: from.start, text: '转发', attachments: [image, note] })
  await s.idle()
  const snapshot = await s.snapshot()
  const fork = snapshot.branches.find((b) => b.name === '截图')
  assert.ok(fork)
  assert.equal(snapshot.branches.length, 3)
  assert.deepEqual((await s.history({ current: fork.id }))[0].attachments, [image])
  assert.deepEqual(snapshot.branches.find((b) => b.id === to)?.queue, [])
  const outputs = (await s.history({ current: from.start })).flatMap((r) => r.calls ?? [])
  assert.match(outputs.find((c) => c.id === 'missing')?.text ?? '', /invalid_attachment/)
  assert.match(outputs.find((c) => c.id === 'foreign')?.text ?? '', /invalid_attachment/)
  assert.match(outputs.find((c) => c.id === 'duplicate')?.text ?? '', /expected unique items/)
  assert.match(outputs.find((c) => c.id === 'tooMany')?.text ?? '', /expected at most 20/)
  assert.match(outputs.find((c) => c.id === 'invalidFork')?.text ?? '', /invalid_attachment/)
})

test('用户直接投递只带附件，拒绝伪造元数据，重复提交只排队一次且可取消', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-direct-'))
  const workspace = join(home, 'workspace')
  mkdirSync(workspace)
  const provider = capture(() => frames('收到'))
  const app = await boot(provider, home, workspace)
  t.after(async () => {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  })
  const s = await app.sessions.create({ name: '投递' })
  const branch = s.initialBranchId
  const { branchId: to } = await s.fork({ from: { start: branch } })
  await s.control({ kind: 'stop', branch: to, guard: await s.guard(to, 'stop') })
  const file = app.attachments.create({ name: 'report.txt', data: Buffer.from('合成数据') })
  const cmd = {
    kind: 'sendDirect' as const,
    branch,
    to,
    text: '',
    attachments: [file],
    guard: await s.guard(branch, 'sendDirect'),
    operationId: 'file-only',
  }
  const forged: typeof cmd = { ...cmd, attachments: [{ ...file, name: 'fake.txt' }] }
  await assert.rejects(s.control(forged), /invalid_attachment/)
  const receipt = await s.control(cmd)
  assert.deepEqual(await s.control(cmd), receipt)
  const queue = (await s.snapshot()).branches.find((b) => b.id === to)?.queue
  assert.equal(queue?.length, 1)
  const [messageId] = queue ?? []
  assert.deepEqual((await s.delivery(messageId)).attachments, [file])
  await s.control({
    kind: 'cancelDelivery',
    branch: to,
    messageId,
    guard: await s.guard(to, 'cancelDelivery', messageId),
  })
  assert.equal((await s.delivery(messageId)).state, 'cancelled')
  assert.equal(provider.packets.length, 0)
})

test('数据目录的 attachments 子目录可以是符号链接', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-attach-link-'))
  const workspace = join(home, 'workspace')
  const dataDir = join(home, 'data')
  const target = join(home, 'external-attachments')
  mkdirSync(workspace)
  mkdirSync(dataDir)
  mkdirSync(target)
  linkDirectory(target, join(dataDir, 'attachments'))
  const provider = capture(() => frames('收到'))
  const app = await openTrees({
    workspace,
    home,
    dataDir,
    trusted: true,
    connections: [{ id: 'A', ...fixture }],
    fetch: provider.fetch,
  })
  t.after(async () => {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  })
  const file = app.attachments.create({ name: 'note.txt', data: Buffer.from('linked') })
  assert.equal(app.attachments.content(file.id).data.toString(), 'linked')
  const view = await app.workspace()
  assert.deepEqual(readdirSync(target), [view.id])
  assert.ok(readdirSync(join(target, view.id)).includes(file.id + '.bin'))
})
