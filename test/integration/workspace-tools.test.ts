import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { workspaceTools } from '../../src/sdk/workspace-tools.ts'

function sandbox(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'trees-files-'))
  t.after(() => rmSync(base, { force: true, recursive: true }))
  const root = join(base, 'workspace')
  mkdirSync(root)
  return { base, root, tools: workspaceTools(root, { allowShell: true }) }
}
test('命令必须等本次批准，批准之前撤销或取消不产生副作用', async (t) => {
  const { root } = sandbox(t)
  const calls: string[] = []
  let permit = Promise.withResolvers<boolean>()
  const tools = workspaceTools(root, {
    allowShell: true,
    approveCommand: async (input) => {
      calls.push(input.branch + ' ' + input.command)
      return permit.promise
    },
  })
  const run = tools.forBranch('branch').bash
  const command = 'echo ok > output'
  const attempt = run.execute('1', { command })
  assert.deepEqual(calls, ['branch ' + command])
  assert.throws(() => readFileSync(join(root, 'output')), /ENOENT/)
  permit.resolve(false)
  await assert.rejects(attempt, /effect_denied/)
  permit = Promise.withResolvers<boolean>()
  const signal = new AbortController()
  const cancelled = run.execute('2', { command }, signal.signal)
  signal.abort()
  permit.resolve(true)
  await assert.rejects(cancelled, /abort/i)
  assert.throws(() => readFileSync(join(root, 'output')), /ENOENT/)
  await run.execute('3', { command })
  assert.equal(readFileSync(join(root, 'output'), 'utf8'), 'ok\n')
})
test('局部编辑拒绝损坏非 UTF-8 字节，合法的替换字符与 BOM 原样保留', async (t) => {
  const { root, tools } = sandbox(t)
  const branch = tools.forBranch('edit')
  for (const [path, bytes, valid] of [
    ['gbk.txt', Buffer.from('d6d0cec40a6e3d310a', 'hex'), false],
    ['invalid.txt', Buffer.from('6e3d310ae4b8', 'hex'), false],
    ['utf8.txt', Buffer.from('\ufeff中文\ufffd\r\nn=1\r\n'), true],
  ] as const) {
    const target = join(root, path)
    writeFileSync(target, bytes)
    await branch.read.execute('read', { path })
    const edited = branch.edit.execute('edit', { path, edits: [{ oldText: 'n=1', newText: 'n=2' }] })
    if (valid) {
      await edited
      assert.deepEqual(readFileSync(target), Buffer.from('\ufeff中文\ufffd\r\nn=2\r\n'))
    } else {
      await assert.rejects(edited, /unsupported_file/)
      assert.deepEqual(readFileSync(target), bytes)
    }
  }
})

