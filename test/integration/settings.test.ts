import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { openConfiguration } from '../../src/sdk/configuration.ts'
import { fixture } from '../support/completions.ts'
import { type FileLink, linkDirectory, linkFile } from '../support/links.ts'

test('只允许项目选择已授权的模型，指令和技能保留来源与版本，连接凭据不进入视图', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-settings-')),
    root = join(home, 'project'),
    dataDir = join(home, '.trees')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const dir of [home, root]) {
    mkdirSync(join(dir, '.trees'), { recursive: true })
    mkdirSync(join(dir, '.agents/skills/review'), { recursive: true })
    writeFileSync(
      join(dir, '.agents/skills/review/SKILL.md'),
      '---\nname: review\ndescription: 复核\n---\n' + (dir === home ? '通用方法' : '本地方法'),
    )
  }
  writeFileSync(join(dataDir, 'AGENTS.md'), '通用指令')
  writeFileSync(join(root, 'AGENTS.md'), '本地指令')
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ model: 'one' }))
  const configPath = join(root, '.trees/settings.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      model: 'two',
      connections: [{ id: 'two', baseUrl: 'https://invalid.example' }],
      appearance: { theme: 'dark' },
    }),
  )
  const c = await openConfiguration({
    workspace: root,
    home,
    dataDir,
    connections: [
      { id: 'one', ...fixture },
      { id: 'two', ...fixture, model: 'other' },
    ],
    trusted: true,
  })
  const view = c.view()
  assert.equal(view.model, 'two')
  assert.equal(view.source, 'project')
  assert.equal(c.connection('two').baseUrl, fixture.baseUrl)
  assert.doesNotMatch(JSON.stringify(view), /testing-only|invalid.example|本地方法|通用方法/)
  assert.deepEqual(
    view.skills.map((x) => x.source),
    ['global', 'project'],
  )
  const key = view.skills[1].id
  const instructions = c.instructions()
  assert.match(instructions, /通用指令[\s\S]*本地指令/)
  assert.doesNotMatch(instructions, /本地方法|通用方法/)
  assert.match(instructions, /share.*files/)
  assert.match(instructions, /Shell commands are disabled/)
  const sent = c.selectSkills([key])
  assert.equal(sent[key], c.readSkill(key))
  writeFileSync(join(root, '.agents/skills/review/SKILL.md'), '已变化')
  assert.throws(() => c.readSkill(key), /skill_changed/)
  assert.match(sent[key], /---\nname: review\ndescription: 复核\n---\n本地方法/)
  assert.deepEqual(c.selectSkills([key]), { [c.view().skills[1].id]: '已变化' })
  assert.doesNotMatch(c.instructions(), /本地方法|已变化/)
  writeFileSync(configPath, '{"model":"other"}')
  assert.throws(() => c.view(), /unknown_model/)
})

test('服务记住连接地址、默认模型和密钥，重开后仍可用，更新与清除同步写入磁盘', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-save-')),
    workspace = join(home, 'project')
  t.after(() => rmSync(home, { force: true, recursive: true }))
  mkdirSync(workspace)
  const o = { workspace, home, trusted: true }
  const c = await openConfiguration(o)
  const view = c.addConnection({ ...fixture, id: 'local' }, true)
  assert.equal(view.connections[0].available, true)
  c.setDefault('local', 'global', view.version)
  const settings = join(home, '.trees/settings.json')
  assert.match(readFileSync(settings, 'utf8'), /testing-only/)
  assert.doesNotMatch(JSON.stringify(view), /testing-only|apiKey|credentialRef/)
  const reopened = await openConfiguration(o)
  const saved = reopened.view()
  assert.equal(saved.model, 'local')
  assert.equal(saved.connections[0].available, true)
  assert.equal(reopened.connection('local').apiKey, 'testing-only')
  assert.throws(() => reopened.supply('local', 'new', 'stale'), /settings_changed/)
  const updated = reopened.supply('local', 'new', saved.version)
  assert.equal(updated.connections[0].available, true)
  assert.equal(reopened.connection('local').apiKey, 'new')
  assert.equal(reopened.connection('local').baseUrl, fixture.baseUrl)
  assert.match(readFileSync(settings, 'utf8'), /"apiKey": "new"/)
  assert.doesNotMatch(JSON.stringify(updated), /"new"|testing-only|apiKey|credentialRef/)
  const cleared = reopened.forget('local', updated.version)
  assert.equal(cleared.connections[0].available, false)
  assert.equal(reopened.connection('local').apiKey, '')
  assert.doesNotMatch(readFileSync(settings, 'utf8'), /testing-only|"new"|apiKey/)
  const afterClear = await openConfiguration(o)
  assert.equal(afterClear.view().connections[0].available, false)
  const next = reopened.addConnection({ ...fixture, id: 'temporary' })
  assert.throws(() => reopened.setDefault('temporary', 'project', next.version), /temporary_connection/)
  assert.doesNotMatch(readFileSync(settings, 'utf8'), /temporary/)
})

