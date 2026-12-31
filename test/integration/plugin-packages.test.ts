import assert from 'node:assert/strict'
import childProcess, { type SpawnOptions } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import {
  openPluginLibrary,
  openProjectPlugins,
  type PluginInstance,
} from '../../src/sdk/plugin-host/index.ts'
import { linkDirectory } from '../support/links.ts'

type Manager = ReturnType<typeof openProjectPlugins>
type ProjectOptions = Parameters<typeof openProjectPlugins>[0]
function change(host: Manager, action: object) {
  return host.change({ scope: 'project', confirmed: true, revision: host.view().revision, ...action })
}
function fixture(t: TestContext) {
  const base = realpathSync.native(tmpdir())
  const dir = mkdtempSync(join(base, 'trees-plugins-'))
  const data = join(dir, 'data')
  const a = join(dir, 'a', 'Atlas')
  const b = join(dir, 'b', 'Atlas')
  for (const folder of [data, a, b]) mkdirSync(folder, { recursive: true })
  const checkData = () => assert.equal(realpathSync.native(data), data)
  const library = openPluginLibrary({ data, checkData })
  const hosts: Manager[] = []
  t.after(async () => {
    await Promise.all(hosts.map((host) => host.close()))
    assert.equal(dirname(realpathSync.native(dir)), base)
    rmSync(dir, { recursive: true })
  })
  const entries: PluginInstance[] = []
  const stopped: PluginInstance[] = []
  const open = (root = a, options: Partial<ProjectOptions> = {}) => {
    const host = openProjectPlugins({
      root,
      data,
      checkData,
      workspaceId: root,
      allowed: () => true,
      busy: () => false,
      activate(context, entry) {
        assert.equal(context.current(), true)
        assert.ok(typeof entry === 'function')
        entries.push(context)
        const cleanup = entry(context)
        return async () => {
          assert.equal(context.current(), false)
          assert.equal(context.signal.aborted, true)
          stopped.push(context)
          await cleanup?.()
        }
      },
      ...options,
    })
    hosts.push(host)
    return host
  }
  function global(action: object) {
    return library.change({
      scope: 'global',
      confirmed: true,
      revision: library.view().revision,
      ...action,
    })
  }
  return { dir, data, a, b, library, global, entries, stopped, open }
}

test('无项目的空库拒绝过期移除，仍可列出和独立导入同名文件，不运行入口', async (t) => {
  const { dir, library, global } = fixture(t)
  const missing = { kind: 'remove', id: randomUUID(), version: '0'.repeat(64) }
  await assert.rejects(global(missing), /stale_plugin/)
  assert.deepEqual(library.view().packages, [])
  const source = join(dir, 'sample.mjs')
  const marker = join(dir, 'entry-ran')
  writeFileSync(
    source,
    "import fs from 'node:fs'; fs.writeFileSync(" + JSON.stringify(marker) + ",'ran')",
  )
  const action = { kind: 'import', source }
  const before = library.view().revision
  const first = await global(action)
  await assert.rejects(global({ ...action, revision: before }), /stale_plugin/)
  await assert.rejects(global({ ...action, confirmed: false }), /invalid_plugin_change/)
  await assert.rejects(global({ ...action, scope: 'project' }), /invalid_plugin_change/)
  await assert.rejects(global({ ...action, enabled: true }), /invalid_plugin_change/)
  const second = await global(action)
  assert.equal(second.packages.length, 2)
  const [x, y] = second.packages
  assert.equal(first.packages[0].id, x.id)
  assert.notEqual(x.id, y.id)
  assert.equal(x.versions[0].version, y.versions[0].version)
  assert.equal(x.versions[0].usedBy, 0)
  assert.equal(existsSync(marker), false)
})

