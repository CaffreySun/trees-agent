import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, type TestContext, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { TreesError } from '../../src/core/index.ts'
import { openTrees } from '../../src/sdk/index.ts'
import { capture, fixture, frames } from '../support/completions.ts'
import { linkDirectory, linkFile } from '../support/links.ts'

test('网关前缀后的完整模型名借用参考窗口估算容量，配置状态和参考来源保持区分', async (t) => {
  const options = env(t)
  const app = await openTrees({
    ...options,
    connections: [
      { ...fixture, id: 'flash', model: 'demo-lab/deepseek-v4.1-flash', contextWindow: undefined },
      { ...fixture, id: 'astra', model: 'codex/gpt-6.3-astra', contextWindow: undefined },
      { ...fixture, id: 'other', model: 'gateway/gpt-6.3-astra-test', contextWindow: undefined },
      { ...fixture, id: 'explicit', model: 'gateway/gpt-6-luna', contextWindow: 32000 },
    ],
  })
  t.after(() => app.close())
  const [flash, astra, other, explicit] = (await app.workspace()).connections
  assert.deepEqual(flash.windowReference, { provider: 'OpenRouter', window: 1048576 })
  assert.deepEqual(astra.windowReference, { provider: 'OpenAI', window: 272000 })
  assert.equal(other.windowReference, undefined)
  assert.equal(explicit.contextWindow, 32000)
  assert.equal(explicit.windowReference, undefined)
  assert.equal(flash.contextWindow, undefined)
  const session = await app.sessions.create({ name: '容量', model: 'flash' })
  const measured = await session.contextUsage(session.initialBranchId)
  assert.ok(measured.input)
  assert.equal(measured.window, 1048576)
  assert.equal(measured.reserve, fixture.maxTokens)
  const unknown = await app.sessions.create({ name: '未知', model: 'other' })
  assert.equal((await unknown.contextUsage(unknown.initialBranchId)).window, undefined)
  const configured = await app.sessions.create({ name: '配置', model: 'explicit' })
  assert.equal((await configured.contextUsage(configured.initialBranchId)).window, 32000)
})

test('未填写窗口但匹配参考窗口时，自动省略较早的工具结果腾出请求空间', async (t) => {
  const options = env(t)
  const file = join(options.workspace, 'big.txt')
  writeFileSync(
    file,
    Array.from({ length: 200 }, (_, i) => String(i).padStart(6, '0') + 'x'.repeat(993)).join('\n'),
  )
  const f = capture((_, i) =>
    i < 5
      ? frames('', [
          { name: 'read', id: 'read-' + i, args: { path: 'big.txt', offset: 1 + i * 40, limit: 40 } },
        ])
      : frames('读完了'),
  )
  const app = await openTrees({
    ...options,
    connections: [
      { ...fixture, id: 'ref', model: 'org/gpt-4o', contextWindow: undefined, maxTokens: 2048 },
    ],
    pageChars: 50000,
    fetch: f.fetch,
  })
  t.after(() => app.close())
  const session = await app.sessions.create({ name: '省略', model: 'ref' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: '依次读取测试文件' })
  await session.idle()
  const before = (await session.history({ current: branch })).filter((r) => r.calls?.length)
  assert.equal(before.length, 5)
  assert.ok(before.every((r) => r.calls?.every((c) => !c.omitted)))
  await session.send({ to: branch, text: 'y'.repeat(70_000) })
  await session.idle()
  const after = (await session.history({ current: branch })).filter((r) => r.calls?.length)
  assert.equal(after[0].calls?.[0].omitted, true)
  const packet = JSON.stringify(f.packets.at(-1))
  assert.match(packet, /Successful result omitted/)
  assert.equal(f.packets.length, 7)
})

test('未填写窗口但匹配参考窗口时，接近上限仍会先自动摘要压缩再推进请求', async (t) => {
  const f = capture(() => frames('答复'))
  const app = await openTrees({
    ...env(t),
    connections: [
      { ...fixture, id: 'ref', model: 'org/gpt-4o', contextWindow: undefined, maxTokens: 2048 },
    ],
    fetch: f.fetch,
  })
  t.after(() => app.close())
  const session = await app.sessions.create({ name: '压缩', model: 'ref' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: 'a'.repeat(100_000) })
  await session.idle()
  assert.equal(f.packets.length, 1)
  await session.send({ to: branch, text: 'b'.repeat(170_000) })
  await session.idle()
  assert.equal(
    (await session.replacements(branch)).some((x) => x.automatic),
    true,
  )
  assert.equal((await session.history({ current: branch }))[0].kind, 'summary')
  assert.equal(f.packets.length, 3)
  assert.equal(f.packets[1].tools, undefined)
})

test('未填写窗口但匹配参考窗口时，估算超限按现有规则暂停分支且不照常发送请求', async (t) => {
  const f = capture(() => frames('不应该发送'))
  const app = await openTrees({
    ...env(t),
    connections: [
      { ...fixture, id: 'ref', model: 'org/gpt-4o', contextWindow: undefined, maxTokens: 2048 },
    ],
    fetch: f.fetch,
  })
  t.after(() => app.close())
  const session = await app.sessions.create({ name: '超限', model: 'ref' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: 'z'.repeat(300_000) })
  await session.idle()
  const stopped = (await session.snapshot()).branches[0]
  assert.equal(stopped.stopped, 'queue_overflow')
  assert.ok(stopped.overflow?.limit)
  assert.equal(stopped.queue.length, 1)
  assert.equal(f.packets.length, 0)
})

test('匹配不到参考窗口时不压缩也不按未知窗口判为超限', async (t) => {
  const f = capture(() => frames('收到'))
  const app = await openTrees({
    ...env(t),
    connections: [
      { ...fixture, id: 'other', model: 'gateway/gpt-6.3-astra-test', contextWindow: undefined },
    ],
    fetch: f.fetch,
  })
  t.after(() => app.close())
  const session = await app.sessions.create({ name: '未知', model: 'other' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: 'x'.repeat(300_000) })
  await session.idle()
  assert.equal(f.packets.length, 1)
  assert.equal((await session.snapshot()).branches[0].stopped, undefined)
  assert.equal((await session.contextUsage(branch)).window, undefined)
  assert.equal((await session.replacements(branch)).length, 0)
})

test('直接修改自定义模型，不影响同组密钥、默认模型、其他连接和原会话，重启后保留连接和密钥', async (t) => {
  const options = { ...env(t), connections: [] }
  const open = () => openTrees(options)
  let app = await open()
  t.after(() => app.close())
  const flash = 'demo-lab/deepseek-v4.1-flash'
  const version = (await app.workspace()).version
  await app.settings.addConnections({
    provider: 'DemoGW',
    baseUrl: 'http://127.0.0.1:1234/v1',
    version,
    remember: true,
    apiKey: 'saved-for-edit',
    models: [
      { id: 'flash', model: flash, maxTokens: 4096 },
      { id: 'astra', model: 'org/gpt-6.3-astra', maxTokens: 4096 },
    ],
  })
  const session = await app.sessions.create({ name: '保留会话', model: 'flash' })
  const before = await app.workspace()
  const change = {
    id: 'flash',
    version: before.version,
    reasoning: 'default' as const,
    maxTokens: 8000,
    contextWindow: 32000,
    baseUrl: 'http://127.0.0.1:4321/v1/',
  }
  await app.settings.editModel(change)
  const after = await app.workspace()
  const [first, second] = after.connections
  assert.ok(first.available && second.available && first.shared === 2 && first.group === second.group)
  assert.equal(first.model, flash)
  assert.equal(first.baseUrl, 'http://127.0.0.1:4321/v1')
  assert.equal(second.baseUrl, 'http://127.0.0.1:1234/v1')
  assert.notEqual(first.modelTarget, before.connections[0].modelTarget)
  assert.equal(first.contextWindow, 32000)
  assert.deepEqual(first.levels, [])
  assert.deepEqual(second, before.connections[1])
  assert.equal(before.model, after.model)
  await assert.rejects(app.settings.editModel(change), /settings_changed/)
  await assert.rejects(
    app.settings.editModel({ ...change, version: after.version, maxTokens: 40000 }),
    /invalid_limit/,
  )
  assert.equal((await app.workspace()).version, after.version)
  assert.ok(readFileSync(join(options.dataDir, 'settings.json'), 'utf8').includes('saved-for-edit'))
  await app.close()
  app = await open()
  const reopened = await app.workspace()
  assert.equal(reopened.connections[0].baseUrl, 'http://127.0.0.1:4321/v1')
  assert.equal(reopened.connections[0].shared, 2)
  assert.deepEqual(reopened.connections[0].levels, [])
  assert.equal(reopened.connections[0].available, true)
  assert.equal((await (await app.sessions.open(session.id)).snapshot()).branches[0].model, 'flash')
  await app.settings.editModel({ ...change, version: reopened.version, reasoning: undefined })
  assert.deepEqual((await app.workspace()).connections[0].levels, ['off', 'low', 'high', 'max'])
})

test('自定义连接修改服务地址后保留密钥，下一次请求使用新地址', async (t) => {
  const requests: { url: string; auth: string | null }[] = []
  const options = { ...env(t), connections: [] }
  const app = await openTrees({
    ...options,
    fetch: async (url, init) => {
      requests.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') })
      return frames('完成')
    },
  })
  t.after(() => app.close())
  const added = await app.settings.addConnection(
    {
      id: 'custom',
      provider: 'DemoGW',
      model: 'alias',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: 'sk-custom-test',
      maxTokens: 4096,
    },
    true,
  )
  assert.equal(added.connections[0].available, true)
  const edited = await app.settings.editModel({
    id: 'custom',
    version: added.version,
    baseUrl: 'http://relay.local:4321/v1/',
    maxTokens: 4096,
  })
  assert.equal(edited.connections[0].baseUrl, 'http://relay.local:4321/v1')
  assert.equal(edited.connections[0].available, true)
  const session = await app.sessions.create({ name: '新地址', model: 'custom' })
  await session.send({ to: session.initialBranchId, text: '确认' })
  await session.idle()
  assert.deepEqual(requests, [
    { url: 'http://relay.local:4321/v1/chat/completions', auth: 'Bearer sk-custom-test' },
  ])
  assert.equal((await session.history({ current: session.initialBranchId })).at(-1)?.text, '完成')
})