test('启动时的连接密钥和 TREES_KEY_* 优先于已保存密钥，未提供时回退保存值', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-env-key-')),
    workspace = join(home, 'project')
  t.after(() => rmSync(home, { force: true, recursive: true }))
  mkdirSync(workspace)
  const o = { workspace, home, trusted: true }
  const created = await openConfiguration(o)
  created.addConnection({ ...fixture, id: 'local', apiKey: 'saved-key' }, true)
  const disk = JSON.parse(readFileSync(join(home, '.trees/settings.json'), 'utf8')) as {
    connections: { credentialRef: string }[]
  }
  const ref = disk.connections[0].credentialRef
  assert.match(ref, /^TREES_KEY_/)
  const external = await openConfiguration({
    ...o,
    credentials: async (name) => (name === ref ? 'env-key' : undefined),
  })
  assert.equal(external.connection('local').apiKey, 'env-key')
  const supplied = await openConfiguration({
    ...o,
    connections: [{ ...fixture, id: 'local', apiKey: 'startup-key' }],
  })
  assert.equal(supplied.connection('local').apiKey, 'startup-key')
  const fallback = await openConfiguration({ ...o, credentials: async () => undefined })
  assert.equal(fallback.connection('local').apiKey, 'saved-key')
})

test('启动时可为已记住的同名同地址模型补密钥，不允许同名不同路径或模型混用', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-match-')),
    workspace = join(home, 'project')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(workspace)
  const o = { workspace, home, trusted: true }
  const profile = { ...fixture, id: 'local', maxBatchBytes: 9000 }
  const saved = await openConfiguration(o)
  saved.addConnection(profile, true)
  const current = await openConfiguration({
    ...o,
    connections: [{ ...fixture, id: 'local', baseUrl: fixture.baseUrl + '/', apiKey: 'new-local' }],
  })
  assert.equal(current.connection('local').apiKey, 'new-local')
  assert.equal(current.connection('local').maxBatchBytes, 9000)
  for (const conflict of [{ baseUrl: fixture.baseUrl + '-other' }, { model: 'different' }]) {
    await assert.rejects(
      openConfiguration({ ...o, connections: [{ ...profile, ...conflict }] }),
      /connection_exists/,
    )
  }
  await assert.rejects(openConfiguration({ ...o, connections: [profile, profile] }), /connection_exists/)
})