test('仓库插件须私有导入后单独启用，权限受限时能停用，其他同名项目没有副本', async (t) => {
  const { a, b, open, library, entries, stopped } = fixture(t)
  const source = join(a, '.trees', 'plugins', 'extension.mjs')
  mkdirSync(dirname(source), { recursive: true })
  writeFileSync(source, 'export default () => {}')
  const first = open()
  const other = open(b)
  await Promise.all([first.start(), other.start()])
  assert.deepEqual(first.view().discovered, [source])
  const { packages } = await change(first, { kind: 'import', source })
  const { id, versions } = packages[0]
  assert.equal(packages[0].scope, 'project')
  assert.deepEqual(library.view().packages, [])
  assert.deepEqual(other.view().packages, [])
  assert.equal(entries.length, 0)
  const enable = { kind: 'enable', id, version: versions[0].version }
  await assert.rejects(change(other, enable), /stale_plugin/)
  await assert.rejects(change(first, { ...enable, confirmed: false }), /invalid_plugin_change/)
  const active = await change(first, enable)
  assert.equal(active.bindings[0].instance, entries[0].instance)
  assert.equal(entries.length, 1)
  await first.close()
  assert.deepEqual(stopped, entries)
  const restricted = open(a, { allowed: () => false })
  await restricted.start()
  assert.equal(restricted.view().allowed, false)
  assert.equal(restricted.view().bindings[0].instance, undefined)
  await assert.rejects(change(restricted, enable), /plugin_not_allowed/)
  await assert.rejects(change(restricted, { kind: 'import', source }), /plugin_not_allowed/)
  await change(restricted, { kind: 'disable', id })
  await restricted.close()
  const restored = open()
  await restored.start()
  assert.equal(restored.view().bindings[0].enabled, false)
  assert.equal(entries.length, 1)
})

test('共享库从单文件升级为不同名的目录，选择、开关和运行依赖在两个项目独立生效', async (t) => {
  const { dir, a, b, open, global, entries, library } = fixture(t)
  const source = join(dir, 'original.cjs')
  writeFileSync(
    source,
    "let opened = false; module.exports = () => { if(opened)throw Error('shared cache'); opened=true }",
  )
  const item = (await global({ kind: 'import', source })).packages[0]
  const { id } = item
  const old = item.versions[0].version
  const enable = { kind: 'enable', id, version: old }
  let busy = false
  const one = open(a, { busy: async () => busy })
  const two = open(b)
  await Promise.all([one.start(), two.start()])
  await change(one, enable)
  assert.equal(two.view().bindings.length, 0)
  const once = library.view().revision
  await change(two, enable)
  await assert.rejects(global({ kind: 'remove', id, version: old, revision: once }), /stale_plugin/)
  assert.equal(library.view().packages[0].versions[0].usedBy, 2)
  assert.equal(entries.length, 2)
  const stale = one.view().revision
  await change(one, { kind: 'switches', id, commands: false, tools: true })
  await assert.rejects(change(one, { kind: 'disable', id, revision: stale }), /stale_plugin/)
  assert.equal(entries[0].commands, false)
  assert.equal(entries[0].tools, true)
  assert.equal(entries[1].commands, true)
  assert.equal(two.view().bindings[0].commands, true)
  writeFileSync(source, "throw Error('external edit')")
  const reloaded = (await change(one, { kind: 'reload', id })).bindings[0]
  assert.equal(reloaded.instance, entries[2].instance)
  assert.equal(reloaded.commands, false)
  assert.equal(entries[0].current(), false)
  assert.equal(entries[1].current(), true)

  const folder = join(dir, 'new-name')
  const dependency = join(folder, 'node_modules', 'fixture-extension-dependency')
  mkdirSync(dependency, { recursive: true })
  writeFileSync(join(dependency, 'index.js'), "module.exports = () => 'installed'")
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'board', main: './server.mjs' }))
  writeFileSync(
    join(folder, 'server.mjs'),
    "import value from 'fixture-extension-dependency'; export default () => {if(value()!=='installed')throw Error('dependency')}",
  )
  const component = join(folder, 'component.js')
  writeFileSync(component, 'export default 1')
  const update = { kind: 'import', id, source: folder }
  await assert.rejects(change(one, update), /stale_plugin/)
  const added = (await global(update)).packages[0]
  assert.equal(added.id, id)
  assert.equal(added.versions.length, 2)
  assert.equal(added.versions[0].name, 'board')
  assert.equal(added.versions[0].source, folder)
  assert.equal(added.versions[1].version, old)
  assert.equal(added.versions[1].usedBy, 2)
  assert.equal(one.view().bindings[0].version, old)
  assert.equal(two.view().bindings[0].version, old)
  const repeated = (await global(update)).packages[0]
  assert.deepEqual(repeated, added)
  writeFileSync(component, 'export default 2')
  const latest = (await global(update)).packages[0].versions[0]
  assert.notEqual(latest.version, added.versions[0].version)
  writeFileSync(join(dependency, 'index.js'), "throw Error('external change')")
  busy = true
  const select = { kind: 'enable', id, version: added.versions[0].version }
  await assert.rejects(change(one, select), /plugin_busy/)
  await assert.rejects(change(one, { kind: 'reload', id }), /plugin_busy/)
  assert.equal(entries[2].current(), true)
  busy = false
  const switched = (await change(one, select)).bindings[0]
  assert.equal(switched.version, select.version)
  assert.equal(switched.commands, false)
  assert.equal(switched.tools, true)
  assert.ok(switched.instance)
  assert.equal(entries[2].current(), false)
  assert.equal(one.asset(switched.instance, './component.js').toString(), 'export default 1')
  assert.throws(() => one.asset(entries[2].instance, 'component.js'), /stale_plugin/)
  assert.throws(() => two.asset(entries[3].instance, 'component.js'), /stale_plugin/)
  assert.equal(two.view().bindings[0].version, old)
  await change(one, { kind: 'switches', id, commands: true, tools: false })
  assert.equal(entries[3].tools, false)
  assert.equal(entries[3].commands, true)
  assert.equal(entries.length, 4)
  await one.close()
  const restored = open()
  await Promise.all([restored.start(), restored.start()])
  assert.equal(entries.length, 5)
  assert.equal(entries[4].tools, false)
  assert.equal(entries[4].version, select.version)
  assert.notEqual(entries[4].instance, entries[3].instance)
  assert.equal(restored.asset(entries[4].instance, 'component.js').toString(), 'export default 1')
  await global({ kind: 'remove', id, version: old })
  assert.equal(entries[1].current(), false)
  assert.equal(entries[4].current(), true)
  assert.deepEqual(two.view().bindings, [])
})