test('两条分支先读后改只允许一条生效，文件版本变化要重新读取，新文件不能覆盖', async (t) => {
  const { root, tools } = sandbox(t)
  const a = tools.forBranch('a'),
    b = tools.forBranch('b')
  const path = '子目录/记录.txt'
  await a.write.execute('1', { path, content: 'old' })
  await assert.rejects(b.write.execute('2', { path, content: 'overwrite' }), /file_changed/)
  for (const branch of [a, b]) await branch.read.execute('read', { path })
  const results = await Promise.allSettled(
    [a, b].map((branch, i) =>
      branch.edit.execute('edit', { path, edits: [{ oldText: 'old', newText: 'changed-' + i }] }),
    ),
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(readFileSync(join(root, path), 'utf8'), /^changed-[01]$/)
  writeFileSync(join(root, path), 'external')
  await assert.rejects(a.write.execute('write', { path, content: 'destroy' }), /file_changed/)
  await a.read.execute('read', { path })
  await a.edit.execute('ok', { path, edits: [{ oldText: 'external', newText: 'checked' }] })
  assert.equal(readFileSync(join(root, path), 'utf8'), 'checked')
})
test('外部删除后先拒绝旧版本，原分支重新读取确认缺失后才能重建并保护重现的文件', async (t) => {
  const { root, tools } = sandbox(t)
  const branch = tools.forBranch('a')
  const path = 'recreate.txt'
  const file = join(root, path)
  writeFileSync(file, '旧内容')
  await branch.read.execute('read', { path })
  rmSync(file)
  const write = () => branch.write.execute('write', { path, content: '明确新内容' })
  await assert.rejects(write(), /file_changed/)
  await assert.rejects(branch.read.execute('missing', { path }), /ENOENT/)
  await write()
  assert.equal(readFileSync(file, 'utf8'), '明确新内容')
  rmSync(file)
  await assert.rejects(branch.read.execute('missing-again', { path }), /ENOENT/)
  writeFileSync(file, '外部恢复的文件')
  await assert.rejects(write(), /file_changed/)
  assert.equal(readFileSync(file, 'utf8'), '外部恢复的文件')
})

test('读写和浏览均限制在实际工作区，不跟随越界目录链接', async (t) => {
  const { root, base, tools } = sandbox(t)
  const a = tools.forBranch('a')
  writeFileSync(join(base, 'outside.txt'), 'test')
  symlinkSync(base, join(root, 'outside'))
  for (const path of ['../outside.txt', 'outside/outside.txt']) {
    await assert.rejects(a.read.execute('x', { path }), /outside_workspace/)
    await assert.rejects(a.write.execute('y', { path, content: 'bad' }), /outside_workspace/)
  }
  assert.equal(readFileSync(join(base, 'outside.txt'), 'utf8'), 'test')
  assert.throws(() => tools.browse('outside'), /outside_workspace/)
})

test('命令从工作区启动且不继承应用凭据，超长输出标记截断，取消会收到进程退出', async (t) => {
  const { root, tools } = sandbox(t)
  const saved = process.env.TREES_TOOL_TEST_KEY
  process.env.TREES_TOOL_TEST_KEY = 'for-tests-only'
  t.after(() => {
    if (saved === undefined) delete process.env.TREES_TOOL_TEST_KEY
    else process.env.TREES_TOOL_TEST_KEY = saved
  })
  const run = tools.forBranch('a').bash
  const result = await run.execute('x', { command: 'pwd; printf "%s" "$TREES_TOOL_TEST_KEY"; exit 3' })
  assert.equal(result.isError, true)
  const text = JSON.stringify(result.content)
  assert.ok(text.includes(tools.root))
  assert.doesNotMatch(text, /for-tests-only/)
  const controller = new AbortController()
  const running = run.execute(
    'cancel',
    { command: 'printf "working"; sleep 30' },
    controller.signal,
    () => controller.abort(),
  )
  await assert.rejects(running, /aborted|AbortError/)
  const disabled = workspaceTools(root, { allowShell: false }).forBranch('b')
  await assert.rejects(disabled.bash.execute('x', { command: 'pwd' }), /shell_disabled/)
  const short = workspaceTools(root, { allowShell: true, maxOutputBytes: 6 }).forBranch('c')
  const output = await short.bash.execute('x', { command: 'printf "123456789"' })
  assert.equal(output.details.truncated, true)
  assert.doesNotMatch(JSON.stringify(output.content), /789/)
})

test('经 Pi 请求实际调用工作区工具，保留截断状态并把保存范围告诉模型', async (t) => {
  const { root } = sandbox(t)
  const bindings = workspaceTools(root, { allowShell: true, maxOutputBytes: 6 })
  const { createTreesCore } = await import('../../src/core/index.ts')
  const { createPi } = await import('../../src/pi/index.ts')
  const { capture, frames, fixture } = await import('../support/completions.ts')
  const f = capture((_, i) =>
    i ? frames('完成') : frames('', [{ name: 'bash', args: { command: 'printf "ABCDEFGHIJ"' } }]),
  )
  const tree = await createTreesCore({
    model: 'm',
    ...createPi({
      connection: () => fixture,
      fetch: f.fetch,
      toolSchemas: bindings.toolSchemas,
      tools: (io) => Object.values(bindings.forBranch(io.branch)),
    }),
  })
  await tree.send({ to: tree.initialBranchId, text: '检查' })
  await tree.idle()
  const c = (await tree.history({ current: tree.initialBranchId }))[1].calls?.[0]
  assert.equal(c?.truncated, true)
  assert.match(c?.text ?? '', /ABCDEF/)
  const descriptions = new Map(f.packets[0].tools?.map(({ function: f }) => [f.name, f.description]))
  for (const tool of bindings.toolSchemas) assert.equal(descriptions.get(tool.name), tool.description)
  const shell = descriptions.get('bash') ?? ''
  assert.doesNotMatch(shell, /temp file|last 2000 lines/)
  assert.match(shell, /output.*not saved/)
  assert.match(shell, /ambiguous.*branch/)
  assert.match(descriptions.get('write') ?? '', /existing file.*this branch/)
  assert.doesNotMatch(descriptions.get('read') ?? '', /[Ii]mages are sent as attachments/)
  assert.doesNotMatch(f.packets[0].messages[0].content, /truncated/)
  assert.match(f.packets[1].messages[0].content, /truncated.*not saved/)
  assert.match(f.packets[1].messages.at(-1)?.content ?? '', /"truncated":true/)
  await tree.close()
})

test('SDK 宿主可以进一步限制写入和命令，核对编辑后的完整内容，拒绝时不建目录', async (t) => {
  const { root } = sandbox(t)
  const decisions: string[] = []
  const ws = workspaceTools(root, {
    allowShell: true,
    allowEffect(effect) {
      decisions.push(effect.kind)
      if (effect.branch !== 'review') return false
      if (effect.kind === 'bash') return effect.command === 'printf check'
      return effect.path === 'owned.txt' && effect.content === 'approved'
    },
  })
  const branch = ws.forBranch('review')
  await assert.rejects(
    branch.write.execute('1', { path: 'not-allowed/note', content: 'x' }),
    /effect_denied/,
  )
  assert.equal(ws.browse().length, 0)
  await branch.write.execute('2', { path: 'owned.txt', content: 'approved' })
  await assert.rejects(
    branch.edit.execute('3', { path: 'owned.txt', edits: [{ oldText: 'approved', newText: 'other' }] }),
    /effect_denied/,
  )
  assert.equal(readFileSync(join(root, 'owned.txt'), 'utf8'), 'approved')
  await assert.rejects(branch.bash.execute('4', { command: 'printf other' }), /effect_denied/)
  const ok = await branch.bash.execute('5', { command: 'printf check' })
  assert.match(JSON.stringify(ok.content), /check/)
  await assert.rejects(
    ws.forBranch('other').bash.execute('6', { command: 'printf check' }),
    /effect_denied/,
  )
  assert.deepEqual(decisions, ['write', 'write', 'edit', 'bash', 'bash', 'bash'])
})

test('宿主核对内容时取消任务，未被执行的写入不能留下新目录', async (t) => {
  const { root } = sandbox(t)
  const stop = new AbortController()
  const tools = workspaceTools(root, {
    allowShell: false,
    allowEffect() {
      stop.abort()
      return true
    },
  })
  const { existsSync } = await import('node:fs')
  await assert.rejects(
    tools
      .forBranch('a')
      .write.execute('late', { path: 'pending/new.txt', content: 'text' }, stop.signal),
    /abort/i,
  )
  assert.equal(existsSync(join(root, 'pending')), false)
})

test('宿主核对内容期间文件变成共享链接，拒绝同时改动两个名字的文件', async (t) => {
  const { root } = sandbox(t)
  const { linkSync } = await import('node:fs')
  const path = 'old.txt'
  writeFileSync(join(root, path), 'original')
  const tools = workspaceTools(root, {
    allowShell: false,
    allowEffect() {
      linkSync(join(root, path), join(root, 'shared.txt'))
      return true
    },
  }).forBranch('work')
  await tools.read.execute('read', { path })
  await assert.rejects(tools.write.execute('write', { path, content: 'new' }), /linked_file/)
  for (const name of [path, 'shared.txt'])
    assert.equal(readFileSync(join(root, name), 'utf8'), 'original')
})

test('超出可管理大小的新内容在改动文件或目录之前被拒绝', async (t) => {
  const { root, tools } = sandbox(t)
  const branch = tools.forBranch('work')
  const path = 'small.txt'
  writeFileSync(join(root, path), '保留')
  await branch.read.execute('r', { path })
  const content = '汉'.repeat(Math.ceil((16 * 1024 * 1024) / 3))
  await assert.rejects(branch.write.execute('write', { path, content }), /unsupported_file/)
  const { statSync } = await import('node:fs')
  assert.equal(statSync(join(root, path)).size, 6)
})

test('命令放行前工作区被替换或任务被取消，不进入命令执行', async (t) => {
  const { root, base } = sandbox(t)
  const { renameSync } = await import('node:fs')
  const stop = new AbortController()
  const tools = workspaceTools(root, {
    allowShell: true,
    allowEffect(effect) {
      if (effect.branch === 'moved') {
        renameSync(root, join(base, 'previous'))
        mkdirSync(root)
      } else stop.abort()
      return true
    },
  })
  await assert.rejects(
    tools.forBranch('cancel').bash.execute('c', { command: 'pwd' }, stop.signal),
    /aborted|AbortError/,
  )
  await assert.rejects(
    tools.forBranch('moved').bash.execute('m', { command: 'pwd' }),
    /workspace_changed/,
  )
})

test('普通文件工具拒绝敏感文件、控制目录和它们的别名，仍能编辑示例配置', async (t) => {
  const { root, tools } = sandbox(t)
  const { linkSync } = await import('node:fs')
  const client = tools.forBranch('scope')
  for (const folder of ['.git', '.trees', '.ssh', '.agents']) mkdirSync(join(root, folder))
  writeFileSync(join(root, '.env.local'), 'PRIVATE')
  symlinkSync(join(root, '.env.local'), join(root, 'alias'))
  linkSync(join(root, '.env.local'), join(root, 'link'))
  for (const path of [
    '.env.local',
    'alias',
    'link',
    '.git/config',
    '.trees/settings.json',
    '.ssh/id_ed25519',
    '.npmrc',
    'key.pem',
    'nested/.ENV.PROD',
  ]) {
    await assert.rejects(client.read.execute('r', { path }), /protected_path|linked_file/)
    await assert.rejects(
      client.write.execute('w', { path, content: 'new' }),
      /protected_path|linked_file/,
    )
  }
  for (const path of ['AGENTS.md', '.agents/skills/name/SKILL.md'])
    await assert.rejects(client.write.execute('w', { path, content: 'instruction' }), /protected_path/)
  assert.throws(() => tools.browse('.git'), /protected_path/)
  await client.write.execute('ok', { path: '.env.example', content: 'EXAMPLE=' })
  assert.deepEqual(
    tools.browse().map((x) => x.name),
    ['.agents', '.env.example'],
  )
  assert.equal(readFileSync(join(root, '.env.local'), 'utf8'), 'PRIVATE')
})

test('普通读写核对单一常规文件，缩短内容后没有旧尾部，保留可执行位，保护本地身份配置', async (t) => {
  const { root, tools } = sandbox(t)
  const { statSync, chmodSync } = await import('node:fs')
  const file = join(root, 'run.sh')
  const branch = tools.forBranch('tools')
  writeFileSync(file, 'printf "long output with instructions"\n')
  chmodSync(file, 0o700)
  await branch.read.execute('read', { path: 'run.sh' })
  await branch.write.execute('write', { path: 'run.sh', content: 'echo new\n' })
  assert.equal(readFileSync(file, 'utf8'), 'echo new\n')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o700)
  for (const path of [
    '.codex/auth.json',
    '.claude/.credentials.json',
    '.config/gh/hosts.yml',
    '.yarnrc.yml',
    'sign.keystore',
  ]) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), 'sensitive')
    await assert.rejects(branch.read.execute('read', { path }), /protected_path/)
    await assert.rejects(branch.write.execute('write', { path, content: 'x' }), /protected_path/)
  }
})