test('先核对所有连接和完整目标，再取真正需要的凭据。失败后同一服务可按修正的配置重试', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-keys-')),
    workspace = join(home, 'sample')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(workspace)
  mkdirSync(join(home, '.trees'))
  const settings = join(home, '.trees', 'settings.json')
  const { apiKey: _, ...base } = fixture
  const first = { ...base, id: 'a', credentialRef: 'one' }
  const update = (extra: object[]) =>
    writeFileSync(settings, JSON.stringify({ connections: [first, ...extra] }))
  const requests: string[] = []
  const options = {
    workspace,
    home,
    trusted: true,
    credentials: async (ref: string) => {
      requests.push(ref)
      return 'test-' + ref
    },
  }
  const { connectionScope } = await import('../../src/sdk/configuration.ts')
  const retry = connectionScope()
  update([{ ...first, id: 'bad', credentialRef: 'two', baseUrl: 'file:///tmp/model' }])
  await assert.rejects(openConfiguration(options, retry), /invalid_endpoint/)
  assert.deepEqual(requests, [])
  update([])
  await assert.rejects(
    openConfiguration({ ...options, connections: [{ ...first, baseUrl: base.baseUrl + '-other' }] }),
    /connection_exists/,
  )
  assert.deepEqual(requests, [])
  const ready = await openConfiguration({ ...options, connections: [{ ...fixture, id: 'a' }] }, retry)
  assert.deepEqual(requests, [])
  assert.equal(ready.connection('a').apiKey, fixture.apiKey)
  await openConfiguration({ ...options, trusted: false })
  assert.deepEqual(requests, [])
  const stored = await openConfiguration(options)
  assert.deepEqual(requests, ['one'])
  assert.equal(stored.connection('a').apiKey, 'test-one')
})

test('数据区不能充当项目，数据目录与全局控制文件仍拒绝硬链接', (t) => checkGlobalLinks(t, 'hard'))
test('数据区不能充当项目，数据目录与全局控制文件仍拒绝符号链接', (t) => checkGlobalLinks(t, 'symbolic'))

async function checkGlobalLinks(t: TestContext, kind: FileLink) {
  const { unlinkSync } = await import('node:fs')
  const home = mkdtempSync(join(tmpdir(), 'trees-global-controls-')),
    workspace = join(home, 'work'),
    dataDir = join(home, 'data')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const dir of [workspace, dataDir, join(dataDir, 'sessions'), join(home, '.agents/skills/task')])
    mkdirSync(dir, { recursive: true })
  const config = { workspace, dataDir, home, trusted: true }
  await assert.rejects(
    openConfiguration({ ...config, workspace: join(dataDir, 'sessions') }),
    /data_in_workspace/,
  )
  const cases: [string, string, string][] = [
    [
      join(dataDir, 'settings.json'),
      join(dataDir, 'settings-target.json'),
      JSON.stringify({ connections: [] }),
    ],
    [join(dataDir, 'AGENTS.md'), join(dataDir, 'notes.md'), 'private'],
    [
      join(home, '.agents/skills/task/SKILL.md'),
      join(home, '.agents/skills/task/SHARED.md'),
      '---\nname: task\n---\nshared',
    ],
  ]
  for (const [path, target, content] of cases) {
    writeFileSync(target, content)
    if (!linkFile(t, kind, target, path)) return
    await assert.rejects(
      openConfiguration(config).then((c) => c.view()),
      /unsafe_control_file/,
    )
    unlinkSync(path)
  }
}

test('已信任项目的控制文件可以链接到项目内的硬链接文件', (t) => checkProjectControlLinks(t, 'hard'))
test('已信任项目的控制文件可以链接到项目内的符号链接文件', (t) =>
  checkProjectControlLinks(t, 'symbolic'))