test('移除一版会撤销打开和关闭项目的授权，重新导入相同内容时也不再启动', async (t) => {
  const { a, b, dir, open, global, entries, stopped } = fixture(t)
  const first = open(a)
  const second = open(b)
  await Promise.all([first.start(), second.start()])
  const source = join(dir, 'test.mjs')
  const body = 'export default () => {}'
  writeFileSync(source, body)
  const { id, versions } = (await global({ kind: 'import', source })).packages[0]
  const version = versions[0].version
  const enable = { kind: 'enable', id, version }
  await change(first, enable)
  await change(second, enable)
  await second.close()
  writeFileSync(source, 'export default () => undefined')
  const update = { kind: 'import', id, source }
  await global(update)
  const removed = await global({ kind: 'remove', id, version })
  assert.equal(removed.packages[0].versions.length, 1)
  assert.equal(stopped.length, 2)
  assert.ok(entries.every((entry) => !entry.current()))
  writeFileSync(source, body)
  const restored = (await global(update)).packages[0]
  assert.equal(restored.id, id)
  assert.equal(restored.versions[0].version, version)
  assert.equal(restored.versions[0].usedBy, 0)
  const other = open(b)
  await other.start()
  assert.deepEqual(other.view().bindings, [])
  assert.deepEqual(first.view().bindings, [])
  assert.equal(entries.length, 2)
})

test('同一项目不得启动两次，重新创建同路径目录须重新授权', async (t) => {
  const { dir, a, open, entries, global } = fixture(t)
  const source = join(dir, 'program.mjs')
  writeFileSync(source, 'export default () => {}')
  const { id, versions } = (await global({ kind: 'import', source })).packages[0]
  const one = open()
  await one.start()
  await change(one, { kind: 'enable', id, version: versions[0].version })
  const duplicate = open()
  await duplicate.start()
  assert.equal(duplicate.view().bindings[0].error, 'plugin_busy')
  assert.equal(entries.length, 1)
  await duplicate.close()
  renameSync(a, join(dirname(a), 'previous'))
  mkdirSync(a)
  assert.throws(() => one.view(), /workspace_changed/)
  assert.equal(entries[0].signal.aborted, true)
  assert.equal(entries[0].current(), false)
  await one.close()
  const recreated = open()
  await recreated.start()
  assert.deepEqual(recreated.view().bindings, [])
  assert.equal(entries.length, 1)
})