test('自动重试次数、间隔重启后有效，次数为零立即保留失败，恢复后不重复写入消息', async (t) => {
  const options = env(t)
  const f = capture((_, i) => (i === 2 ? frames('已恢复') : new Response('busy', { status: 503 })))
  const open = () => openTrees({ ...options, fetch: f.fetch })
  let app = await open()
  t.after(() => app.close())
  const { version, retry } = await app.workspace()
  assert.deepEqual(retry, { count: 3, interval: 3 })
  for (const value of [
    { count: -1, interval: 1 },
    { count: 3, interval: 0 },
    { count: 0.5, interval: 1 },
    { count: 4, interval: 301 },
  ]) {
    await assert.rejects(app.settings.setRetry(value, version), /invalid_retry/)
  }
  await app.settings.setRetry({ count: 0, interval: 1 }, version)
  await assert.rejects(app.settings.setRetry({ count: 1, interval: 1 }, version), /settings_changed/)
  await app.close()
  app = await open()
  assert.deepEqual((await app.workspace()).retry, { count: 0, interval: 1 })
  const s = await app.sessions.create({ name: '验证恢复' })
  const branch = s.initialBranchId
  await s.send({ to: branch, text: '继续' })
  await s.idle()
  assert.equal(f.packets.length, 1)
  assert.equal((await s.snapshot()).branches[0].state, 'stopped')
  await app.settings.setRetry({ count: 1, interval: 1 }, (await app.workspace()).version)
  await s.control({ kind: 'continue', branch, guard: await s.guard(branch, 'continue') })
  await s.idle()
  assert.equal(f.packets.length, 3)
  assert.deepEqual(
    (await s.history({ current: branch })).map((l) => l.text),
    ['继续', '已恢复'],
  )
})

// Test hooks run in registration order. On Windows the later app.close()
// hooks must finish before any SQLite files can be removed.
const homes: string[] = []
after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true })
})
function env(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'trees-app-')),
    workspace = join(home, 'project'),
    dataDir = join(home, 'trees')
  t.after(() => {
    homes.push(home)
  })
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'AGENTS.md'), '约定测试')
  return { home, workspace, dataDir, trusted: true, connections: [{ id: 'local', ...fixture }] }
}

test('技能正文随发送保存，排队期间更新、重开、分叉与删除文件不改变原消息', async (t) => {
  const options = env(t)
  const dir = join(options.workspace, '.agents/skills/check')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'SKILL.md')
  const update = (rule: string) =>
    writeFileSync(file, '---\nname: 复核\ndescription: 核对\n---\n' + rule)
  update('只检查金额')
  const provider = capture(() => frames('收到'))
  const boot = () => openTrees({ ...options, readOnly: true, fetch: provider.fetch })
  let app = await boot()
  t.after(() => app.close())
  const key = (await app.workspace()).skills[0].id
  let session = await app.sessions.create({ name: '技能版本' })
  const branch = session.initialBranchId
  await session.control({ branch, kind: 'stop', guard: await session.guard(branch, 'stop') })
  const input = { to: branch, text: '昨天的任务', skills: [key], operationId: 'selected' }
  const queued = await session.send(input)
  await session.idle()
  assert.equal((await session.delivery(queued.messageId)).state, 'queued')
  assert.doesNotMatch(JSON.stringify(await session.delivery(queued.messageId)), /只检查金额/)
  assert.doesNotMatch(JSON.stringify(await app.workspace()), /只检查金额/)
  update('只检查日期')
  await app.close()
  app = await boot()
  session = await app.sessions.open(session.id)
  const latest = (await app.workspace()).skills[0].id
  assert.notEqual(latest, key)
  await session.control({ branch, kind: 'drain', guard: await session.guard(branch, 'drain') })
  await session.idle()
  const sent = (index: number) => JSON.stringify(provider.packets[index]?.messages)
  assert.equal(provider.packets.length, 1)
  assert.match(sent(0), /只检查金额/)
  assert.doesNotMatch(sent(0), /只检查日期/)
  const [first, reply] = await session.history({ current: branch })
  const turn = await session.turn(reply.id)
  assert.deepEqual(turn.lines[0].skills, [key])
  assert.doesNotMatch(JSON.stringify([first, turn]), /只检查金额|只检查日期/)
  const fork = await session.fork({ from: { current: branch, record: reply.id } })
  await session.send({ to: fork.branchId, text: '普通消息' })
  await session.idle()
  assert.match(sent(1), /只检查金额/)
  assert.doesNotMatch(sent(1), /只检查日期/)
  // Selections from before and after a file edit still name one skill.
  await session.send({ to: branch, text: '今天的任务', skills: [key, latest] })
  await session.idle()
  assert.deepEqual((await session.history({ current: branch }))[2].skills, [latest])
  const users = provider.packets[2].messages.filter((m) => m.role === 'user')
  assert.match(users[0].content, /只检查金额/)
  assert.doesNotMatch(users[0].content, /只检查日期/)
  assert.match(users[1].content, /只检查日期/)
  assert.doesNotMatch(users[1].content, /只检查金额/)
  assert.doesNotMatch(provider.packets[2].messages[0].content, /只检查金额|只检查日期/)
  rmSync(file)
  assert.deepEqual(await session.send(input), queued)
  await session.send({ to: branch, text: '继续' })
  await session.idle()
  assert.match(sent(3), /只检查金额.*只检查日期/)
  assert.equal((await session.snapshot()).branches[0].queue.length, 0)
  await session.control({
    branch,
    kind: 'replace',
    mode: 'omit',
    guard: await session.guard(branch, 'replace'),
    range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
  })
  await session.send({ to: branch, text: '只保留第二版' })
  await session.idle()
  assert.doesNotMatch(sent(4), /只检查金额/)
  assert.match(sent(4), /只检查日期/)
})

for (const [stage, damage] of [
  ['queued', '缺少正文'],
  ['written', '缺少正文'],
  ['queued', '正文与版本不符'],
  ['queued', '多出正文'],
  ['history', '历史丢失技能编号'],
  ['history', '历史记录多出技能正文'],
] as const) {
  test(`重开前核对所选技能，拒绝恢复且不改写本地记录 · ${stage} ${damage}`, async (t) => {
    const { DatabaseSync } = await import('node:sqlite')
    const options = env(t)
    const dir = join(options.workspace, '.agents/skills/review@team')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'SKILL.md')
    writeFileSync(file, '按当时的规则执行')
    const provider = capture(() => frames('已完成'))
    const boot = () => openTrees({ ...options, fetch: provider.fetch })
    let app = await boot()
    t.after(() => app.close())
    const session = await app.sessions.create({ name: '技能快照' })
    const branch = session.initialBranchId
    const [{ id }] = (await app.workspace()).skills
    const written = stage !== 'queued'
    if (!written)
      await session.control({ branch, kind: 'stop', guard: await session.guard(branch, 'stop') })
    const msg = await session.send({ to: branch, text: '执行', skills: [id] })
    await session.idle()
    const table = stage === 'history' ? 'records' : 'deliveries'
    const key = table === 'records' ? (await session.history({ current: branch }))[0].id : msg.messageId
    await app.close()
    const path = join(options.dataDir, 'sessions', session.id, 'state.db')
    const db = new DatabaseSync(path)
    const inspect = (db: InstanceType<typeof DatabaseSync>) => ({
      version: db.prepare('SELECT version FROM meta').get()?.version,
      entries: db.prepare('SELECT kind,key,data FROM entries ORDER BY rowid').all(),
    })
    const value = JSON.parse(
      String(db.prepare('SELECT data FROM entries WHERE kind=? AND key=?').get(table, key)?.data),
    )
    if (damage === '历史丢失技能编号') delete value.skills
    else if (damage === '历史记录多出技能正文') value.skillBodies = { [id]: '不应出现在历史里' }
    else {
      assert.equal(value.skillBodies[id], '按当时的规则执行')
      if (damage === '缺少正文') delete value.skillBodies
      else if (damage === '正文与版本不符') value.skillBodies[id] = '被替换的规则'
      else value.skillBodies.extra = '无关内容'
    }
    assert.equal(
      db
        .prepare('UPDATE entries SET data=? WHERE kind=? AND key=?')
        .run(JSON.stringify(value), table, key).changes,
      1,
    )
    const before = inspect(db)
    db.close()
    writeFileSync(file, '磁盘上的新规则')
    app = await boot()
    await assert.rejects(app.sessions.open(session.id), { code: 'corrupt_skill' })
    assert.equal(provider.packets.length, written ? 1 : 0)
    const after = new DatabaseSync(path, { readOnly: true })
    try {
      assert.deepEqual(inspect(after), before)
    } finally {
      after.close()
    }
  })
}

test('技能超过 1 MiB 只跳过该文件，排队中的原任务、普通消息和其他技能仍能执行', async (t) => {
  const options = env(t)
  const dir = join(options.workspace, '.agents/skills')
  for (const name of ['large', 'other']) mkdirSync(join(dir, name), { recursive: true })
  const file = join(dir, 'large/SKILL.md')
  writeFileSync(file, '保留原始规则')
  writeFileSync(join(dir, 'other/SKILL.md'), '其他技能正文')
  const provider = capture(() => frames('收到'))
  const boot = () => openTrees({ ...options, readOnly: true, fetch: provider.fetch })
  let app = await boot()
  t.after(() => app.close())
  const [large, other] = (await app.workspace()).skills
  let session = await app.sessions.create({ name: '超限技能' })
  const branch = session.initialBranchId
  await session.control({ branch, kind: 'stop', guard: await session.guard(branch, 'stop') })
  await session.send({ to: branch, text: '已排队', skills: [large.id] })
  await session.idle()
  await app.close()

  writeFileSync(file, '大'.repeat(350_000))
  app = await boot()
  session = await app.sessions.open(session.id)
  await session.control({ branch, kind: 'drain', guard: await session.guard(branch, 'drain') })
  await session.idle()
  assert.equal(provider.packets.length, 1)
  assert.match(JSON.stringify(provider.packets[0].messages), /保留原始规则/)
  assert.deepEqual((await app.workspace()).skills, [other])
  await assert.rejects(session.send({ to: branch, text: '旧草稿', skills: [large.id] }), {
    code: 'missing_skill',
  })
  await session.send({ to: branch, text: '普通消息' })
  await session.idle()
  await session.send({ to: branch, text: '仍然可用', skills: [other.id] })
  await session.idle()
  assert.equal(provider.packets.length, 3)
  assert.match(JSON.stringify(provider.packets[2].messages), /其他技能正文/)
  assert.doesNotMatch(JSON.stringify(provider.packets), /旧草稿|大大大/)
  writeFileSync(file, Buffer.alloc(1024 * 1024, 'a'))
  assert.equal((await app.workspace()).skills.length, 2)
  writeFileSync(file, Buffer.alloc(1024 * 1024 + 1, 'a'))
  assert.deepEqual((await app.workspace()).skills, [other])
})

