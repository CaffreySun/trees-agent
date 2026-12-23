import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { serve } from '../../src/server/http.ts'
import { savedLanguage } from '../../src/server/language.ts'
import { capture, fixture, frames } from '../support/completions.ts'

type Action = { kind: string; guard: string }
type Branch = { id: string; name: string; source: string; actions: Action[] }
type Snapshot = {
  sessionId: string
  initialBranchId: string
  epoch: string
  version: number
  branches: Branch[]
}
type HistoryLine = {
  id: string
  kind: string
  text: string
  segment: string
  source: string
  omittedRecords?: number
}

test('HTTP 请求语言决定默认名称和省略提示，显式偏好优先，切换后已保存文字不回译', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-i18n-http-')),
    workspace = join(home, 'project')
  mkdirSync(workspace)
  const f = capture(() => frames('Done'))
  const server = await serve(
    await openTrees({
      workspace,
      home,
      trusted: true,
      connections: [{ id: 'test', ...fixture }],
      fetch: f.fetch,
    }),
  )
  let secret = '',
    operations = 0
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const call = (path: string, method = 'GET', body?: unknown, language?: string) =>
    fetch(server.origin + '/v1/' + path, {
      method,
      headers: {
        origin: server.origin,
        Authorization: 'Bearer ' + secret,
        'Content-Type': 'application/json',
        ...(language ? { 'Accept-Language': language } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const ticket = new URLSearchParams(new URL(server.openUrl).hash.slice(1)).get('pair')
  const paired = await call('pair', 'POST', { ticket })
  assert.equal(paired.status, 200)
  secret = ((await paired.json()) as { token: string }).token
  const json = async <T>(response: Response): Promise<T> => {
    const text = await response.text()
    assert.equal(response.status, 200, text)
    return JSON.parse(text) as T
  }
  const snapshot = async (id: string) => json<Snapshot>(await call('sessions/' + id + '/snapshot'))
  const command = async (id: string, epoch: string, body: unknown, language?: string) =>
    json<{ messageId?: string; branchId?: string }>(
      await call(
        'sessions/' + id + '/commands',
        'POST',
        { sessionId: id, epoch, body, operationId: 'op-' + ++operations },
        language,
      ),
    )
  const idle = async (id: string) => (await server.app.sessions.open(id)).idle()
  const history = async (id: string, branch: string, language?: string) =>
    json<{ lines: HistoryLine[] }>(
      await call(
        'sessions/' + id + '/read',
        'POST',
        { kind: 'history', selection: { current: branch } },
        language,
      ),
    )
  const guardFor = async (id: string, branch: string, kind: string) => {
    const found = (await snapshot(id)).branches
      .find((b) => b.id === branch)
      ?.actions.find((a) => a.kind === kind)
    assert.ok(found, '缺少 ' + kind + ' 操作')
    return found.guard
  }
  const omit = async (id: string, branch: string, line: HistoryLine, language?: string) => {
    const guard = await guardFor(id, branch, 'replace')
    await command(
      id,
      (await snapshot(id)).epoch,
      {
        kind: 'replace',
        branch,
        mode: 'omit',
        range: {
          view: line.source,
          firstSegment: line.segment,
          lastSegment: line.segment,
          confirmed: true,
        },
        guard,
      },
      language,
    )
    await idle(id)
    return (await history(id, branch, language)).lines
  }

  // auto: the browser’s languages decide; unsupported languages fall back to English.
  const created = await json<Snapshot>(
    await call('sessions', 'POST', { name: 'Notes', operationId: 'create-en' }, 'fr-FR, en-US;q=0.8'),
  )
  const id = created.sessionId,
    branch = created.initialBranchId
  assert.equal(created.branches[0].name, 'Start')

  // Each request uses its own language; a saved name never changes afterwards.
  const zhFork = await command(
    id,
    created.epoch,
    { kind: 'forkSegment', branch, at: 'root', guard: await guardFor(id, branch, 'forkSegment') },
    'zh-CN,zh;q=0.9',
  )
  const enFork = await command(
    id,
    created.epoch,
    { kind: 'forkSegment', branch, at: 'root', guard: await guardFor(id, branch, 'forkSegment') },
    'en;q=0.9,zh;q=0.5',
  )
  const branches = (await snapshot(id)).branches
  assert.equal(branches.find((b) => b.id === branch)?.name, 'Start')
  assert.equal(branches.find((b) => b.id === zhFork.branchId)?.name, '分支 2')
  assert.equal(branches.find((b) => b.id === enFork.branchId)?.name, 'Branch 3')

  await command(id, created.epoch, { kind: 'send', to: branch, text: '总结一下。' }, 'zh-CN')
  await idle(id)
  const [first] = (await history(id, branch, 'zh-CN')).lines
  const zhOmitted = await omit(id, branch, first, 'zh-CN')
  assert.equal(zhOmitted[0].kind, 'omit')
  assert.equal(zhOmitted[0].text, '已主动省略 2 条记录，可查看原文')
  assert.equal(zhOmitted[0].omittedRecords, 2)

  const enBranch = enFork.branchId as string
  await command(id, created.epoch, { kind: 'send', to: enBranch, text: 'Summarize it.' }, 'en')
  await idle(id)
  const [firstEnglish] = (await history(id, enBranch, 'en')).lines
  const enOmitted = await omit(id, enBranch, firstEnglish, 'en')
  assert.equal(enOmitted[0].kind, 'omit')
  assert.equal(enOmitted[0].text, 'Records omitted: 2. Originals available.')
  assert.equal(enOmitted[0].omittedRecords, 2)

  // Attachments without a name and the preview fallback follow the request language.
  const upload = (language: string) =>
    fetch(server.origin + '/v1/attachments?name=&mime=' + encodeURIComponent('text/plain'), {
      method: 'POST',
      headers: {
        origin: server.origin,
        Authorization: 'Bearer ' + secret,
        'Content-Type': 'application/octet-stream',
        'Accept-Language': language,
      },
      body: Buffer.from('attachment body'),
    })
  const enAttachment = await json<{
    id: string
    name: string
    mime: string
    size: number
    kind: string
  }>(await upload('en'))
  assert.equal(enAttachment.name, 'Attachment')
  const zhAttachment = await json<{
    id: string
    name: string
    mime: string
    size: number
    kind: string
  }>(await upload('zh-CN'))
  assert.equal(zhAttachment.name, '附件')
  await command(
    id,
    created.epoch,
    { kind: 'send', to: enBranch, text: ' ', attachments: [enAttachment] },
    'en',
  )
  await idle(id)
  await command(
    id,
    created.epoch,
    { kind: 'send', to: zhFork.branchId, text: ' ', attachments: [zhAttachment] },
    'zh-CN',
  )
  await idle(id)
  const segmentation = async (source: string, language: string) =>
    json<{ segments: { preview: string }[] }>(
      await call('sessions/' + id + '/read', 'POST', { kind: 'segments', source }, language),
    )
  const enSource = (await snapshot(id)).branches.find((b) => b.id === enBranch)?.source as string
  const zhSource = (await snapshot(id)).branches.find((b) => b.id === zhFork.branchId)?.source as string
  assert.ok(
    (await segmentation(enSource, 'en')).segments.some((s) => s.preview === 'Attachments: Attachment'),
  )
  assert.ok((await segmentation(zhSource, 'zh-CN')).segments.some((s) => s.preview === '附件：附件'))

  // An explicit saved preference wins over Accept-Language in both directions.
  await json(await call('language', 'PUT', { value: 'en', revision: 0 }, 'zh-CN'))
  const forcedEnglish = await json<Snapshot>(
    await call('sessions', 'POST', { name: 'Forced', operationId: 'create-forced-en' }, 'zh-CN'),
  )
  assert.equal(forcedEnglish.branches[0].name, 'Start')
  await json(await call('language', 'PUT', { value: 'zh-CN', revision: 1 }, 'en'))
  const forcedChinese = await json<Snapshot>(
    await call('sessions', 'POST', { name: '强制', operationId: 'create-forced-zh' }, 'en-US'),
  )
  assert.equal(forcedChinese.branches[0].name, '起始分支')
  // Back to auto: Follow system uses the browser again, including quality weights.
  await json(await call('language', 'PUT', { value: 'reset', revision: 2 }, 'en'))
  assert.equal(
    ((await (await call('language', 'GET', undefined, 'en')).json()) as { value: string }).value,
    'auto',
  )
  const weighted = await json<Snapshot>(
    await call(
      'sessions',
      'POST',
      { name: 'Weighted', operationId: 'create-weighted' },
      'en;q=0.6, zh-CN;q=0.9',
    ),
  )
  assert.equal(weighted.branches[0].name, '起始分支')
})

test('读取终端语言偏好时不为孤立的 WAL 生成 -shm 文件', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-i18n-wal-')),
    workspace = join(home, 'project'),
    dataDir = join(home, 'trees'),
    copy = join(home, 'copy')
  mkdirSync(workspace)
  mkdirSync(copy)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const app = await openTrees({
    home,
    workspace,
    dataDir,
    trusted: true,
    connections: [{ id: 'test', ...fixture }],
  })
  await app.settings.setLanguage({ value: 'en', revision: 0 })
  await app.close()
  // A copied folder may contain a WAL without the shared-memory index that a
  // running service would have. Reading must not create one.
  copyFileSync(join(dataDir, 'catalog.db'), join(copy, 'catalog.db'))
  writeFileSync(join(copy, 'catalog.db-wal'), '')
  assert.equal(savedLanguage(copy), 'en')
  assert.equal(existsSync(join(copy, 'catalog.db-shm')), false)
  assert.equal(existsSync(join(copy, 'catalog.db-wal')), true)
})