test('只读当前副本中受信任的资源，拒绝入口越界、数据目录链接和副本更改，完整复制包内容', async (t) => {
  const { dir, open, global, data, entries } = fixture(t)
  const packageDir = join(dir, 'panel')
  mkdirSync(packageDir)
  const file = join(packageDir, 'package.json')
  writeFileSync(file, JSON.stringify({ name: 'panel', main: '../index.mjs' }))
  writeFileSync(join(dir, 'index.mjs'), 'throw Error("outside")')
  const store = { kind: 'import', source: packageDir }
  await assert.rejects(global(store), /invalid_plugin_package/)
  writeFileSync(file, JSON.stringify({ name: 'panel', main: 'index.mjs' }))
  writeFileSync(join(packageDir, 'index.mjs'), 'export default () => {}')
  writeFileSync(join(packageDir, 'component.js'), 'export default 1')
  writeFileSync(join(packageDir, 'credentials.json'), '{}')
  writeFileSync(join(packageDir, '.env'), 'TOKEN=fixture\n')
  writeFileSync(join(packageDir, '.npmrc'), 'registry=https://registry.example\n')
  writeFileSync(join(packageDir, '.package-lock.json'), '{"lockfileVersion":3}')
  mkdirSync(join(packageDir, '.bin'))
  writeFileSync(join(packageDir, '.bin', 'tool'), '#!/bin/sh\n')
  const linked = join(packageDir, 'alias')
  symlinkSync(data, linked, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(global(store), /invalid_plugin_package/)
  rmSync(linked)
  const { id, versions } = (await global(store)).packages[0]
  const home = join(data, 'plugins')
  const [snapshot] = readdirSync(home)
  assert.equal(existsSync(join(home, snapshot, 'credentials.json')), true)
  assert.equal(readFileSync(join(home, snapshot, 'credentials.json'), 'utf8'), '{}')
  assert.equal(existsSync(join(home, snapshot, '.env')), true)
  assert.equal(readFileSync(join(home, snapshot, '.env'), 'utf8'), 'TOKEN=fixture\n')
  assert.equal(
    readFileSync(join(home, snapshot, '.npmrc'), 'utf8'),
    'registry=https://registry.example\n',
  )
  assert.equal(readFileSync(join(home, snapshot, '.package-lock.json'), 'utf8'), '{"lockfileVersion":3}')
  assert.equal(readFileSync(join(home, snapshot, '.bin', 'tool'), 'utf8'), '#!/bin/sh\n')
  const host = open()
  await host.start()
  const enabled = await change(host, { kind: 'enable', id, version: versions[0].version })
  const { instance } = enabled.bindings[0]
  assert.ok(instance)
  assert.equal(host.asset(instance, 'component.js').toString(), 'export default 1')
  assert.equal(host.asset(instance, 'credentials.json').toString(), '{}')
  for (const name of ['../index.mjs', '/component.js', 'missing.js', 'a\\..\\component.js'])
    assert.throws(() => host.asset(instance, name), /invalid_plugin_asset/)
  writeFileSync(join(home, instance, 'component.js'), 'export default 2')
  assert.throws(() => host.asset(instance, 'component.js'), /plugin_changed/)
  writeFileSync(join(home, snapshot, 'index.mjs'), 'throw Error("replacement")')
  const failed = await change(host, { kind: 'reload', id })
  assert.equal(failed.bindings[0].error, 'plugin_changed')
  assert.equal(failed.bindings[0].instance, undefined)
  assert.equal(entries.length, 1)
  assert.throws(() => host.asset(instance, 'component.js'), /stale_plugin/)
  // Importing a clean copy with the same content hash can recover the
  // damaged installation without a second version or an implicit restart.
  const repaired = (await global({ ...store, id })).packages[0]
  assert.equal(repaired.versions.length, 1)
  assert.equal(entries.length, 1)
  const recovered = await change(host, { kind: 'reload', id })
  assert.equal(recovered.bindings[0].error, undefined)
  assert.equal(entries.length, 2)
})

test('插件发现与导入跟随符号链接，.trees/plugins 可为符号链接，指向数据目录仍拒绝', async (t) => {
  const { dir, data, a, open, global } = fixture(t)
  const outside = join(dir, 'outside-plugins')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'entry.mjs'), 'export default () => {}')
  const target = join(dir, 'target.mjs')
  writeFileSync(target, 'export default () => {}')
  let fileLink = true
  try {
    symlinkSync(target, join(outside, 'linked.mjs'), 'file')
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    fileLink = false
  }
  const targetDir = join(dir, 'target-dir')
  mkdirSync(targetDir)
  writeFileSync(join(targetDir, 'package.json'), JSON.stringify({ name: 'linked-dir' }))
  writeFileSync(join(targetDir, 'index.mjs'), 'export default () => {}')
  linkDirectory(targetDir, join(outside, 'dir-plugin'))
  mkdirSync(join(a, '.trees'), { recursive: true })
  linkDirectory(outside, join(a, '.trees', 'plugins'))
  const host = open(a)
  await host.start()
  const discovered = host.view().discovered
  const expected = ['entry.mjs', 'dir-plugin', ...(fileLink ? ['linked.mjs'] : [])]
  for (const name of expected) assert.ok(discovered.includes(join(outside, name)), name)
  const imported = await global({ kind: 'import', source: join(outside, 'dir-plugin') })
  assert.equal(imported.packages[0].versions[0].name, 'linked-dir')
  if (fileLink) {
    const fileImported = await global({ kind: 'import', source: join(outside, 'linked.mjs') })
    assert.equal(fileImported.packages[1].versions[0].name, 'target.mjs')
  }
  const linkedData = join(dir, 'linked-data')
  linkDirectory(data, linkedData)
  await assert.rejects(global({ kind: 'import', source: linkedData }), /invalid_plugin_package_source/)
})