test('同名技能只读原来源的版本，分叉任务随消息使用，未选择的任务不注入正文', async (t) => {
  const options = env(t)
  for (const directory of [options.home, options.workspace]) {
    const dir = join(directory, '.agents/skills/review')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'SKILL.md'),
      '---\nname: 复核\ndescription: 核对\n---\n' +
        (directory === options.home ? '全局正文' : '项目正文'),
    )
  }
  const f = capture(() => frames('已复核'))
  const app = await openTrees({ ...options, readOnly: true, fetch: f.fetch })
  t.after(() => app.close())
  const s = await app.sessions.create({ name: '选择来源' })
  const skill = (await app.workspace()).skills.find((x) => x.source === 'project')
  assert.ok(skill)
  const start = s.initialBranchId
  await s.fork({ from: { start }, task: { text: '带技能', skills: [skill.id] } })
  await s.idle()
  assert.match(JSON.stringify(f.packets[0].messages.filter((m) => m.role === 'user')), /项目正文/)
  assert.doesNotMatch(JSON.stringify(f.packets[0]), /全局正文/)
  rmSync(join(options.workspace, '.agents/skills/review/SKILL.md'))
  await assert.rejects(s.send({ to: start, text: '不能跳到全局', skills: [skill.id] }))
  await s.send({ to: start, text: '普通对话' })
  await s.idle()
  assert.doesNotMatch(JSON.stringify(f.packets[1]), /全局正文|项目正文/)
})

