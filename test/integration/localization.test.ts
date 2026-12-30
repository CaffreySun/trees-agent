import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import type { Line, Material } from '../../src/core/index.ts'
import type { Locale } from '../../src/i18n/types.ts'
import { materialMessages } from '../../src/pi/transcript.ts'
import { type AppOptions, openTrees } from '../../src/sdk/index.ts'
import { capture, fixture, frames } from '../support/completions.ts'
import { active, until } from '../support/gated.ts'

async function localizedApp(t: TestContext, options: Pick<AppOptions, 'fetch' | 'locale'>) {
  const home = mkdtempSync(join(tmpdir(), 'trees-localized-')),
    workspace = join(home, 'project')
  mkdirSync(workspace)
  const app = await openTrees({
    home,
    workspace,
    trusted: true,
    connections: [{ id: 'local', ...fixture }],
    ...options,
  })
  t.after(async () => {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  })
  return app
}

function line(overrides: Partial<Line>): Line {
  return {
    id: 'record',
    node: 'node',
    source: 'source',
    segment: 'segment',
    branch: 'branch',
    kind: 'omit',
    created: 0,
    text: '',
    ...overrides,
  }
}

// Stream a tool call in two parts so the running response stays in the
// “preparing tool arguments” phase until the test releases the rest.
function heldToolCall(released: Promise<void>) {
  const chunk = (delta: unknown, finish: string | null = null) =>
    'data: ' +
    JSON.stringify({
      id: 'c',
      object: 'chat.completion.chunk',
      model: 'fixture',
      created: 12,
      choices: [{ index: 0, delta, finish_reason: finish }],
    }) +
    '\n\n'
  const head =
    chunk({ role: 'assistant' }) +
    chunk({
      tool_calls: [
        {
          index: 0,
          id: 'call-0',
          type: 'function',
          function: { name: 'read_tree', arguments: '{"target":' },
        },
      ],
    })
  const tail =
    chunk({
      tool_calls: [{ index: 0, function: { arguments: '{"record":"missing"}}' } }],
    }) +
    chunk({}, 'tool_calls') +
    'data: [DONE]\n\n'
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(head))
      released.then(() => {
        controller.enqueue(encoder.encode(tail))
        controller.close()
      })
    },
  })
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
}

test('直接调用 SDK 默认生成中文名称和提示，显式 locale 时生成并保存英文文字', async (t) => {
  const f = capture(() => frames('Done'))
  const app = await localizedApp(t, { fetch: f.fetch })
  const chinese = await app.sessions.create({ name: '中文' })
  const to = chinese.initialBranchId
  assert.equal((await chinese.snapshot()).branches[0].name, '起始分支')
  const fork = await chinese.fork({ from: { start: to } })
  const chineseBranches = (await chinese.snapshot()).branches
  assert.equal(chineseBranches.find((b) => b.id === fork.branchId)?.name, '分支 2')

  const english = await app.sessions.create({ name: 'English' }, 'en')
  const en = english.initialBranchId
  assert.equal((await english.snapshot()).branches[0].name, 'Start')
  const enFork = await english.fork({ from: { start: en } }, 'en')
  assert.equal(
    (await english.snapshot()).branches.find((b) => b.id === enFork.branchId)?.name,
    'Branch 2',
  )

  // Omission notices save their text in the language of the confirming request.
  await english.send({ to: en, text: 'Keep the original.' })
  await english.idle()
  const [first] = await english.history({ current: en })
  await english.control(
    {
      kind: 'replace',
      branch: en,
      mode: 'omit',
      range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
      guard: await english.guard(en, 'replace'),
    },
    'en',
  )
  const omitted = await english.history({ current: en })
  assert.equal(omitted[0].kind, 'omit')
  assert.equal(omitted[0].text, 'Records omitted: 2. Originals available.')
  assert.equal(omitted[0].omittedRecords, 2)

  await chinese.send({ to, text: '保留原文。' })
  await chinese.idle()
  const [zhFirst] = await chinese.history({ current: to })
  await chinese.control({
    kind: 'replace',
    branch: to,
    mode: 'omit',
    range: { view: zhFirst.source, firstSegment: zhFirst.segment, lastSegment: zhFirst.segment },
    guard: await chinese.guard(to, 'replace'),
  })
  const zhOmitted = await chinese.history({ current: to })
  assert.equal(zhOmitted[0].text, '已主动省略 2 条记录，可查看原文')
  assert.equal(zhOmitted[0].omittedRecords, 2)

  // Uploads without a name use the default label of the creating request.
  const data = Buffer.from('attachment body')
  const named = app.attachments.create({ name: '', mime: 'text/plain', data }, 'en')
  assert.equal(named.name, 'Attachment')
  const unnamed = app.attachments.create({ name: '', mime: 'text/plain', data })
  assert.equal(unnamed.name, '附件')
})

test('宿主切换语言后新生成的名称跟随，已保存的名称和提示不回译', async (t) => {
  const language = { current: 'en' as Locale }
  const f = capture(() => frames('Done'))
  const app = await localizedApp(t, { fetch: f.fetch, locale: () => language.current })
  const s = await app.sessions.create({ name: 'Live' })
  const to = s.initialBranchId
  assert.equal((await s.snapshot()).branches[0].name, 'Start')
  language.current = 'zh-CN'
  await s.send({ to, text: '跟着界面语言。' })
  await s.idle()
  const [first] = await s.history({ current: to })
  await s.control({
    kind: 'replace',
    branch: to,
    mode: 'omit',
    range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
    guard: await s.guard(to, 'replace'),
  })
  const lines = await s.history({ current: to })
  assert.equal(lines[0].text, '已主动省略 2 条记录，可查看原文')
  const fork = await s.fork({ from: { start: to } })
  const branches = (await s.snapshot()).branches
  assert.equal(branches[0].name, 'Start')
  assert.equal(branches.find((b) => b.id === fork.branchId)?.name, '分支 2')
})