test('数据目录的 plugins 子目录可以是符号链接', async (t) => {
  const { dir, data, a, open, global, entries } = fixture(t)
  const target = join(dir, 'plugin-data')
  mkdirSync(target)
  linkDirectory(target, join(data, 'plugins'))
  const source = join(dir, 'shared.mjs')
  writeFileSync(source, 'export default () => {}')
  const item = (await global({ kind: 'import', source })).packages[0]
  assert.ok(readdirSync(target).length > 0)
  const host = open(a)
  await host.start()
  await change(host, { kind: 'enable', id: item.id, version: item.versions[0].version })
  assert.equal(entries.length, 1)
  await host.close()
})

test('数据目录中的独立插件源可导入，plugins 目录权限放宽时提示', async (t) => {
  const { data, global } = fixture(t)
  const source = join(data, 'outside-package')
  mkdirSync(source)
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'inside-data', main: 'index.mjs' }))
  writeFileSync(join(source, 'index.mjs'), 'export default () => {}')
  const item = (await global({ kind: 'import', source })).packages[0]
  assert.equal(item.versions[0].name, 'inside-data')
  if (process.platform !== 'win32') {
    chmodSync(join(data, 'plugins'), 0o777)
    const warn = t.mock.method(console, 'warn', () => {})
    try {
      await global({ kind: 'import', source })
      assert.ok(warn.mock.callCount() >= 1)
      assert.match(String(warn.mock.calls[0].arguments[0]), /chmod 700/)
    } finally {
      t.mock.restoreAll()
      chmodSync(join(data, 'plugins'), 0o700)
    }
  }
})