test('普通对话先说明会话树和分工，提到分支不等于投递，未发生的异常不占用指引', async (t) => {
  const f = capture(() => frames('周六读书会'))
  const app = await openTrees({ ...env(t), readOnly: true, fetch: f.fetch })
  t.after(() => app.close())
  const s = await app.sessions.create({ name: '选题' })
  const to = s.initialBranchId
  const { branchId } = await s.fork({ from: { start: to }, name: '海报' })
  await s.send({ to, text: '帮我给读书会想个主题。', mentions: [{ kind: 'branch', id: branchId }] })
  await s.idle()
  const [system, user] = f.packets[0].messages
  assert.equal(system.role, 'system')
  const current = (await s.snapshot()).branches.find((b) => b.id === to)
  assert.ok(current)
  assert.ok(system.content.includes('Current conversation branch ' + current.name + ' (' + to + ')'))
  assert.match(system.content, /conversation tree tools as needed/)
  assert.match(system.content, /language.*each reply.*deliverable/i)
  assert.match(system.content, /language of the user's current request/)
  assert.match(system.content, /language.*delegat/i)
  assert.match(system.content, /verbatim/i)
  assert.match(system.content, /project AGENTS\.md\n约定测试/)
  const builtIn = system.content
    .replace((await app.workspace()).root, '')
    .replace(current.name, '')
    .replace('约定测试', '')
  assert.doesNotMatch(builtIn, /\p{Script=Han}/u)
  assert.doesNotMatch(
    system.content,
    /coding assistant|only when explicitly requested|record_replaced|page\.expired|truncated|attachment/i,
  )
  assert.match(system.content, /conversation tree.*context of this branch/)
  assert.match(system.content, /forking.*does not create or switch Git branches/i)
  assert.match(system.content, /messag.*conversation tree tools.*check Git/)
  assert.match(system.content, /create or switch.*ask.*conversation branch.*Git branch.*before.*tool/)
  assert.match(system.content, /Git project.*name alone.*ambiguous/i)
  assert.match(
    system.content,
    /[Oo]nly conversation branches can receive messages.*without.*asking again/,
  )
  assert.match(system.content, /inherits.*fork point/)
  assert.match(system.content, /Checking.*progress.*neither notifies.*nor starts/)
  assert.match(system.content, /only to forward.*once.*extra messages/)
  assert.match(system.content, /check_delivery.*written.*complete/)
  assert.match(system.content, /share.*files/)
  assert.match(system.content, /mentions.*target/)
  assert.equal(JSON.parse(user.content).text, '帮我给读书会想个主题。')
  assert.deepEqual(JSON.parse(user.content).mentions, [{ kind: 'branch', id: branchId }])
})

test('系统提示带分支名和标识，改名后下一次请求更新，新分支首条输入说明继承历史', async (t) => {
  const f = capture(() => frames('收到'))
  const app = await openTrees({ ...env(t), readOnly: true, fetch: f.fetch })
  t.after(() => app.close())
  const s = await app.sessions.create({ name: '分支身份' })
  const a = s.initialBranchId
  await s.send({ to: a, text: '先讨论' })
  await s.idle()
  const initial = (await s.snapshot()).branches.find((b) => b.id === a)
  assert.ok(initial)
  assert.ok(
    f.packets[0].messages[0].content.includes(
      'Current conversation branch ' + initial.name + ' (' + a + ')',
    ),
  )
  assert.ok(!f.packets[0].messages.some((m) => m.content.startsWith('[Trees new conversation branch]')))
  const [, reply] = await s.history({ current: a })
  const { branchId: b } = await s.fork({
    from: { current: a, record: reply.id },
    name: '复核',
    task: '请复核',
  })
  await s.idle()
  const first = f.packets[1]
  assert.ok(first.messages[0].content.includes('Current conversation branch 复核 (' + b + ')'))
  const notice = first.messages.findIndex((m) => m.content.startsWith('[Trees new conversation branch]'))
  assert.ok(notice > 0)
  assert.equal(
    first.messages[notice].content,
    '[Trees new conversation branch] Records above were inherited, not written by this conversation branch. This is its first input.',
  )
  assert.match(first.messages[notice + 1].content, new RegExp('"branch":"' + b + '"'))
  assert.equal(JSON.parse(first.messages[notice + 1].content).text, '请复核')
  await s.send({ to: b, text: '继续补充' })
  await s.idle()
  assert.ok(!f.packets[2].messages.some((m) => m.content.startsWith('[Trees new conversation branch]')))
  await s.control({ branch: b, kind: 'rename', name: '复核二', guard: await s.guard(b, 'rename') })
  await s.send({ to: b, text: '再补充' })
  await s.idle()
  assert.ok(f.packets[3].messages[0].content.includes('Current conversation branch 复核二 (' + b + ')'))
  const { branchId: c } = await s.fork({ from: { start: a }, name: '空分支' })
  await s.send({ to: c, text: '空分支开始' })
  await s.idle()
  assert.ok(!f.packets[4].messages.some((m) => m.content.startsWith('[Trees new conversation branch]')))
})

test('写入和编辑文件后单独核对回复语言，下一条普通消息不重复文件提示', async (t) => {
  const o = env(t)
  const path = '案内.txt'
  const f = capture((_, i) => {
    if (i === 0) return frames('', [{ name: 'write', args: { path, content: '土曜日に開催します。' } }])
    if (i === 1)
      return frames('', [
        { name: 'edit', args: { path, edits: [{ oldText: '土曜日', newText: '日曜日' }] } },
      ])
    return frames(i === 2 ? 'Le rendez-vous est prévu dimanche.' : 'De acuerdo.')
  })
  const app = await openTrees({ ...o, fetch: f.fetch })
  t.after(() => app.close())
  const s = await app.sessions.create({ name: 'Notice' })
  const to = s.initialBranchId
  for (const text of [
    'Write a Japanese notice for Saturday, then change the day to Sunday. Reply in French.',
    'Gracias.',
  ]) {
    await s.send({ to, text })
    await s.idle()
  }
  assert.equal(readFileSync(join(o.workspace, path), 'utf8'), '日曜日に開催します。')
  const guidance = /latest user request.*reply language.*file/i
  const systems = f.packets.map((packet) => packet.messages[0].content)
  assert.deepEqual(
    systems.map((system) => guidance.test(system)),
    [false, true, true, false],
  )
  assert.ok(systems.every((system) => !system.includes('日曜日')))
})

test('模型只收到英文省略提示，历史记录和用户写的同文消息保持原文', async (t) => {
  const f = capture(() => frames('Done'))
  const app = await openTrees({ ...env(t), fetch: f.fetch })
  t.after(() => app.close())
  const s = await app.sessions.create({ name: 'Notes' })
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
  await s.idle()
  const text = '已主动省略 2 条记录，可查看原文'
  await s.send({ to, text })
  await s.idle()
  const [system, notice, request] = f.packets[1].messages
  assert.match(system.content, /originalRange.*target.range.*ask_context/)
  assert.match(JSON.parse(notice.content).text, /omitted.*2/i)
  assert.equal(JSON.parse(request.content).text, text)
  assert.equal((await s.history({ current: to }))[0].text, text)
})

test('默认长任务可以连续执行超过 64 轮，重开后仍能继续使用同一会话', async (t) => {
  const options = env(t)
  const f = capture((_, i) =>
    i < 65
      ? frames('', [{ name: 'read', id: 'read-' + i, args: { path: 'AGENTS.md' } }])
      : frames('已完成'),
  )
  const open = () => openTrees({ ...options, fetch: f.fetch })
  let app = await open()
  t.after(() => app.close())
  const session = await app.sessions.create({ name: '长任务' })
  const to = session.initialBranchId
  await session.send({ to, text: '重复核对文件' })
  await session.idle()
  assert.equal(f.packets.length, 66)
  assert.equal((await session.snapshot()).allowance, undefined)
  assert.equal((await session.history({ current: to })).at(-1)?.text, '已完成')
  await app.close()
  app = await open()
  const restored = await app.sessions.open(session.id)
  await restored.send({ to, text: '继续核对' })
  await restored.idle()
  assert.equal(f.packets.length, 67)
  assert.equal((await restored.snapshot()).allowance, undefined)
})

test('多面板共用一个执行实例，释放面板后会话继续，目录操作幂等，重开仍有旧凭据', async (t) => {
  const options = env(t)
  const f = capture(() => frames('已读'))
  const open = () => openTrees({ ...options, fetch: f.fetch })
  const app = await open()
  const create = { name: '检查文件', operationId: 'create-project' }
  const [one, duplicate] = await Promise.all([app.sessions.create(create), app.sessions.create(create)])
  assert.equal(one.id, duplicate.id)
  await assert.rejects(app.sessions.create({ ...create, name: '别的' }), /id_conflict/)
  const [a, b] = await Promise.all([app.sessions.open(one.id), app.sessions.open(one.id)])
  assert.equal(a.epoch, b.epoch)
  const second = await open()
  await assert.rejects(second.sessions.open(one.id), /session_busy/)
  await second.close()
  const msg = { operationId: 'msg-once', to: one.initialBranchId, text: '查看' }
  const receipt = await one.send(msg)
  await Promise.all([one.release(), duplicate.release(), a.release()])
  await b.idle()
  assert.equal((await b.delivery(receipt.messageId)).state, 'written')
  assert.equal(f.packets.length, 1)
  assert.match(f.packets[0].messages[0].content, /约定测试/)
  const item = (await app.sessions.list({ term: '检查' })).items[0]
  await app.sessions.rename({ ...item, name: '已核对' })
  await assert.rejects(app.sessions.rename({ ...item, name: '覆盖' }), /revision_conflict/)
  await app.close()
  const reopened = await open()
  const next = await reopened.sessions.open(one.id)
  assert.notEqual(next.epoch, one.epoch)
  assert.deepEqual(await next.send(msg), receipt)
  await next.idle()
  assert.equal(f.packets.length, 1)
  assert.equal((await reopened.sessions.list()).items[0].name, '已核对')
  await reopened.close()
})

test('排序只随创建、发送、分叉、压缩、改名、归档和恢复更新，Agent 活动与查看不改变顺序', async (t) => {
  const options = env(t)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const answer = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  const f = capture(async () => {
    started.resolve()
    return answer.promise
  })
  const open = () => openTrees({ ...options, fetch: f.fetch })
  let app = await open()
  t.after(() => app.close())
  const names = async () => (await app.sessions.list()).items.map((x) => x.name)
  const a = await app.sessions.create({ name: '甲' })
  const b = await app.sessions.create({ name: '乙' })
  const c = await app.sessions.create({ name: '丙' })
  assert.deepEqual(await names(), ['丙', '乙', '甲'])
  const before = (await a.snapshot()).info
  const msg = { to: a.initialBranchId, text: '新内容', operationId: 'once' }
  await a.send(msg)
  assert.deepEqual(await names(), ['甲', '丙', '乙'])
  const item = (await a.snapshot()).info
  assert.ok(item.updated > before.updated)
  assert.equal(item.revision, before.revision)
  await started.promise
  await app.sessions.rename({ ...(await b.snapshot()).info, name: '乙改名' })
  assert.deepEqual(await names(), ['乙改名', '甲', '丙'])
  answer.resolve(frames('稍后才到的答复'))
  await a.idle()
  assert.deepEqual(await names(), ['乙改名', '甲', '丙'])
  await c.fork({ from: { start: c.initialBranchId }, name: '丙分支' })
  assert.deepEqual(await names(), ['丙', '乙改名', '甲'])
  await c.control({
    branch: c.initialBranchId,
    kind: 'stop',
    guard: await c.guard(c.initialBranchId, 'stop'),
  })
  assert.deepEqual(await names(), ['丙', '乙改名', '甲'])
  const [line] = await a.history({ current: a.initialBranchId })
  await a.control({
    kind: 'replace',
    branch: a.initialBranchId,
    mode: 'omit',
    range: { view: line.source, firstSegment: line.segment, lastSegment: line.segment },
    guard: await a.guard(a.initialBranchId, 'replace'),
  })
  assert.deepEqual(await names(), ['甲', '丙', '乙改名'])
  await b.control({
    branch: b.initialBranchId,
    kind: 'forkSegment',
    at: 'root',
    name: '乙分支',
    guard: await b.guard(b.initialBranchId, 'forkSegment'),
  })
  assert.deepEqual(await names(), ['乙改名', '甲', '丙'])
  const archived = await app.sessions.archive(await app.sessions.preview(c.id, 'archive'))
  assert.deepEqual(await names(), ['乙改名', '甲'])
  assert.ok(archived.updated > (await a.snapshot()).info.updated)
  await app.sessions.restore(archived)
  const list = await app.sessions.list()
  assert.deepEqual(await names(), ['丙', '乙改名', '甲'])
  await app.close()
  app = await open()
  const read = await app.sessions.open(a.id)
  await read.history({ current: read.initialBranchId })
  await read.send(msg)
  await read.idle()
  assert.deepEqual(await app.sessions.list(), list)
  assert.equal(f.packets.length, 1)
})

test('目录重开后只读分支摘要，查看和置顶不占用会话，也不泄露队列正文', async (t) => {
  const options = env(t)
  let app = await openTrees(options)
  t.after(() => app.close())
  const a = await app.sessions.create({ name: '多线验证' })
  const branch = a.initialBranchId
  const { branchId } = await a.fork({ from: { start: branch }, name: '复核' })
  await a.control({ kind: 'stop', branch, guard: await a.guard(branch, 'stop') })
  await a.send({ to: branch, text: '队列中的正文仅在会话内可见' })
  const live = (await app.sessions.list()).items[0]
  assert.equal(live.branches?.[0].state, 'stopped')
  assert.equal(live.branches?.[0].pending, true)
  assert.equal(live.branches?.[0].attention, false)
  assert.equal(live.branches?.[1].name, '复核')
  assert.doesNotMatch(JSON.stringify(live), /队列中的正文/)
  await app.close()
  app = await openTrees(options)
  const read = async () => (await app.sessions.list()).items[0]
  const cold = await read()
  assert.deepEqual(cold.branches, live.branches)
  await app.sessions.pin({ id: a.id, revision: cold.revision, branch: branchId, pinned: true })
  assert.deepEqual((await read()).pinnedBranches, [branchId])
  const other = await openTrees(options)
  try {
    const opened = await other.sessions.open(a.id)
    await opened.control({
      kind: 'rename',
      branch: branchId,
      name: '复核完成',
      guard: await opened.guard(branchId, 'rename'),
    })
    assert.equal((await read()).branches?.[1].name, '复核完成')
    await assert.rejects(app.sessions.open(a.id), /session_busy/)
  } finally {
    await other.close()
  }
  assert.equal((await read()).branches?.[1].name, '复核完成')
})

test('置顶是目录偏好，重开和归档后保留，不改变活动时间、会话内容或请求重放结果', async (t) => {
  const options = env(t)
  let app = await openTrees(options)
  t.after(() => app.close())
  const a = await app.sessions.create({ name: '计划' })
  const branch = a.initialBranchId
  const original = await a.snapshot()
  const other = await app.sessions.create({ name: '交付' })
  const { id, revision, updated } = original.info
  const pin = { id, revision, pinned: true, operationId: 'pin-session' }
  await app.sessions.pin(pin)
  await app.sessions.pin({ id, revision, branch, pinned: true })
  await assert.rejects(
    app.sessions.pin({ id, revision, branch: other.initialBranchId, pinned: true }),
    /missing_branches/,
  )
  await assert.rejects(app.sessions.pin({ ...pin, pinned: false }), /id_conflict/)
  assert.deepEqual(await a.snapshot(), original)
  const first = await app.sessions.list({ limit: 1 })
  assert.equal(first.items[0].id, other.id)
  const page = await app.sessions.list({ cursor: first.cursor, limit: 1 })
  assert.equal(page.items[0].updated, updated)
  assert.equal(page.items[0].pinned, true)
  assert.deepEqual(page.items[0].pinnedBranches, [branch])
  const archived = await app.sessions.archive(await app.sessions.preview(a.id, 'archive'))
  await app.close()
  app = await openTrees(options)
  const stored = (await app.sessions.list({ archived: true })).items[0]
  assert.equal(stored.pinned, true)
  assert.deepEqual(stored.pinnedBranches, [branch])
  const restored = await app.sessions.restore(archived)
  await assert.rejects(app.sessions.pin({ id, revision, pinned: false }), /revision_conflict/)
  await app.sessions.pin({ ...restored, pinned: false })
  await app.sessions.pin(pin)
  const current = (await app.sessions.list({ term: '计划' })).items[0]
  assert.equal(!!current.pinned, false)
  assert.equal(current.updated, restored.updated)
  assert.deepEqual(current.pinnedBranches, [branch])
  await app.sessions.delete({ ...(await app.sessions.preview(id, 'delete')), confirmed: true })
  await assert.rejects(app.sessions.pin({ ...restored, pinned: true }), /missing_session/)
})

test('同一会话可置顶任意数量分支，重复置顶不占名额，取消后可改选', async (t) => {
  const app = await openTrees(env(t))
  t.after(() => app.close())
  const s = await app.sessions.create({ name: '候选项' })
  const from = { start: s.initialBranchId }
  const { revision } = (await s.snapshot()).info
  const pin = (branch: string, pinned = true) => app.sessions.pin({ id: s.id, revision, branch, pinned })
  const ids = []
  for (let i = 0; i < 12; i++) {
    const { branchId } = await s.fork({ from, name: '候选 ' + i })
    ids.push(branchId)
    await pin(branchId)
  }
  await pin(ids[0])
  await pin(from.start)
  const selected = (await app.sessions.list()).items[0].pinnedBranches ?? []
  assert.equal(selected.length, 13)
  assert.deepEqual(new Set(selected), new Set([from.start, ...ids]))
  await pin(ids[0], false)
  const remaining = (await app.sessions.list()).items[0].pinnedBranches ?? []
  assert.equal(remaining.length, 12)
  assert.ok(!remaining.includes(ids[0]))
  await pin(ids[0])
  assert.deepEqual(
    new Set((await app.sessions.list()).items[0].pinnedBranches),
    new Set([from.start, ...ids]),
  )
})

test('Agent 工具创建分支、投递消息和回复不改变会话排序与已有分支顺序', async (t) => {
  const options = env(t)
  const waiting = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  let source = ''
  let target = ''
  const f = capture(async (_, index) => {
    if (index === 0) {
      started.resolve()
      return waiting.promise
    }
    return frames('代理完成')
  })
  const app = await openTrees({ ...options, fetch: f.fetch })
  t.after(() => app.close())
  const names = async () => (await app.sessions.list()).items.map((x) => x.name)
  const a = await app.sessions.create({ name: '甲' })
  const b = await app.sessions.create({ name: '乙' })
  source = a.initialBranchId
  target = (await a.fork({ from: { start: source }, name: '收信' })).branchId
  await a.control({ branch: target, kind: 'stop', guard: await a.guard(target, 'stop') })
  const branches = (await a.snapshot()).branches.map((x) => x.id)
  await a.send({ to: source, text: '交给代理' })
  await started.promise
  assert.deepEqual(await names(), ['甲', '乙'])
  await app.sessions.rename({ ...(await b.snapshot()).info, name: '乙改名' })
  assert.deepEqual(await names(), ['乙改名', '甲'])
  waiting.resolve(
    frames('', [
      {
        id: 'fork',
        name: 'fork_trees_branch',
        args: { from: { start: source }, name: '代理分支' },
      },
      {
        id: 'send',
        name: 'send_to_trees_branch',
        args: { to: target, message: { text: '代理投递' } },
      },
    ]),
  )
  await a.idle()
  assert.deepEqual(await names(), ['乙改名', '甲'])
  const after = (await a.snapshot()).branches.map((x) => x.id)
  assert.deepEqual(after.slice(0, branches.length), branches)
  assert.equal(after.length, branches.length + 1)
  const [delivery] = (await a.snapshot()).relations
  assert.equal(delivery.actor, 'agent')
  assert.equal(delivery.state, 'queued')
  assert.equal(f.packets.length, 2)
})

test('自动压缩写入摘要不改变会话排序，用户发送消息仍按受理顺序更新', async (t) => {
  const options = env(t)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<Response>()
  const f = capture(async (_, index) => {
    if (index === 2) {
      started.resolve()
      return release.promise
    }
    return frames('短答复')
  })
  const app = await openTrees({
    ...options,
    connections: [{ ...fixture, id: 'local', contextWindow: 12000, maxTokens: 200 }],
    fetch: f.fetch,
  })
  t.after(() => app.close())
  const names = async () => (await app.sessions.list()).items.map((x) => x.name)
  const a = await app.sessions.create({ name: '甲' })
  const b = await app.sessions.create({ name: '乙' })
  const branch = a.initialBranchId
  await a.send({ to: branch, text: '长'.repeat(1200) })
  await a.idle()
  await b.send({ to: b.initialBranchId, text: '另一会话的消息' })
  await b.idle()
  assert.deepEqual(await names(), ['乙', '甲'])
  await a.send({ to: branch, text: '长'.repeat(1200) })
  assert.deepEqual(await names(), ['甲', '乙'])
  await started.promise
  await app.sessions.rename({ ...(await b.snapshot()).info, name: '乙改名' })
  assert.deepEqual(await names(), ['乙改名', '甲'])
  release.resolve(frames('早期结果'))
  await a.idle()
  assert.equal(
    (await a.replacements(branch)).some((x) => x.automatic),
    true,
  )
  assert.deepEqual(await names(), ['乙改名', '甲'])
})

test('归档预览须复核，中止后保留队列；恢复不重启，删除二次确认且只清理指定会话', async (t) => {
  const options = env(t)
  const start = Promise.withResolvers<void>()
  const app = await openTrees({
    ...options,
    fetch: async (_, init) => {
      start.resolve()
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(Error('aborted'))),
      )
    },
  })
  t.after(() => app.close())
  const session = await app.sessions.create({ name: '调研' })
  const { id, initialBranchId: to } = session
  const scope = app.sessions
  await session.send({ to, text: '在途' })
  await start.promise
  const before = await scope.preview(id, 'archive')
  await session.send({ to, text: '暂缓' })
  await assert.rejects(scope.archive(before), /impact_changed/)
  const impact = await scope.preview(id, 'archive')
  assert.equal(impact.queued, 1)
  assert.deepEqual(impact.running, [to])
  const archived = await scope.archive(impact)
  assert.equal(archived.archived, true)
  await assert.rejects(session.send({ to, text: '禁止' }), /archived/)
  assert.equal((await session.snapshot()).branches[0].queue.length, 1)
  assert.equal((await scope.list()).items.length, 0)
  const restored = await scope.restore(archived)
  assert.equal(restored.archived, false)
  await session.idle()
  assert.equal((await session.snapshot()).branches[0].state, 'stopped')
  const preview = await scope.preview(id, 'delete')
  await assert.rejects(scope.delete({ ...preview, confirmed: false as true }), /confirmation_required/)
  const other = await scope.create({ name: '不受影响' })
  const request = { ...preview, confirmed: true, operationId: 'gone' } as const
  assert.equal((await scope.delete(request)).phase, 'deleted')
  assert.equal((await scope.delete(request)).phase, 'deleted')
  assert.equal(existsSync(join(options.dataDir, 'sessions', id)), false)
  assert.equal(existsSync(join(options.workspace, 'AGENTS.md')), true)
  assert.equal((await other.snapshot()).branches.length, 1)
  await assert.rejects(session.snapshot(), /missing_session/)
  await app.close()
})