async function checkProjectControlLinks(t: TestContext, kind: FileLink) {
  const { lstatSync } = await import('node:fs')
  const base = mkdtempSync(join(tmpdir(), 'trees-project-controls-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home'),
    dataDir = join(base, 'data'),
    workspace = join(base, 'work')
  for (const dir of [
    home,
    dataDir,
    workspace,
    join(workspace, '.agents/skills/task'),
    join(workspace, '.trees'),
  ])
    mkdirSync(dir, { recursive: true })
  writeFileSync(join(workspace, 'CLAUDE.md'), '# Rules\nPROJECT_RULE\n')
  writeFileSync(
    join(workspace, '.agents/skills/task/SHARED.md'),
    '---\nname: task\ndescription: demo\n---\nSKILL_RULE\n',
  )
  writeFileSync(join(workspace, '.trees/shared.json'), JSON.stringify({ model: 'one' }))
  const links: [string, string][] = [
    [join(workspace, 'AGENTS.md'), join(workspace, 'CLAUDE.md')],
    [join(workspace, '.agents/skills/task/SKILL.md'), join(workspace, '.agents/skills/task/SHARED.md')],
    [join(workspace, '.trees/settings.json'), join(workspace, '.trees/shared.json')],
  ]
  for (const [path, target] of links) if (!linkFile(t, kind, target, path)) return
  const config = {
    workspace,
    home,
    dataDir,
    trusted: true,
    connections: [
      { id: 'one', ...fixture },
      { id: 'two', ...fixture, model: 'small' },
    ],
  }
  const opened = await openConfiguration(config)
    .then((c) => ({ c, view: c.view() }))
    .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))
  if (opened instanceof Error) assert.fail(opened.message)
  const { c, view } = opened
  assert.equal(view.model, 'one')
  assert.equal(view.source, 'project')
  assert.deepEqual(
    view.skills.map((x) => x.name),
    ['task'],
  )
  assert.match(c.instructions(), /PROJECT_RULE/)
  assert.match(Object.values(c.selectSkills([view.skills[0].id]))[0], /SKILL_RULE/)
  const saved = c.setDefault('two', 'project', view.version)
  assert.equal(saved.model, 'two')
  assert.equal(saved.source, 'project')
  const settings = join(workspace, '.trees/settings.json'),
    shared = join(workspace, '.trees/shared.json')
  if (kind === 'symbolic') {
    assert.equal(lstatSync(settings).isSymbolicLink(), true)
    assert.deepEqual(JSON.parse(readFileSync(shared, 'utf8')), { model: 'two' })
  } else {
    assert.equal(lstatSync(settings).isSymbolicLink(), false)
    assert.equal(lstatSync(settings).nlink, 1)
    assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), { model: 'two' })
    assert.deepEqual(JSON.parse(readFileSync(shared, 'utf8')), { model: 'one' })
  }
  const reopened = await openConfiguration(config)
  assert.equal(reopened.view().model, 'two')
}

test('项目控制文件链接到项目外时也按解析后的目标读取', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'trees-outside-controls-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home'),
    dataDir = join(base, 'data'),
    workspace = join(base, 'work'),
    outside = join(base, 'outside')
  for (const dir of [
    home,
    dataDir,
    workspace,
    outside,
    join(workspace, '.agents/skills/task'),
    join(workspace, '.trees'),
  ])
    mkdirSync(dir, { recursive: true })
  writeFileSync(join(outside, 'AGENTS.md'), '# Outside\nOUTSIDE_RULE\n')
  writeFileSync(join(outside, 'SKILL.md'), '---\nname: task\ndescription: outside\n---\nOUTSIDE_SKILL\n')
  writeFileSync(join(outside, 'settings.json'), JSON.stringify({ model: 'one' }))
  const links: [string, string][] = [
    ['AGENTS.md', join(outside, 'AGENTS.md')],
    [join('.agents', 'skills', 'task', 'SKILL.md'), join(outside, 'SKILL.md')],
    [join('.trees', 'settings.json'), join(outside, 'settings.json')],
  ]
  for (const [name, target] of links) if (!linkFile(t, 'symbolic', target, join(workspace, name))) return
  const config = {
    workspace,
    home,
    dataDir,
    trusted: true,
    connections: [
      { id: 'one', ...fixture },
      { id: 'two', ...fixture, model: 'small' },
    ],
  }
  const c = await openConfiguration(config)
  const view = c.view()
  assert.equal(view.model, 'one')
  assert.equal(view.source, 'project')
  assert.deepEqual(
    view.skills.map((x) => x.name),
    ['task'],
  )
  assert.match(c.instructions(), /OUTSIDE_RULE/)
  assert.match(Object.values(c.selectSkills([view.skills[0].id]))[0], /OUTSIDE_SKILL/)
  const saved = c.setDefault('two', 'project', view.version)
  assert.equal(saved.model, 'two')
  assert.deepEqual(JSON.parse(readFileSync(join(outside, 'settings.json'), 'utf8')), {
    model: 'two',
  })
  assert.equal((await openConfiguration(config)).view().model, 'two')
})