test('npm 接受标签、范围和精确版本，隔离下载且不运行脚本，重载使用已保存的依赖', async (t) => {
  const { open, global, entries, data } = fixture(t)
  const install = childProcess.spawn
  const name = '@trees/fixture'
  const spec = name + '@1.2.3-beta.2'
  const downloads: string[] = []
  const version = '1.2.3-beta.2'
  let declared = version
  let expectedSpec = spec
  let packageName = name
  t.mock.method(childProcess, 'spawn', (file: string, args: string[], options: SpawnOptions) => {
    const stage = String(options.cwd)
    downloads.push(stage)
    assert.equal(dirname(stage), join(data, 'plugins'))
    assert.equal(file, process.execPath)
    assert.equal(options.shell, false)
    assert.equal(options.env?.HOME, stage)
    assert.equal(options.env?.NODE_OPTIONS, undefined)
    assert.match(args[0], /[\\/]npm[\\/]bin[\\/]npm-cli\.js$/)
    assert.equal(args[1], 'install')
    assert.ok(args.includes('--ignore-scripts'))
    assert.ok(args.includes('--no-bin-links'))
    assert.ok(args.includes('--registry=https://registry.npmjs.org/'))
    assert.deepEqual(args.slice(-2), ['--', expectedSpec])
    // Simulate the registry response only. Use a real package root, hoisted
    // dependency, web asset and dynamic entry, including on a later reload.
    const folder = join(stage, 'node_modules', packageName)
    const dep = join(stage, 'node_modules', 'trees-fixture-runtime')
    mkdirSync(folder, { recursive: true })
    mkdirSync(dep, { recursive: true })
    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({
        name: packageName,
        version: declared,
        main: 'plugin.mjs',
        scripts: { install: 'node install.mjs' },
      }),
    )
    writeFileSync(join(dep, 'index.js'), 'module.exports = () => 17')
    writeFileSync(
      join(folder, 'plugin.mjs'),
      "import dep from 'trees-fixture-runtime'; export default () => { if (dep() !== 17) throw Error('dependency') }",
    )
    writeFileSync(join(folder, 'view.css'), 'div{}')
    return install(process.execPath, ['-e', 'process.exit(0)'], options)
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  for (const source of [
    '@scope/pkg',
    'npm:pkg@1.2.3-dev_branch',
    'npm:pack@1.0.0 --help',
    'npm:file:whatever',
    'https://example.invalid/fixture.tgz',
  ]) {
    await assert.rejects(global({ kind: 'import', source }), /invalid_plugin_package_source/)
  }
  assert.equal(downloads.length, 0)
  const action = { kind: 'import', source: 'npm:' + spec }
  declared = '1.2.4'
  await assert.rejects(global(action), /invalid_plugin_package/)
  declared = version
  const item = (await global(action)).packages.find((pkg) => pkg.versions[0].source === action.source)
  assert.ok(item)
  assert.equal(item.versions[0].source, action.source)
  assert.equal(downloads.length, 2)
  for (const source of ['npm:fixture@latest', 'npm:fixture@^1.2.3', 'npm:fixture@1.x']) {
    expectedSpec = source.slice(4)
    packageName = 'fixture'
    declared = '1.2.4'
    const installed = (await global({ kind: 'import', source })).packages.find(
      (pkg) => pkg.versions[0].source === source,
    )
    assert.ok(installed, source)
  }
  for (const path of downloads) assert.equal(existsSync(path), false)
  assert.equal(entries.length, 0)
  const host = open()
  await host.start()
  await change(host, { kind: 'enable', id: item.id, version: item.versions[0].version })
  await change(host, { kind: 'reload', id: item.id })
  assert.equal(entries.length, 2)
  assert.equal(host.asset(entries[1].instance, 'view.css').toString(), 'div{}')
  assert.equal(downloads.length, 5)
})

test('重载先撤销旧实例，等待异步清理后才启动新实例，降权立即失效', async (t) => {
  const { a, dir, open, global } = fixture(t)
  const source = join(dir, 'worker.mjs')
  writeFileSync(source, 'export default () => {}')
  const { id, versions } = (await global({ kind: 'import', source })).packages[0]
  let allowed = true
  const startCleanup = Promise.withResolvers<void>()
  const finishCleanup = Promise.withResolvers<void>()
  const loaded: PluginInstance[] = []
  const revoked: string[] = []
  const host = open(a, {
    allowed: () => allowed,
    activate(context) {
      loaded.push(context)
      context.signal.addEventListener('abort', () => revoked.push(context.instance))
      return () => {
        startCleanup.resolve()
        return finishCleanup.promise
      }
    },
  })
  await host.start()
  await change(host, { kind: 'enable', id, version: versions[0].version })
  const reload = change(host, { kind: 'reload', id })
  await startCleanup.promise
  assert.equal(loaded.length, 1)
  assert.deepEqual(revoked, [loaded[0].instance])
  assert.equal(loaded[0].current(), false)
  assert.equal(host.view().bindings[0].instance, undefined)
  await assert.rejects(change(host, { kind: 'reload', id }), /plugin_busy/)
  finishCleanup.resolve()
  await reload
  assert.equal(loaded.length, 2)
  assert.equal(loaded[1].current(), true)
  allowed = false
  assert.equal(loaded[1].current(), false)
  assert.deepEqual(
    revoked,
    loaded.map((context) => context.instance),
  )
  await host.close()
  assert.equal(revoked.length, 2)
})

test('激活途中移除，迟到的入口不能恢复已撤销的实例且只清理一次', async (t) => {
  const { dir, open, global } = fixture(t)
  const source = join(dir, 'pending.mjs')
  writeFileSync(source, 'export default () => {}')
  const { id, versions } = (await global({ kind: 'import', source })).packages[0]
  const version = versions[0].version
  const starting = Promise.withResolvers<PluginInstance>()
  const settle = Promise.withResolvers<void>()
  let disposed = 0
  const host = open(undefined, {
    async activate(context) {
      starting.resolve(context)
      await settle.promise
      return () => {
        disposed++
      }
    },
  })
  await host.start()
  const enabled = change(host, { kind: 'enable', id, version })
  const context = await starting.promise
  const removal = global({ kind: 'remove', id, version })
  assert.equal(context.current(), false)
  assert.equal(context.signal.aborted, true)
  assert.equal(disposed, 0)
  settle.resolve()
  await Promise.all([removal, enabled])
  assert.deepEqual(host.view().bindings, [])
  assert.equal(disposed, 1)
  await host.close()
  assert.equal(disposed, 1)
})

test('多个插件的清理合计最多等待五秒，失败和超时继续卸载并在重开后提示', async (t) => {
  const { dir, open, global } = fixture(t)
  const start = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<void>()
  const contexts: PluginInstance[] = []
  const stopped: string[] = []
  let completed = false
  const host = open(undefined, {
    activate(context) {
      contexts.push(context)
      return async () => {
        stopped.push(context.instance)
        if (stopped.length === 3) start.resolve()
        if (context.name === 'failed.mjs') throw Error('cleanup')
        await pending.promise
      }
    },
  })
  await host.start()
  for (const name of ['one.mjs', 'two.mjs', 'failed.mjs']) {
    const source = join(dir, name)
    writeFileSync(source, 'export default () => {}')
    const library = await global({ kind: 'import', source })
    const item = library.packages.find((pkg) => pkg.versions[0].name === name)
    assert.ok(item)
    await change(host, { kind: 'enable', id: item.id, version: item.versions[0].version })
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const closing = host.close().then(() => {
    completed = true
  })
  assert.ok(contexts.every((context) => context.signal.aborted && !context.current()))
  await start.promise
  // Let the rejected cleanup settle before advancing the two other timers.
  await setImmediate()
  t.mock.timers.tick(4999)
  await setImmediate()
  assert.equal(completed, false)
  t.mock.timers.tick(1)
  await closing
  assert.equal(completed, true)
  t.mock.timers.reset()
  pending.resolve()
  const restricted = open(undefined, { allowed: () => false })
  await restricted.start()
  const warnings = restricted.view().warnings
  assert.equal(warnings.length, 3)
  assert.ok(warnings.some((text) => text.includes('plugin_cleanup_timeout: one.mjs')))
  assert.ok(warnings.some((text) => text.includes('plugin_cleanup_timeout: two.mjs')))
  assert.ok(warnings.some((text) => text.includes('plugin_cleanup_failed: failed.mjs')))
  assert.deepEqual(
    stopped,
    contexts.map((context) => context.instance),
  )
})

test('故障入口不妨碍重开正常插件，替换坏版后可恢复，禁用后重开不再启动', async (t) => {
  const { dir, open, entries, global } = fixture(t)
  const source = join(dir, 'failure.mjs')
  const good = join(dir, 'healthy.mjs')
  writeFileSync(source, "throw Error('failed to import')")
  writeFileSync(good, 'export default () => {}')
  const { id, versions } = (await global({ kind: 'import', source })).packages[0]
  const second = (await global({ kind: 'import', source: good })).packages[1]
  const host = open()
  await host.start()
  const failed = await change(host, { kind: 'enable', id, version: versions[0].version })
  assert.equal(failed.bindings[0].error, 'plugin_load_failed: failed to import')
  assert.equal(failed.bindings[0].instance, undefined)
  await change(host, { kind: 'enable', id: second.id, version: second.versions[0].version })
  await host.close()
  const restored = open()
  await restored.start()
  assert.equal(entries.length, 2)
  assert.equal(entries[1].id, second.id)
  assert.equal(restored.view().bindings[0].instance, undefined)
  writeFileSync(source, 'export default () => {}')
  const fixed = (await global({ kind: 'import', source, id })).packages[0]
  const active = await change(restored, { kind: 'enable', id, version: fixed.versions[0].version })
  assert.equal(active.bindings[0].error, undefined)
  assert.equal(active.bindings[0].instance, entries[2].instance)
  await change(restored, { kind: 'disable', id })
  await restored.close()
  const reopened = open()
  await reopened.start()
  assert.equal(entries.length, 4)
  assert.equal(entries[3].id, second.id)
})

test('重复启用不重建已运行的插件，权限在等待空闲时变化会使重载失效', async (t) => {
  const { dir, open, global, entries } = fixture(t)
  const source = join(dir, 'service.mjs')
  writeFileSync(source, 'export default () => {}')
  const { id, versions } = (await global({ kind: 'import', source })).packages[0]
  const enable = { kind: 'enable', id, version: versions[0].version }
  const gate = Promise.withResolvers<boolean>()
  const checking = Promise.withResolvers<void>()
  let defer = false
  let allowed = true
  const host = open(undefined, {
    allowed: () => allowed,
    busy: () => {
      if (!defer) return false
      checking.resolve()
      return gate.promise
    },
  })
  await host.start()
  const first = await change(host, enable)
  const repeated = await change(host, enable)
  assert.equal(entries.length, 1)
  assert.equal(first.bindings[0].instance, repeated.bindings[0].instance)
  defer = true
  const result = change(host, { kind: 'reload', id })
  await checking.promise
  allowed = false
  gate.resolve(false)
  await assert.rejects(result, /plugin_not_allowed/)
  assert.equal(entries[0].signal.aborted, true)
  assert.equal(entries.length, 1)
})

test('另一个进程移除共享版本时，空闲项目里的后台监听也会撤销', async (t) => {
  const { dir, data, open, global, entries, stopped } = fixture(t)
  const source = join(dir, 'background.mjs')
  writeFileSync(source, 'export default () => {}')
  const { id, versions } = (await global({ kind: 'import', source })).packages[0]
  const host = open()
  await host.start()
  const version = versions[0].version
  await change(host, { kind: 'enable', id, version })
  const module = new URL('../../src/sdk/plugin-host/index.ts', import.meta.url)
  const child = childProcess.spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      'import {openPluginLibrary} from ' +
        JSON.stringify(module.href) +
        ';' +
        'const library=openPluginLibrary({data:process.argv[1], checkData(){}});' +
        'await library.change({scope:"global",kind:"remove",confirmed:true,revision:library.view().revision,id:process.argv[2],version:process.argv[3]});',
      data,
      id,
      version,
    ],
    { stdio: 'ignore', windowsHide: true },
  )
  const [status] = await once(child, 'exit')
  assert.equal(status, 0)
  // Start the deadline at the external commit, excluding process bootstrap.
  // The idle plugin should receive revocation without a call into the project.
  if (!entries[0].signal.aborted) {
    const limit = new AbortController()
    const timeout = setTimeout(() => limit.abort(), 5000)
    try {
      await once(entries[0].signal, 'abort', { signal: limit.signal })
    } finally {
      clearTimeout(timeout)
    }
  }
  await host.close()
  assert.deepEqual(stopped, entries)
})