test('外观按用户保存，版本冲突和越界字号被拒绝，恢复默认不动其他配置', async (t) => {
  const options = env(t)
  const a = await openTrees(options)
  const other = join(options.home, 'second')
  mkdirSync(other)
  const b = await openTrees({ ...options, workspace: other })
  const initial = await a.settings.appearance()
  const next = { ...initial.value, theme: 'dark' as const, code: { font: 'Menlo', px: 16 } }
  await a.settings.setAppearance({ value: next, revision: initial.revision })
  const saved = await b.settings.appearance()
  assert.deepEqual(saved.value, next)
  await assert.rejects(
    a.settings.setAppearance({ revision: initial.revision, value: 'reset' }),
    /revision_conflict/,
  )
  await assert.rejects(
    b.settings.setAppearance({
      revision: saved.revision,
      value: { ...next, text: { font: 'serif', px: 23 } },
    }),
    /invalid_appearance/,
  )
  await b.settings.setAppearance({ value: 'reset', revision: saved.revision })
  assert.deepEqual((await a.settings.appearance()).value, initial.value)
  assert.equal((await a.workspace()).model, 'local')
  await Promise.all([a.close(), b.close()])
})

test('中断的目录操作在重启时按原意图收尾，未知文件和工作区链接不会被清理', async (t) => {
  const options = env(t),
    app = await openTrees(options)
  const { DatabaseSync } = await import('node:sqlite')
  const states = ['creating', 'archiving', 'deleting', 'deleting', 'deleting']
  const ids: string[] = []
  for (const name of states) ids.push((await app.sessions.create({ name })).id)
  await app.close()
  const db = new DatabaseSync(join(options.dataDir, 'catalog.db'))
  for (const [i, key] of ids.entries())
    db.prepare('UPDATE sessions SET phase=? WHERE id=?').run(states[i], key)
  db.close()
  const folder = join(options.dataDir, 'sessions')
  const surprise = join(folder, ids[3], 'private.md')
  writeFileSync(surprise, 'leave alone')
  const alias = join(folder, ids[4], 'alias')
  linkDirectory(options.workspace, alias)
  const restarted = await openTrees(options)
  assert.deepEqual(
    (await restarted.sessions.list()).items.map((x) => x.id),
    [ids[0]],
  )
  assert.deepEqual(
    (await restarted.sessions.list({ archived: true })).items.map((x) => x.id),
    [ids[1]],
  )
  assert.equal(existsSync(join(folder, ids[2])), false)
  assert.equal(existsSync(surprise), true)
  assert.equal(readFileSync(join(alias, 'AGENTS.md'), 'utf8'), '约定测试')
  assert.equal(existsSync(join(options.workspace, 'AGENTS.md')), true)
  assert.deepEqual((await restarted.sessions.incomplete()).map((x) => x.id).sort(), ids.slice(3).sort())
  await assert.rejects(restarted.sessions.open(ids[3]), /not_ready/)
  await restarted.close()
})

test('关系图不泄露队列正文，查看本轮输入锁定执行时路径和实际模型', async (t) => {
  const f = capture(() => frames('复核完成'))
  const app = await openTrees({ ...env(t), fetch: f.fetch })
  t.after(() => app.close())
  const s = await app.sessions.create({ name: '现场' }),
    a = s.initialBranchId
  const b = (await s.fork({ from: { start: a } })).branchId
  const sent = await s.control({
    kind: 'sendDirect',
    branch: a,
    to: b,
    text: '仅在输入中可见',
    guard: await s.guard(a, 'sendDirect'),
  })
  await s.idle()
  const snapshot = await s.snapshot(),
    link = snapshot.relations[0]
  assert.equal(link.messageId, sent.messageId)
  assert.equal(link.sentAt?.branch, a)
  assert.equal(link.receivedAt?.branch, b)
  assert.doesNotMatch(JSON.stringify(snapshot), /仅在输入中可见/)
  const [line, response] = await s.history({ current: b })
  await s.control({
    kind: 'replace',
    branch: b,
    mode: 'omit',
    range: { view: line.source, firstSegment: line.segment, lastSegment: line.segment },
    guard: await s.guard(b, 'replace'),
  })
  await s.idle()
  const input = await s.turn(response.id)
  assert.equal(input.model, 'local')
  assert.deepEqual(input.modelInfo, {
    provider: fixture.provider,
    model: fixture.model,
    target: snapshot.branches[0].modelTarget,
  })
  assert.ok(
    !JSON.stringify(input.modelInfo).includes(fixture.apiKey) &&
      !JSON.stringify(input.modelInfo).includes(fixture.baseUrl),
  )
  assert.deepEqual(
    input.lines.map((x) => x.text),
    ['仅在输入中可见'],
  )
  assert.match(f.packets[0].messages[0].content, /empty response.*queued messages/i)
  assert.match(f.packets[0].messages[0].content, /waiting.*local.*no reply.*receipt/i)
  assert.match(
    f.packets[0].messages[0].content,
    /return a requested result.*send_to_trees_branch.*"to".*"from"/i,
  )
  assert.ok(input.capacity?.input)
  await assert.rejects(s.turn(line.id), /not_a_response/)
})