test('一次授权同服务多个模型，增补、换钥和清除仅影响这一组，重启保留模型和密钥', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-presets-')),
    workspace = join(home, 'work')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(workspace)
  const o = { workspace, home, trusted: true }
  const c = await openConfiguration(o)
  const request = {
    preset: 'openai',
    models: ['gpt-5.4', 'gpt-4.1'],
    remember: true,
    apiKey: 'sk-fake-in-memory',
    version: c.view().version,
  }
  assert.throws(() => c.addPreset({ ...request, models: ['gpt-5.4', 'unknown'] }), /invalid_preset/)
  assert.equal(c.view().connections.length, 0)
  const a = c.addPreset(request)
  const [first, second] = a.connections
  assert.equal(first.id, 'openai/gpt-5.4')
  assert.equal(first.shared, 2)
  assert.equal(first.baseUrl, 'https://api.openai.com/v1')
  assert.equal(first.recommended, 'medium')
  assert.deepEqual(first.levels, ['off', 'low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(second.levels, [])
  assert.equal(c.connection(second.id).apiKey, request.apiKey)
  assert.throws(
    () => c.addPreset({ ...request, version: a.version, models: ['gpt-5.4', 'gpt-5.5'] }),
    /connection_exists/,
  )
  assert.equal(c.view().connections.length, 2)
  const extra = {
    preset: 'openai',
    models: ['gpt-5.5'],
    remember: true,
    existing: first.id,
    version: a.version,
  }
  assert.throws(
    () => c.addPreset({ ...extra, preset: 'deepseek', models: ['deepseek-flash'] }),
    /invalid_preset/,
  )
  const b = c.addPreset(extra)
  assert.equal(b.connections[2].shared, 3)
  const settings = join(home, '.trees/settings.json')
  assert.match(readFileSync(settings, 'utf8'), /sk-fake-in-memory/)
  assert.doesNotMatch(JSON.stringify(a), /sk-fake|apiKey|credentialRef/)
  assert.throws(() => c.supply(first.id, 'sk-invalid', a.version), /settings_changed/)
  const updated = c.supply(first.id, 'sk-rotated-test', b.version)
  assert.equal(c.connection(second.id).apiKey, 'sk-rotated-test')
  assert.equal(c.connection(extra.existing ?? first.id).apiKey, 'sk-rotated-test')
  assert.equal(c.connection('openai/gpt-5.5').apiKey, 'sk-rotated-test')
  assert.doesNotMatch(JSON.stringify(updated), /sk-fake|sk-rotated|apiKey|credentialRef/)
  assert.match(readFileSync(settings, 'utf8'), /sk-rotated-test/)
  const reopened = await openConfiguration(o)
  assert.ok(reopened.view().connections.every((x) => x.available && x.shared === 3))
  assert.equal(reopened.connection(first.id).apiKey, 'sk-rotated-test')
  assert.equal(reopened.connection(second.id).apiKey, 'sk-rotated-test')
  const next = c.forget(second.id, updated.version)
  assert.ok(next.connections.every((x) => !x.available))
  assert.equal(c.connection(first.id).apiKey, '')
  assert.doesNotMatch(readFileSync(settings, 'utf8'), /sk-fake|sk-rotated|"apiKey"/)
  const reloaded = await openConfiguration(o)
  assert.equal(reloaded.view().connections.length, 3)
  assert.ok(reloaded.view().connections.every((x) => !x.available && x.shared === 3))
  assert.equal(reloaded.connection(first.id).preset, 'openai')
})

test('预设模型可原地覆盖思考方式和容量上限，保存后重启保留', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-preset-edit-')),
    workspace = join(home, 'work')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(workspace)
  const o = { workspace, home, trusted: true }
  const c = await openConfiguration(o)
  const added = c.addPreset({
    preset: 'openai',
    models: ['gpt-5.4', 'gpt-4.1'],
    remember: true,
    apiKey: 'sk-fake-in-memory',
    version: c.view().version,
  })
  const id = added.connections[0].id
  const sibling = added.connections[1].id
  assert.equal(added.connections[0].editable, true)
  assert.equal(added.connections[0].shared, 2)
  const edited = c.editModel({
    id,
    version: added.version,
    reasoning: 'deepseek',
    maxTokens: 200000,
    contextWindow: 600000,
    baseUrl: 'http://relay.local:8080/v1/',
  })
  const saved = edited.connections.find((x) => x.id === id)
  assert.equal(saved?.baseUrl, 'http://relay.local:8080/v1')
  assert.equal(saved?.preset, 'openai')
  assert.equal(saved?.reasoning, 'deepseek')
  assert.equal(saved?.protocol, 'deepseek')
  assert.equal(saved?.maxTokens, 200000)
  assert.equal(saved?.contextWindow, 600000)
  const reloaded = await openConfiguration(o)
  const again = reloaded.view().connections.find((x) => x.id === id)
  assert.equal(again?.baseUrl, 'http://relay.local:8080/v1')
  assert.equal(again?.preset, 'openai')
  assert.equal(again?.shared, 2)
  assert.equal(again?.reasoning, 'deepseek')
  assert.equal(again?.protocol, 'deepseek')
  assert.equal(again?.contextWindow, 600000)
  assert.equal(reloaded.connection(id).baseUrl, 'http://relay.local:8080/v1')
  assert.equal(
    reloaded.view().connections.find((x) => x.id === sibling)?.baseUrl,
    'https://api.openai.com/v1',
  )
  const extra = c.addPreset({
    preset: 'openai',
    models: ['gpt-4o'],
    remember: true,
    existing: id,
    version: edited.version,
  })
  assert.equal(extra.connections.find((x) => x.id === 'openai/gpt-4o')?.shared, 3)
  const againLoaded = await openConfiguration(o)
  assert.equal(againLoaded.view().connections.length, 3)
  assert.equal(againLoaded.connection('openai/gpt-4o').baseUrl, 'https://api.openai.com/v1')
})

