import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { serve } from '../../src/server/http.ts'
import { capture, fixture, frames } from '../support/completions.ts'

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
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const provider = capture(() => frames('已核对附件'))
  let app = await boot(provider, home, workspace)
  let server = await serve(app)
  t.after(async () => {
    await server.close()
    await app.close()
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