test('确认删除时实际中止会话内的长命令，保留另一个会话和命令已写入的项目文件', async (t) => {
  const options = env(t)
  const command = `node -e 'const fs=require("node:fs");fs.writeFileSync("pending",String(process.pid));fs.renameSync("pending","started");setTimeout(()=>{},15000)'`
  const f = capture((_, i) =>
    i === 0 ? frames('', [{ name: 'bash', args: { command } }]) : frames('继续'),
  )
  const app = await openTrees({
    ...options,
    allowShell: true,
    allowEffect: (e) => e.kind === 'bash' && e.command === command,
    fetch: f.fetch,
  })
  try {
    const scope = app.sessions
    const keep = await scope.create({ name: '保留' })
    const active = await scope.create({ name: '耗时操作' })
    await active.send({ to: active.initialBranchId, text: '执行一次受控命令' })
    const marker = join(options.workspace, 'started')
    for (let i = 0; i < 250 && !existsSync(marker); i++) await delay(20)
    assert.ok(existsSync(marker), '长命令未启动')
    const pid = Number(readFileSync(marker, 'utf8'))
    assert.ok(Number.isSafeInteger(pid) && pid > 1)
    const alive = () => {
      try {
        process.kill(pid, 0)
        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
        throw error
      }
    }
    assert.equal(alive(), true)
    const preview = await scope.preview(active.id, 'delete')
    assert.deepEqual(preview.running, [active.initialBranchId])
    await assert.rejects(scope.delete({ ...preview, confirmed: false as true }), /confirmation_required/)
    assert.equal(alive(), true)
    assert.equal((await scope.delete({ ...preview, confirmed: true })).phase, 'deleted')
    for (let i = 0; i < 100 && alive(); i++) await delay(10)
    assert.equal(alive(), false, '确认删除后命令进程仍在运行')
    assert.deepEqual(
      (await scope.list()).items.map((x) => x.id),
      [keep.id],
    )
    assert.equal(readFileSync(marker, 'utf8'), String(pid))
    assert.equal(existsSync(join(options.dataDir, 'sessions', active.id)), false)
    assert.equal(f.packets.length, 1)
    await keep.send({ to: keep.initialBranchId, text: '可用性检查' })
    await keep.idle()
    assert.equal((await keep.history({ current: keep.initialBranchId })).at(-1)?.text, '继续')
  } finally {
    await app.close()
  }
})

test('创建意图已登记却没有初始数据，显式报告失败并保留原操作，重开和重试不补建空会话', async (t) => {
  const options = env(t)
  const first = await openTrees(options)
  const workspaceId = (await first.workspace()).id
  await first.close()
  const { openCatalog } = await import('../../src/sdk/catalog.ts')
  const catalog = openCatalog(options.dataDir, workspaceId)
  const name = '缺少首版',
    operationId = 'no-initial-state'
  const failed = catalog.create(name, operationId).item
  const invalid = catalog.create('首版文件损坏', 'invalid-initial').item
  catalog.close()
  const path = join(options.dataDir, 'sessions', failed.id)
  const broken = join(options.dataDir, 'sessions', invalid.id)
  mkdirSync(broken)
  writeFileSync(join(broken, 'state.db'), 'not an initialized tree')
  for (let i = 0; i < 2; i++) {
    const app = await openTrees(options)
    try {
      assert.deepEqual(await app.sessions.operation(operationId), {
        id: failed.id,
        phase: 'failed',
        error: 'missing_session_data',
      })
      assert.deepEqual(await app.sessions.operation('invalid-initial'), {
        id: invalid.id,
        phase: 'failed',
        error: 'initialization_failed',
      })
      assert.deepEqual(
        (await app.sessions.incomplete()).map((x) => x.phase),
        ['failed', 'failed'],
      )
      assert.deepEqual((await app.sessions.list()).items, [])
      await assert.rejects(app.sessions.create({ name, operationId }), /creation_failed/)
      await assert.rejects(app.sessions.create({ name: '其他', operationId }), /id_conflict/)
      assert.equal(existsSync(path), false)
      assert.equal(readFileSync(join(broken, 'state.db'), 'utf8'), 'not an initialized tree')
      if (i === 1) {
        const fresh = await app.sessions.create({ name, operationId: 'explicit-new' })
        assert.notEqual(fresh.id, failed.id)
        assert.equal((await fresh.history({ current: fresh.initialBranchId })).length, 0)
      }
    } finally {
      await app.close()
    }
  }
})

test('首次提交仍由另一个实例持有时不判创建失败，释放后只补目录状态', async (t) => {
  const options = env(t),
    first = await openTrees(options)
  const request = { name: '待确认', operationId: 'creating-owner' }
  const session = await first.sessions.create(request)
  const { openCatalog } = await import('../../src/sdk/catalog.ts')
  const catalog = openCatalog(options.dataDir, (await first.workspace()).id)
  catalog.transition(session.id, 'creating')
  catalog.close()
  const second = await openTrees(options)
  try {
    assert.deepEqual(await second.sessions.operation(request.operationId), {
      id: session.id,
      phase: 'creating',
    })
    await assert.rejects(second.sessions.create(request), /session_busy/)
  } finally {
    await second.close()
    await first.close()
  }
  const third = await openTrees(options)
  try {
    const restored = await third.sessions.create(request)
    assert.equal(restored.id, session.id)
    assert.equal(restored.initialBranchId, session.initialBranchId)
    assert.deepEqual(await third.sessions.incomplete(), [])
  } finally {
    await third.close()
  }
})

test('分叉和切换已受理后移除原文件或连接，原请求仍能查回同一凭据，改动内容仍冲突', async (t) => {
  const options = env(t)
  const f = capture(() => frames('已核实'))
  const first = await openTrees({
    ...options,
    connections: [...options.connections, { ...fixture, id: 'spare' }],
    fetch: f.fetch,
  })
  const creation = { name: '重复提交', operationId: 'creation' }
  const session = await first.sessions.create(creation)
  const a = session.initialBranchId
  const path = join(options.workspace, 'note.txt')
  writeFileSync(path, '仅供确认')
  const task = { text: '核实', mentions: [{ kind: 'path' as const, id: 'note.txt' }] }
  const fork = { from: { start: a }, operationId: 'fork', task }
  const segment = {
    kind: 'forkSegment' as const,
    branch: a,
    at: 'root' as const,
    operationId: 'segment',
    guard: await session.guard(a, 'forkSegment'),
    task,
  }
  const change = {
    branch: a,
    kind: 'model' as const,
    model: 'spare',
    operationId: 'model',
    guard: await session.guard(a, 'model'),
  }
  const one = await session.fork(fork),
    two = await session.control(segment),
    three = await session.control(change)
  await session.idle()
  await first.close()
  const { renameSync } = await import('node:fs')
  renameSync(path, join(options.workspace, 'moved.txt'))
  mkdirSync(join(options.workspace, '.trees'))
  writeFileSync(join(options.workspace, '.trees/settings.json'), JSON.stringify({ model: 'spare' }))
  const second = await openTrees({ ...options, fetch: f.fetch })
  try {
    const retry = await second.sessions.create(creation)
    assert.equal(retry.id, session.id)
    assert.deepEqual(await retry.fork(fork), one)
    assert.deepEqual(await retry.control(segment), two)
    assert.deepEqual(await retry.control(change), three)
    await assert.rejects(retry.fork({ ...fork, task: { ...task, text: '变更' } }), /id_conflict/)
    await assert.rejects(retry.control({ ...segment, task: { ...task, text: '变更' } }), /id_conflict/)
    await assert.rejects(retry.fork({ ...fork, operationId: 'new' }), /missing_path/)
    await assert.rejects(second.sessions.create({ name: '新建' }), /unknown_model/)
    assert.equal((await retry.snapshot()).branches.length, 3)
    assert.equal(f.packets.length, 2)
  } finally {
    await second.close()
  }
})

test('新建过程中目录被换成项目链接，立即保留失败原因，不在项目里建库', async (t) => {
  const { renameSync, readdirSync } = await import('node:fs')
  const options = env(t)
  const app = await openTrees(options)
  try {
    const folder = join(options.dataDir, 'sessions')
    renameSync(folder, join(options.dataDir, 'original-sessions'))
    linkDirectory(options.workspace, folder)
    const request = { name: '未建成', operationId: 'folder-changed' }
    await assert.rejects(app.sessions.create(request), /creation_failed|invalid_session_path/)
    const op = await app.sessions.operation(request.operationId)
    assert.equal(op?.phase, 'failed')
    assert.equal(op?.error, 'invalid_session_path')
    assert.deepEqual(readdirSync(options.workspace), ['AGENTS.md'])
    assert.equal((await app.sessions.list()).items.length, 0)
  } finally {
    await app.close()
  }
})