test('自定义模型可修改服务地址，保留密钥并重启可用', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-custom-edit-')),
    workspace = join(home, 'work')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(workspace)
  const o = { workspace, home, trusted: true }
  const c = await openConfiguration(o)
  const added = c.addConnection(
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
  const saved = JSON.parse(readFileSync(join(home, '.trees', 'settings.json'), 'utf8')).connections[0]
  assert.ok(saved.credentialRef)
  assert.equal(saved.apiKey, 'sk-custom-test')
  const edited = c.editModel({
    id: 'custom',
    version: added.version,
    baseUrl: 'http://relay.local:4321/v1/',
    maxTokens: 4096,
  })
  assert.equal(edited.connections[0].baseUrl, 'http://relay.local:4321/v1')
  assert.equal(edited.connections[0].available, true)
  assert.equal(edited.connections[0].shared, 1)
  assert.equal(c.connection('custom').apiKey, 'sk-custom-test')
  const reloaded = await openConfiguration(o)
  const again = reloaded.view().connections.find((x) => x.id === 'custom')
  assert.equal(again?.baseUrl, 'http://relay.local:4321/v1')
  assert.equal(again?.available, true)
  assert.equal(reloaded.connection('custom').apiKey, 'sk-custom-test')
  assert.deepEqual(
    JSON.parse(readFileSync(join(home, '.trees', 'settings.json'), 'utf8')).connections[0].baseUrl,
    'http://relay.local:4321/v1',
  )
})