test('模型始终读到英文省略提示，旧中文记录和英文记录都转为同一句', () => {
  const material = (records: Line[]): Material => ({
    purpose: 'summary',
    model: 'fixture',
    branch: 'branch',
    selection: records.map((r) => r.id),
    records,
  })
  const recordsOf = (records: Line[]) => {
    const [, message] = materialMessages(material(records))
    return (JSON.parse(String(message.content)) as { records: { text: string }[] }).records
  }
  // A record saved before the count was stored only carries the Chinese notice.
  const legacy = line({ text: '已主动省略 3 条记录，可查看原文' })
  const saved = line({ text: 'Records omitted: 6. Originals available.', omittedRecords: 6 })
  const chineseSaved = line({ text: '已主动省略 4 条记录，可查看原文', omittedRecords: 4 })
  const message = line({ kind: 'message', text: '已主动省略 3 条记录，可查看原文' })
  const odd = line({ text: '自定义省略说明' })
  assert.deepEqual(
    recordsOf([legacy, saved, chineseSaved, message, odd]).map((r) => r.text),
    [
      'Records omitted: 3. Originals available.',
      'Records omitted: 6. Originals available.',
      'Records omitted: 4. Originals available.',
      '已主动省略 3 条记录，可查看原文',
      '自定义省略说明',
    ],
  )
})

test('中英文省略记录在后续请求里都以英文提示交给模型，历史记录保持保存时的文字', async (t) => {
  const f = capture(() => frames('Done'))
  const app = await localizedApp(t, { fetch: f.fetch })
  const s = await app.sessions.create({ name: 'Notices' })
  const to = s.initialBranchId
  await s.send({ to, text: 'Keep the original for reference.' })
  await s.idle()
  const [first] = await s.history({ current: to })
  await s.control({
    kind: 'replace',
    branch: to,
    mode: 'omit',
    range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
    guard: await s.guard(to, 'replace'),
  })
  const notice = '已主动省略 2 条记录，可查看原文'
  await s.send({ to, text: notice })
  await s.idle()
  const [, zhNotice, request] = f.packets[1].messages
  assert.equal(JSON.parse(zhNotice.content).text, 'Records omitted: 2. Originals available.')
  assert.equal(JSON.parse(request.content).text, notice)
  assert.equal((await s.history({ current: to }))[0].text, notice)

  const fork = await s.fork({ from: { start: to } }, 'en')
  await s.send({ to: fork.branchId, text: 'Report the count.' })
  await s.idle()
  const [reply] = await s.history({ current: fork.branchId })
  await s.control(
    {
      kind: 'replace',
      branch: fork.branchId,
      mode: 'omit',
      range: { view: reply.source, firstSegment: reply.segment, lastSegment: reply.segment },
      guard: await s.guard(fork.branchId, 'replace'),
    },
    'en',
  )
  const before = f.packets.length
  await s.send({ to: fork.branchId, text: 'Continue.' })
  await s.idle()
  const packets = f.packets.slice(before)
  const english = packets
    .flatMap((packet) => packet.messages)
    .filter((m) => m.role === 'user' && m.content.includes('"kind":"omit"'))
  assert.ok(english.length >= 1)
  for (const user of english) {
    assert.equal(JSON.parse(user.content).text, 'Records omitted: 2. Originals available.')
  }
  assert.equal(
    (await s.history({ current: fork.branchId }))[0].text,
    'Records omitted: 2. Originals available.',
  )
})

test('工具调用准备阶段的进度文字跟随界面语言，切换后新响应使用新语言', async (t) => {
  const language = { current: 'en' as Locale }
  const first = Promise.withResolvers<void>(),
    second = Promise.withResolvers<void>()
  let calls = 0
  const f = capture(() => {
    calls++
    if (calls === 1) return heldToolCall(first.promise)
    if (calls === 2) return frames('All done.')
    if (calls === 3) return heldToolCall(second.promise)
    return frames('All done again.')
  })
  const app = await localizedApp(t, { fetch: f.fetch, locale: () => language.current })
  const s = await app.sessions.create({ name: 'Activity' })
  const to = s.initialBranchId
  await s.send({ to, text: 'Run a tool.' })
  await active(s, to)
  const preparing = await until(async () => {
    const last = (await s.history({ current: to })).at(-1)
    return last?.inProgress && last.activity ? last : undefined
  }, 'preparing tools')
  assert.equal(preparing.activity, 'Preparing tool arguments')
  first.resolve()
  await s.idle()
  assert.equal(calls, 2)

  language.current = 'zh-CN'
  await s.send({ to, text: '再运行一次。' })
  await active(s, to)
  const zhPreparing = await until(async () => {
    const last = (await s.history({ current: to })).at(-1)
    return last?.inProgress && last.activity ? last : undefined
  }, '准备工具参数')
  assert.equal(zhPreparing.activity, '准备工具参数')
  second.resolve()
  await s.idle()
  assert.equal(calls, 4)
})