test('模型请求区分命令未获准和工具未找到，项目工具需明确选用', async (t) => {
  const options = env(t)
  const bin = join(options.workspace, '.venv/bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'trees-probe'), '#!/bin/sh\necho project-version\n', { mode: 0o700 })
  const commands = ['trees-denied', 'trees-probe', './.venv/bin/trees-probe']
  const reviewed: string[] = []
  const f = capture((_, i) =>
    i < commands.length
      ? frames('', [{ id: 'tool-' + i, name: 'bash', args: { command: commands[i] } }])
      : frames('核对完成'),
  )
  const app = await openTrees({
    ...options,
    allowShell: true,
    commandSearchPath: join(options.home, 'user-bin'),
    async approveCommand({ command }) {
      reviewed.push(command)
      return command !== 'trees-denied'
    },
    fetch: f.fetch,
  })
  t.after(() => app.close())
  const s = await app.sessions.create({ name: '核对命令' })
  await s.send({ to: s.initialBranchId, text: '分别核对两项工具' })
  await s.idle()
  assert.deepEqual(reviewed, commands)
  const results = f.packets.slice(1).map((p) => p.messages.at(-1)?.content ?? '')
  assert.match(results[0], /effect_denied/)
  assert.match(results[1], /退出码 127/)
  assert.match(results[2], /project-version/)
  const guidance = f.packets[0].messages[0].content
  assert.match(guidance, /effect_denied/)
  assert.match(guidance, /command -v/)
  const names = (await s.snapshot()).branches.map((b) => b.name)
  const builtIn = names
    .reduce((text, name) => text.split(name).join(''), guidance)
    .replace((await app.workspace()).root, '')
    .replace('约定测试', '')
  assert.doesNotMatch(builtIn, /\p{Script=Han}/u)
  assert.doesNotMatch(JSON.stringify(f.packets[0].tools), /\p{Script=Han}/u)
  assert.doesNotMatch(guidance, /user-bin/)
})

test('只读工作区只提供读取工具，拒绝变更项目默认值，不能同时打开命令', async (t) => {
  const options = { ...env(t), readOnly: true }
  await assert.rejects(openTrees({ ...options, allowShell: true }), /invalid_permissions/)
  const f = capture(() => frames('复核完成'))
  const app = await openTrees({ ...options, fetch: f.fetch })
  t.after(() => app.close())
  const v = await app.workspace()
  assert.equal(v.readOnly, true)
  await assert.rejects(app.settings.setDefault('local', 'project', v.version), /read_only/)
  const s = await app.sessions.create({ name: '复核' })
  await s.send({ to: s.initialBranchId, text: '检查' })
  await s.idle()
  const names = f.packets[0].tools?.map((t) => t.function.name) ?? []
  assert.ok(names.includes('read'))
  assert.ok(!names.some((n) => ['edit', 'write', 'bash'].includes(n)))
  assert.match(f.packets[0].messages[0].content, /read-only/)
  assert.doesNotMatch(f.packets[0].messages[0].content, /command -v/)
})

test('会话目录库及附属日志跟随符号链接和硬链接，断链或非文件仍拒绝', async (t) => {
  const seedOptions = env(t)
  const seed = await openTrees(seedOptions)
  await seed.close()
  for (const kind of ['hard', 'symbolic'] as const) {
    const o = env(t)
    mkdirSync(o.dataDir)
    if (!linkFile(t, kind, join(seedOptions.dataDir, 'catalog.db'), join(o.dataDir, 'catalog.db')))
      return
    const app = await openTrees(o)
    try {
      assert.deepEqual((await app.sessions.list()).items, [])
    } finally {
      await app.close()
    }
  }
  const folder = env(t)
  mkdirSync(folder.dataDir)
  mkdirSync(join(folder.dataDir, 'catalog.db'))
  await assert.rejects(openTrees(folder), /unsafe_database_file/)
  const dangling = env(t)
  mkdirSync(dangling.dataDir)
  symlinkSync(join(dangling.dataDir, 'missing.db'), join(dangling.dataDir, 'catalog.db'))
  await assert.rejects(openTrees(dangling), /unsafe_database_file/)
})

test('会话子目录和数据库可为符号链接或硬链接，重开仍可读写', async (t) => {
  const options = env(t)
  const provider = capture(() => frames('完成'))
  let app = await openTrees({ ...options, fetch: provider.fetch })
  const session = await app.sessions.create({ name: '链接会话' })
  const opened = await app.sessions.open(session.id)
  await opened.send({ to: opened.initialBranchId, text: '你好' })
  await opened.idle()
  await app.close()
  const sessions = join(options.dataDir, 'sessions')
  const original = join(sessions, 'original-' + session.id)
  const { renameSync, unlinkSync } = await import('node:fs')
  renameSync(join(sessions, session.id), original)
  linkDirectory(original, join(sessions, session.id))
  const db = join(original, 'state.db')
  renameSync(db, db + '.real')
  linkFile(t, 'symbolic', db + '.real', db)
  app = await openTrees({ ...options, fetch: provider.fetch })
  try {
    assert.deepEqual(
      (await app.sessions.list()).items.map((x) => x.id),
      [session.id],
    )
    const reopened = await app.sessions.open(session.id)
    await reopened.send({ to: reopened.initialBranchId, text: '继续' })
    await reopened.idle()
    assert.equal(provider.packets.length, 2)
  } finally {
    await app.close()
    unlinkSync(db)
    renameSync(db + '.real', db)
    unlinkSync(join(sessions, session.id))
    renameSync(original, join(sessions, session.id))
  }
})

test('新会话原子选定首轮模型与思考等级，重复创建不改变原选择，不支持的参数不占用目录', async (t) => {
  const options = env(t)
  const f = capture(() => frames('完成'))
  const app = await openTrees({
    ...options,
    fetch: f.fetch,
    connections: [...options.connections, { ...fixture, id: 'other', reasoning: 'effort' }],
  })
  t.after(() => app.close())
  const request = { name: '首轮选择', operationId: 'choice', model: 'other', thinking: 'low' as const }
  await assert.rejects(app.sessions.create({ ...request, thinking: 'off' }), /unsupported_thinking/)
  assert.equal((await app.sessions.list()).items.length, 0)
  const s = await app.sessions.create(request)
  const branch = (await s.snapshot()).branches[0]
  assert.equal(branch.model, 'other')
  assert.equal(branch.thinking, 'low')
  assert.equal((await app.workspace()).model, 'local')
  await s.send({ to: branch.id, text: '开始' })
  await s.idle()
  assert.match(JSON.stringify(f.packets[0]), /"reasoning_effort":"low"/)
  assert.equal((await app.sessions.create(request)).id, s.id)
  await assert.rejects(app.sessions.create({ ...request, thinking: 'high' }), /id_conflict/)
})

test('本机免密连接重开后能对话，没有授权头，也不允许混入凭据，密钥字符串可出现在公开字段', async (t) => {
  const options = env(t)
  const auth: (string | null)[] = []
  const config = {
    ...options,
    connections: [],
    fetch: async (_url: unknown, init?: RequestInit) => {
      auth.push(new Headers(init?.headers).get('authorization'))
      return frames('本地已处理')
    },
  }
  const app = await openTrees(config)
  const target = {
    provider: 'Ollama',
    id: 'demo',
    model: 'local-agent',
    baseUrl: 'http://127.0.0.1:11434/v1',
    maxTokens: 4096,
  }
  await assert.rejects(app.settings.addConnection(target, true), /no_credentials/)
  const view = await app.settings.addConnection({ ...target, keyless: true }, true)
  assert.equal(view.connections[0].available, true)
  await assert.rejects(app.settings.supply(target.id, 'other-secret', view.version), /invalid_keyless/)
  const saved = readFileSync(join(options.dataDir, 'settings.json'), 'utf8')
  assert.doesNotMatch(saved, /apiKey|secret|credentialRef/)
  const keyed = await app.settings.addConnection(
    {
      ...target,
      id: 'sk-test-secret',
      model: 'model-sk-test-secret',
      baseUrl: 'https://example.org/sk-test-secret/v1',
      apiKey: 'sk-test-secret',
    },
    false,
  )
  assert.ok(keyed.connections.some((c) => c.id === 'sk-test-secret'))
  await app.close()
  const other = await openTrees(config)
  t.after(() => other.close())
  const session = await other.sessions.create({ name: '本机模型' })
  await session.send({ to: session.initialBranchId, text: '测试' })
  await session.idle()
  assert.deepEqual(auth, [null])
})

test('手动读取本机模型仅访问内置的回环列表，异常、重复和过大的清单不会直接转交或自动授权', async (t) => {
  const requests: string[] = []
  let response = () =>
    Response.json({
      data: [{ id: 'qwen:7b' }, { id: 'qwen:7b' }, { id: '' }, { id: 'bad\nname' }, { id: 'local-v2' }],
    })
  const app = await openTrees({
    ...env(t),
    fetch: async (url, opts) => {
      requests.push(String(url))
      assert.equal(opts?.method, 'GET')
      assert.equal(opts?.credentials, 'omit')
      assert.equal(opts?.redirect, 'error')
      assert.equal(new Headers(opts?.headers).has('authorization'), false)
      return response()
    },
  })
  t.after(() => app.close())
  await assert.rejects(app.settings.localModels('https://example.org'), /invalid_local_service/)
  assert.equal(requests.length, 0)
  assert.deepEqual(await app.settings.localModels('ollama'), ['qwen:7b', 'local-v2'])
  assert.deepEqual(requests, ['http://127.0.0.1:11434/v1/models'])
  response = () => new Response('z'.repeat(530000))
  await assert.rejects(app.settings.localModels('lm-studio'), /invalid_model_list/)
  assert.equal(requests[1], 'http://127.0.0.1:1234/v1/models')
  response = () => new Response('private server response', { status: 403 })
  await assert.rejects(app.settings.localModels('lm-studio'), /unauthorized/)
  response = () => {
    throw Error('private server response')
  }
  await assert.rejects(app.settings.localModels('ollama'), /local_unavailable/)
  assert.equal((await app.workspace()).connections.length, 1)
})
test('自定义模型列表只用本次提供的凭据，不自动添加连接或沿用密钥', async (t) => {
  const requests: { url: string; headers: Record<string, string> }[] = []
  const options = env(t)
  const app = await openTrees({
    ...options,
    fetch: async (url, init) => {
      requests.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers)) })
      assert.equal(init?.method, 'GET')
      assert.equal(init?.credentials, 'omit')
      assert.equal(init?.redirect, 'error')
      assert.equal(init?.body, undefined)
      return Response.json({ data: [{ id: 'relay/demo', owner: 'private' }, { id: 'relay/demo' }] })
    },
  })
  t.after(() => app.close())
  const initial = await app.workspace()
  const base = 'https://relay.example/custom/v1/'
  assert.deepEqual(await app.settings.customModels(base, 'manual-key'), ['relay/demo'])
  assert.deepEqual(await app.settings.customModels(base), ['relay/demo'])
  assert.deepEqual(requests, [
    {
      url: 'https://relay.example/custom/v1/models',
      headers: { accept: 'application/json', authorization: 'Bearer manual-key' },
    },
    { url: 'https://relay.example/custom/v1/models', headers: { accept: 'application/json' } },
  ])
  assert.equal((await app.workspace()).version, initial.version)
})

test('读取目录校验地址和密钥格式，根地址使用 /v1 并保留查询参数，网址凭据改为 Basic 头', async (t) => {
  const requests: { url: string; auth: string | null }[] = []
  const app = await openTrees({
    ...env(t),
    fetch: async (url, init) => {
      requests.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') })
      return Response.json({ data: [] })
    },
  })
  t.after(() => app.close())
  const read = app.settings.customModels
  for (const address of [
    'ftp://relay.example',
    'file:///tmp/model',
    'https://relay.example/\u0000',
    'https://relay.example/' + 'a'.repeat(2048),
  ])
    await assert.rejects(read(address), /invalid_endpoint/)
  const base = 'https://relay.example'
  await assert.rejects(read(base, 'bad\nkey'), /invalid_credential/)
  assert.deepEqual(requests, [])
  await read(base)
  await read('http://127.0.0.1:2345/')
  await read('http://192.168.1.20:11434/v1?tenant=demo')
  await read('https://gateway.example?tenant=demo')
  await read('https://demo:password@relay.example')
  await read(base + '/private/key', 'private/key')
  await read(base + '/private%2Fkey', 'private/key')
  assert.deepEqual(requests, [
    { url: 'https://relay.example/v1/models', auth: null },
    { url: 'http://127.0.0.1:2345/v1/models', auth: null },
    { url: 'http://192.168.1.20:11434/v1/models?tenant=demo', auth: null },
    { url: 'https://gateway.example/v1/models?tenant=demo', auth: null },
    {
      url: 'https://relay.example/v1/models',
      auth: 'Basic ' + Buffer.from('demo:password').toString('base64'),
    },
    { url: 'https://relay.example/private/key/models', auth: 'Bearer private/key' },
    { url: 'https://relay.example/private%2Fkey/models', auth: 'Bearer private/key' },
  ])
})