test('在任何建目录和读取密钥动作之前检查数据目录的实际位置，并拒绝用敏感目录作为工作区', async (t) => {
  const { existsSync, renameSync } = await import('node:fs')
  const home = mkdtempSync(join(tmpdir(), 'trees-roots-')),
    workspace = join(home, 'project')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(workspace)
  const alias = join(home, 'alias')
  linkDirectory(workspace, alias)
  const options = { home, workspace, trusted: true, readOnly: true }
  await assert.rejects(
    openConfiguration({ ...options, dataDir: join(alias, 'should-not-exist') }),
    /data_in_workspace/,
  )
  assert.equal(existsSync(join(workspace, 'should-not-exist')), false)
  for (const name of ['.ssh/keys', '.git', '.trees', '.aws']) {
    const path = join(workspace, name)
    mkdirSync(path, { recursive: true })
    await assert.rejects(openConfiguration({ ...options, workspace: path }), /protected_path/)
  }
  const target = join(home, 'profiles')
  mkdirSync(target)
  if (process.platform !== 'win32') {
    const { chmodSync } = await import('node:fs')
    chmodSync(target, 0o770)
    await assert.rejects(openConfiguration({ ...options, dataDir: target }), /unsafe_data_permissions/)
    chmodSync(target, 0o700)
  }
  const workspaceData = join(home, 'data')
  linkDirectory(target, workspaceData)
  await assert.rejects(
    openConfiguration({ ...options, dataDir: workspaceData }),
    /unsafe_data_directory/,
  )
  const c = await openConfiguration(options)
  renameSync(join(home, '.trees'), join(home, 'original'))
  linkDirectory(target, join(home, '.trees'))
  const profile = { ...fixture, id: 'do-not-write' }
  assert.throws(() => c.addConnection(profile, true), /unsafe_data_directory/)
  assert.equal(existsSync(join(target, 'settings.json')), false)
})

test('取消项目默认时保留其他配置，明确跟随全局。过期操作和只读项目都不能重写默认', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-defaults-')),
    workspace = join(home, 'project')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(workspace, '.trees'), { recursive: true })
  const path = join(workspace, '.trees/settings.json')
  writeFileSync(path, JSON.stringify({ model: 'missing', extra: true }))
  const options = {
    home,
    workspace,
    trusted: true,
    connections: [
      { id: 'one', ...fixture },
      { id: 'two', ...fixture, model: 'small' },
    ],
  }
  const c = await openConfiguration(options)
  const before = c.view(false)
  const global = c.setDefault('two', 'global', before.version)
  assert.equal(global.missingDefault, true)
  assert.throws(() => c.setDefault(null, 'project', before.version), /settings_changed/)
  const locked = await openConfiguration({ ...options, readOnly: true })
  assert.throws(() => locked.setDefault(null, 'project', locked.view(false).version), /read_only/)
  const followed = c.setDefault(null, 'project', global.version)
  assert.equal(followed.source, 'global')
  assert.equal(followed.model, 'two')
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { extra: true })
  assert.equal(c.setDefault(null, 'global', followed.version).model, 'one')
})

test('新设置超过重开时的读取上限，不能替换现有文件或留下半个连接', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-large-settings-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const workspace = join(home, 'project')
  mkdirSync(workspace)
  const c = await openConfiguration({ home, workspace, trusted: true })
  const path = join(home, '.trees/settings.json')
  const original = JSON.stringify({ unchanged: 'x'.repeat(1024 * 1024 - 32) })
  writeFileSync(path, original)
  assert.throws(() => c.addConnection({ id: 'oversized', ...fixture }, true), /settings_too_large/)
  assert.equal(readFileSync(path, 'utf8') === original, true)
  assert.equal(c.view().connections.length, 0)
})