test('自定义目录保留含密钥字样的标识，不回显上游诊断信息，并限制返回体与模型数', async (t) => {
  const base = 'https://relay.example'
  let response = () =>
    Response.json({
      data: [
        { id: 'prefix-private/key' },
        { id: 'private%2Fkey' },
        { id: 'bad\u202ename' },
        { id: 'm'.repeat(241) },
        { id: 'safe', metadata: 'private/key' },
      ],
    })
  const app = await openTrees({ ...env(t), fetch: async () => response() })
  t.after(() => app.close())
  const read = () => app.settings.customModels(base, 'private/key')
  assert.deepEqual(await read(), ['prefix-private/key', 'private%2Fkey', 'safe'])
  response = () => Response.json({ data: [{ id: 'x' }, { id: 'model-x' }] })
  assert.deepEqual(await app.settings.customModels(base, 'x'), ['x', 'model-x'])
  response = () => Response.json({ data: Array.from({ length: 600 }, (_, i) => ({ id: 'm' + i })) })
  assert.equal((await read()).length, 512)
  response = () => Response.json({ data: [], metadata: 'x'.repeat(512 * 1024) })
  await assert.rejects(read(), { message: 'invalid_model_list' })
  response = () => new Response('private/key')
  await assert.rejects(read(), { message: 'invalid_model_list' })
  response = () => new Response('private/key', { status: 401 })
  await assert.rejects(read(), { message: 'unauthorized' })
  response = () => new Response('private/key', { status: 404 })
  await assert.rejects(read(), { message: 'catalog_unavailable' })
  response = () => {
    throw Error('private/key')
  }
  await assert.rejects(read(), { message: 'catalog_unavailable' })
  response = () => {
    throw new TreesError('transport_error', 'private/key')
  }
  await assert.rejects(read(), { message: 'catalog_unavailable' })
})

test('未信任工作区不查询模型，关闭工作区后丢弃迟到的目录', async (t) => {
  const options = env(t)
  const base = 'https://relay.example'
  const response = Promise.withResolvers<Response>()
  const signals: AbortSignal[] = []
  const fetcher: typeof fetch = async (_, init) => {
    if (init?.signal) signals.push(init.signal)
    return response.promise
  }
  const untrusted = await openTrees({ ...options, trusted: false, fetch: fetcher })
  await assert.rejects(untrusted.settings.customModels(base), /untrusted_workspace/)
  assert.equal(signals.length, 0)
  await untrusted.close()
  const app = await openTrees({ ...options, fetch: fetcher })
  const pending = app.settings.customModels(base)
  await app.close()
  assert.equal(signals[0].aborted, true)
  response.resolve(Response.json({ data: [{ id: 'late' }] }))
  await assert.rejects(pending, /closed/)
})

test('测试连接仅发送一次短提示，遵守模型档位和授权版本，不带项目材料、工具，不回传正文或写入会话', async (t) => {
  const requests: Record<string, unknown>[] = []
  const config = env(t)
  const app = await openTrees({
    ...config,
    connections: [{ id: 'A', ...fixture, reasoning: 'deepseek' }],
    fetch: async (_u, opts) => {
      requests.push(JSON.parse(String(opts?.body)))
      return requests.length === 1
        ? frames('私有正文')
        : Response.json({ error: { message: 'private key' } }, { status: 401 })
    },
  })
  t.after(() => app.close())
  const { version } = await app.workspace()
  await assert.rejects(app.settings.probe('A', 'stale', 'high'), /settings_changed/)
  await assert.rejects(app.settings.probe('A', version, 'medium'), /unsupported_thinking/)
  assert.deepEqual(await app.settings.probe('A', version, 'high'), { ok: true })
  assert.equal(requests.length, 1)
  const body = requests[0]
  assert.equal(body.reasoning_effort, 'high')
  assert.equal(body.tools, undefined)
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Reply only with OK.' }])
  assert.ok(Number(body.max_tokens ?? body.max_completion_tokens) <= 1024)
  await assert.rejects(app.settings.probe('A', version), /unauthorized/)
  assert.equal(requests.length, 2)
  assert.equal((await app.sessions.list()).items.length, 0)
  await app.settings.forget('A', version)
  await assert.rejects(app.settings.probe('A', (await app.workspace()).version), /no_credentials/)
  assert.equal(requests.length, 2)
})

test('新建数据库和日志只允许当前用户访问，即使宿主预先创建的数据目录可公开列出', {
  skip: process.platform === 'win32',
}, async (t) => {
  const { statSync, readdirSync } = await import('node:fs')
  const options = env(t)
  mkdirSync(options.dataDir, { mode: 0o755 })
  const app = await openTrees(options)
  t.after(() => app.close())
  const s = await app.sessions.create({ name: '私有记录' })
  const files = readdirSync(options.dataDir, { recursive: true, encoding: 'utf8' }).filter((name) =>
    name.match(/\.db(?:-|$)/),
  )
  assert.ok(files.length >= 3 && files.some((x) => x.includes(s.id)))
  for (const file of files) assert.equal(statSync(join(options.dataDir, file)).mode & 0o077, 0, file)
})

test('重开后同名连接指向新目标，旧分支与继承分支须重新确认，连摘要都不能先行外发', async (t) => {
  const options = env(t)
  const provider = capture(() => frames('分支结果'))
  const original = await openTrees({ ...options, fetch: provider.fetch })
  const session = await original.sessions.create({ name: '目标核对' })
  const branch = session.initialBranchId
  await session.send({ text: '旧项目内的材料', to: branch })
  await session.idle()
  const oldGuard = await session.guard(branch, 'model')
  await original.close()
  const open = (baseUrl: string, apiKey: string) =>
    openTrees({
      ...options,
      fetch: provider.fetch,
      connections: [{ ...options.connections[0], apiKey, baseUrl }],
    })
  const rotated = await open(fixture.baseUrl + '/', 'mock-changed-key')
  const same = await rotated.sessions.open(session.id)
  await same.send({ text: '同一目标可用', to: branch })
  await same.idle()
  assert.equal(provider.packets.length, 2)
  await rotated.close()
  const other = await open('https://new.example/gateway', 'different-key')
  t.after(() => other.close())
  const next = await other.sessions.open(session.id)
  const message = await next.send({ to: branch, text: '暂存' })
  await next.idle()
  assert.equal(provider.packets.length, 2)
  assert.equal((await next.delivery(message.messageId)).state, 'queued')
  const pending = (await next.snapshot()).branches[0]
  assert.equal(pending.stopped, 'model_target_changed')
  const lines = await next.history({ current: branch })
  const child = await next.fork({ from: { start: branch }, task: '继承旧目标' })
  const summary = await next.control({
    kind: 'replace',
    branch,
    guard: await next.guard(branch, 'replace'),
    mode: 'summary',
    range: { view: pending.source, firstSegment: lines[0].segment, lastSegment: lines[0].segment },
  })
  await next.idle()
  assert.equal(provider.packets.length, 2)
  assert.equal((await next.operation(summary.operationId))?.error, 'model_target_changed')
  assert.equal(
    (await next.snapshot()).branches.find((b) => b.id === child.branchId)?.stopped,
    'model_target_changed',
  )
  const cancel = await next.guard(branch, 'cancelJob', summary.operationId)
  await next.control({ branch, kind: 'cancelJob', guard: cancel, jobId: summary.operationId })
  await assert.rejects(
    next.control({
      branch,
      kind: 'model',
      model: 'local',
      guard: oldGuard,
    }),
    /stale_action/,
  )
  await next.control({
    branch,
    kind: 'model',
    model: 'local',
    guard: await next.guard(branch, 'model'),
  })
  await next.idle()
  assert.equal(provider.packets.length, 2)
  await next.control({
    branch,
    kind: 'drain',
    guard: await next.guard(branch, 'drain'),
  })
  await next.idle()
  assert.equal(provider.packets.length, 3)
  assert.equal((await next.delivery(message.messageId)).state, 'written')
  assert.match(JSON.stringify(provider.packets.at(-1)), /旧项目内的材料/)
})

test('数据子目录权限放宽时提示并继续创建会话和附件', async (t) => {
  if (process.platform === 'win32') return t.skip('Windows 不使用 POSIX 目录权限')
  const options = env(t)
  const sessions = join(options.dataDir, 'sessions')
  mkdirSync(sessions, { recursive: true })
  chmodSync(sessions, 0o777)
  const warnings: string[] = []
  const warn = t.mock.method(console, 'warn', (text: unknown) => warnings.push(String(text)))
  const app = await openTrees(options)
  try {
    const view = await app.workspace()
    const session = await app.sessions.create({ name: '宽松权限' })
    assert.ok(session.id)
    const folder = join(options.dataDir, 'attachments', view.id)
    mkdirSync(folder, { recursive: true })
    chmodSync(folder, 0o777)
    const file = app.attachments.create({ name: 'note.txt', data: Buffer.from('ok') })
    assert.equal(app.attachments.content(file.id).data.toString(), 'ok')
    assert.ok(warnings.some((text) => /chmod 700/.test(text)))
    assert.ok(warn.mock.callCount() >= 2)
  } finally {
    t.mock.restoreAll()
    await app.close()
  }
})

test('数据目录的 sessions 子目录可以是符号链接', async (t) => {
  const options = env(t)
  const target = join(options.home, 'external-sessions')
  mkdirSync(target)
  mkdirSync(options.dataDir)
  linkDirectory(target, join(options.dataDir, 'sessions'))
  const provider = capture(() => frames('完成'))
  let app = await openTrees({ ...options, fetch: provider.fetch })
  t.after(() => app.close())
  const session = await app.sessions.create({ name: '链接目录' })
  const opened = await app.sessions.open(session.id)
  await opened.send({ to: opened.initialBranchId, text: '你好' })
  await opened.idle()
  assert.equal(provider.packets.length, 1)
  assert.ok(existsSync(join(target, session.id, 'state.db')))
  await app.close()
  app = await openTrees({ ...options, fetch: provider.fetch })
  const list = await app.sessions.list()
  assert.deepEqual(
    list.items.map((x) => x.id),
    [session.id],
  )
})
