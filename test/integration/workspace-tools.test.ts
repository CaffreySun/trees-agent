import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { runBash } from '../../src/sdk/workspace-bash.ts'
import { workspaceTools } from '../../src/sdk/workspace-tools.ts'
import { linkDirectory, linkFile } from '../support/links.ts'

function sandbox(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'trees-files-'))
  t.after(() => rmSync(base, { force: true, recursive: true }))
  const root = join(base, 'workspace')
  mkdirSync(root)
  return { base, root, tools: workspaceTools(root, { allowShell: true }) }
}

test('项目权限同时决定请求、预算和执行可见的工具与参数', (t) => {
  const { root } = sandbox(t)
  for (const [options, expected] of [
    [{ allowShell: true }, ['read', 'bash', 'edit', 'write']],
    [{ allowShell: false }, ['read', 'edit', 'write']],
    [{ allowShell: true, readOnly: true }, ['read']],
  ] as const) {
    const tools = workspaceTools(root, options)
    const active = Object.values(tools.forBranch('branch')).filter(tools.enabled)
    assert.deepEqual(
      active.map((tool) => tool.name),
      expected,
    )
    assert.deepEqual(
      active.map(({ name, description, parameters }) => ({ name, description, parameters })),
      tools.toolSchemas,
    )
  }
})

test('文件和技能均可按行续读，达到行数或字节上限给出可前进的起点', async (t) => {
  const { root } = sandbox(t)
  const read = workspaceTools(root, {
    allowShell: false,
    readSkill(key) {
      assert.equal(key, 'listed')
      return '标题\n内容\n示例'
    },
  }).forBranch('a').read
  const path = 'notes'
  writeFileSync(join(root, path), '第1行\n' + '正文\n'.repeat(1999) + '最后一行')
  const page = await read.execute('first', { path })
  assert.equal(page.details.truncated, true)
  assert.match(page.content[0].text, /of 2001.*offset=2001/)
  assert.doesNotMatch(page.content[0].text, /最后一行/)
  assert.equal((await read.execute('next', { path, offset: 2001 })).content[0].text, '最后一行')
  const skill = await read.execute('skill', { path: 'skill://listed', offset: 2, limit: 1 })
  assert.match(skill.content[0].text, /^内容\n.*\n.*offset=3/)
  assert.doesNotMatch(skill.content[0].text, /标题|示例/)
  for (const invalid of [0, -1, 0.5, '2', null]) {
    await assert.rejects(read.execute('bad', { path, offset: invalid }), /invalid_offset/)
    await assert.rejects(read.execute('bad', { path, limit: invalid }), /invalid_limit/)
  }
  const boundary = '页'.repeat(17066) + 'ab'
  assert.equal(Buffer.byteLength(boundary), 50 * 1024)
  writeFileSync(join(root, path), boundary + '\n' + boundary + 'c\n结束')
  const full = (await read.execute('exact', { path })).content[0].text
  assert.ok(full.startsWith(boundary))
  assert.match(full, /offset=2/)
  const over = await read.execute('over', { path, offset: 2 })
  assert.match(over.content[0].text, /50 KiB.*offset=3/)
  assert.doesNotMatch(over.content[0].text, /页|结束/)
  assert.equal((await read.execute('end', { path, offset: 3 })).content[0].text, '结束')
  await assert.rejects(read.execute('past', { path, offset: 4 }), /invalid_offset/)
})

test('刚好 2000 行的文件末尾有换行也不产生第 2001 行', async (t) => {
  const { root, tools } = sandbox(t)
  const path = 'notes'
  const { read } = tools.forBranch('a')
  const exact = '行\n'.repeat(2000)
  writeFileSync(join(root, path), exact)
  const page = await read.execute('exact', { path })
  assert.equal(page.details.truncated, undefined)
  assert.equal(page.content[0].text, exact)
})

test('超长行在文件末尾只有换行时不提示续读空白页', async (t) => {
  const { root, tools } = sandbox(t)
  const path = 'notes'
  const { read } = tools.forBranch('a')
  writeFileSync(join(root, path), '页'.repeat(18000) + '\n')
  const over = await read.execute('over', { path })
  assert.match(over.content[0].text, /50 KiB/)
  assert.doesNotMatch(over.content[0].text, /offset=/)
})

test('编辑以同一原文为准，拒绝重复或交叠的匹配，保留换行和 BOM 后整体交由宿主批准', async (t) => {
  const { root } = sandbox(t)
  const path = 'source'
  const file = join(root, path)
  const original = '\ufeffabc\r\ndef\r\nabc.\r\n'
  writeFileSync(file, original)
  const approved: string[] = []
  const branch = workspaceTools(root, {
    allowShell: false,
    allowEffect(effect) {
      if (effect.kind === 'edit') approved.push(effect.content)
      return true
    },
  }).forBranch('edit')
  await assert.rejects(
    branch.edit.execute('unread', { path, edits: [{ oldText: 'abc', newText: 'X' }] }),
    /read_before_edit/,
  )
  await assert.rejects(
    branch.write.execute('unread-append', { path, content: 'X', append: true }),
    /read_before_edit/,
  )
  await branch.read.execute('read', { path })
  for (const [fragments, error] of [
    [['abc'], /non_unique_match/],
    [['def', 'missing'], /non_unique_match/],
    [['de', 'ef'], /overlapping_edits/],
  ] as const) {
    const edits = fragments.map((oldText) => ({ oldText, newText: 'X' }))
    await assert.rejects(branch.edit.execute('bad', { path, edits }), error)
    assert.equal(readFileSync(file, 'utf8'), original)
  }
  assert.deepEqual(approved, [])
  await branch.edit.execute('edit', {
    path,
    edits: [
      { oldText: 'def\r\nabc.', newText: 'abc\n新行' },
      { oldText: 'abc\r\n', newText: 'def\n' },
    ],
  })
  const expected = '\ufeffdef\r\nabc\r\n新行\r\n'
  assert.deepEqual(approved, [expected])
  assert.equal(readFileSync(file, 'utf8'), expected)
})

test('同名分支不跨会话共用读版本，审批期间改动或取消时不落盘', async (t) => {
  const { root, tools } = sandbox(t)
  const path = 'note'
  const file = join(root, path)
  const one = tools.forBranch('main', 'one')
  const second = tools.forBranch('main', 'two')
  await one.write.execute('new', { path, content: 'first' })
  await second.read.execute('read', { path })
  await one.edit.execute('change', { path, edits: [{ oldText: 'first', newText: 'other' }] })
  await assert.rejects(
    second.write.execute('append', { path, content: '+', append: true }),
    /file_changed/,
  )
  await second.read.execute('read', { path })
  const stop = new AbortController()
  const checked = tools.forBranch('main', 'two', async (id, args) => {
    if (id === 'append') {
      assert.deepEqual(args, { path, content: '+', append: true })
      writeFileSync(file, 'external')
    } else stop.abort()
  })
  await assert.rejects(
    checked.write.execute('append', { path, content: '+', append: true }),
    /file_changed/,
  )
  assert.equal(readFileSync(file, 'utf8'), 'external')
  await assert.rejects(
    checked.write.execute('cancel', { path: 'nested/new', content: 'x' }, stop.signal),
    /abort/i,
  )
  assert.deepEqual(
    tools.browse().map(({ name }) => name),
    ['note'],
  )
})

test('Bash 在含空格的中文路径执行获准的完整多行长命令，保留引号和重定向', async (t) => {
  const { root } = sandbox(t)
  const folder = join(root, '项目 空格')
  mkdirSync(folder)
  const marker = '开头' + 'x'.repeat(40000) + '末尾'
  const command = [
    "value='" + marker + "'",
    'printf "%s" "$value" > "结果 文件"',
    "printf '%s' '\"$value\"' >&2",
  ].join('\n')
  const approvals: string[] = []
  const shell = workspaceTools(folder, {
    allowShell: true,
    async approveCommand(input) {
      approvals.push(input.command)
      return true
    },
  }).forBranch('branch').bash
  const result = await shell.execute('long', { command })
  assert.equal(result.details.exitCode, 0)
  assert.match(result.content[0].text, /^"\$value"/)
  assert.equal(readFileSync(join(folder, '结果 文件'), 'utf8'), marker)
  await assert.rejects(shell.execute('nul', { command: 'echo prefix\0suffix' }), /invalid_command/)
  assert.deepEqual(approvals, [command])
})

test('Bash 保留首段输出，普通非零命令后继续运行并报告最终退出码', async (t) => {
  const { tools } = sandbox(t)
  const command = ['printf "457:457\\n"', 'false', 'printf "status=%d" "$?"', 'exit 7'].join('\n')
  const result = await tools.forBranch('branch').bash.execute('normal', { command })
  assert.equal(result.content[0].text, '457:457\nstatus=1\n[退出码 7]')
  assert.equal(result.details.exitCode, 7)
  assert.equal(result.isError, true)
})

if (process.platform === 'win32') {
  test('Git Bash 已启动但尚未确认进程组时取消，不送入脚本', async (t) => {
    const { root } = sandbox(t)
    const stop = new AbortController()
    const running = runBash(root, 'echo reached > early', { signal: stop.signal })
    stop.abort()
    await assert.rejects(running, /abort/i)
    assert.throws(() => readFileSync(join(root, 'early')), /ENOENT/)
  })
}

for (const action of ['取消', '超时']) {
  test('命令' + action + '后实际子进程退出，保留已产生的结果', async (t) => {
    const { root, tools } = sandbox(t)
    const stop = new AbortController()
    const command =
      'node -e \'require("node:fs").writeFileSync("started", String(process.pid)); setTimeout(()=>{}, 15000)\'; echo finished > late'
    const timeout = action === '超时' ? 2 : 10
    const run = tools.forBranch('branch').bash.execute('run', { command, timeout }, stop.signal)
    const rejected = assert.rejects(run, action === '超时' ? /command_timeout/ : /abort/i)
    const marker = join(root, 'started')
    await t.waitFor(() => assert.ok(Number(readFileSync(marker, 'utf8')) > 1), {
      timeout: 5000,
      interval: 10,
    })
    const pid = Number(readFileSync(marker, 'utf8'))
    assert.equal(process.kill(pid, 0), true)
    if (action === '取消') stop.abort()
    await rejected
    await t.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }), {
      timeout: 3000,
    })
    assert.equal(readFileSync(marker, 'utf8'), String(pid))
    assert.throws(() => readFileSync(join(root, 'late')), /ENOENT/)
  })
}

test('命令默认保存前 2 MiB，跨截断位置的半个 UTF-8 字符不变成乱码', async (t) => {
  const { tools } = sandbox(t)
  const command = 'node -e \'process.stdout.write("x".repeat(2 * 1024 * 1024 - 1) + "测试")\''
  const output = await tools.forBranch('a').bash.execute('large', { command })
  const body = output.content[0].text
  assert.equal(output.details.truncated, true)
  assert.equal(output.details.exitCode, 0)
  assert.equal(body.indexOf('\n['), 2 * 1024 * 1024 - 1)
  assert.doesNotMatch(body, /测试|\ufffd/)
  assert.match(body, /剩余输出未保存/)
})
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

test('两条分支先读后改只允许一条生效，未读文件可直接覆盖，读过的版本变化要重新读取', async (t) => {
  const { root, tools } = sandbox(t)
  const a = tools.forBranch('a'),
    b = tools.forBranch('b')
  const path = '子目录/记录.txt'
  await a.write.execute('1', { path, content: 'old' })
  await b.write.execute('2', { path, content: 'overwrite' })
  assert.equal(readFileSync(join(root, path), 'utf8'), 'overwrite')
  for (const branch of [a, b]) await branch.read.execute('read', { path })
  const results = await Promise.allSettled(
    [a, b].map((branch, i) =>
      branch.edit.execute('edit', {
        path,
        edits: [{ oldText: 'overwrite', newText: 'changed-' + i }],
      }),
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
test('外部删除后先拒绝旧版本，原分支重新读取确认缺失后才能重建，未读文件可直接覆盖', async (t) => {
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
  await write()
  assert.equal(readFileSync(file, 'utf8'), '明确新内容')
})

test('文件工具跟随项目内外的符号链接读写和浏览，目录链接列出目标内容', async (t) => {
  const { root, base, tools } = sandbox(t)
  const a = tools.forBranch('a')
  const shared = join(base, 'shared')
  mkdirSync(shared)
  writeFileSync(join(shared, 'guide.md'), 'outer')
  writeFileSync(join(base, 'outside.txt'), 'test')
  if (!linkFile(t, 'symbolic', join(shared, 'guide.md'), join(root, 'guide.md'))) return
  linkDirectory(shared, join(root, 'docs'))
  let first = ''
  await assert.doesNotReject(async () => {
    first = (await a.read.execute('r1', { path: 'guide.md' })).content[0].text
  })
  assert.match(first, /outer/)
  await a.write.execute('w1', { path: 'guide.md', content: 'updated' })
  assert.equal(readFileSync(join(shared, 'guide.md'), 'utf8'), 'updated')
  assert.equal(lstatSync(join(root, 'guide.md')).isSymbolicLink(), true)
  assert.deepEqual(
    tools.browse('docs').map((x) => x.name),
    ['guide.md'],
  )
  const docs = tools.browse('docs')
  assert.match((await a.read.execute('r2', { path: docs[0].path })).content[0].text, /updated/)
  const listing = tools.browse()
  assert.equal(listing.find((x) => x.name === 'guide.md')?.directory, false)
  assert.equal(listing.find((x) => x.name === 'docs')?.directory, true)
  await a.write.execute('w2', { path: join(base, 'direct.txt'), content: 'direct' })
  assert.equal(readFileSync(join(base, 'direct.txt'), 'utf8'), 'direct')
  await a.read.execute('r3', { path: '../outside.txt' })
  await a.write.execute('w3', { path: '../outside.txt', content: 'changed' })
  assert.equal(readFileSync(join(base, 'outside.txt'), 'utf8'), 'changed')
  assert.deepEqual(
    tools.browse(shared).map((x) => x.name),
    ['guide.md'],
  )
})

test('命令从工作区启动且继承完整用户环境，包括模型密钥变量，超长输出标记截断，取消会收到进程退出', async (t) => {
  const { root, tools } = sandbox(t)
  const saved = [
    ['TREES_TOOL_TEST_KEY', process.env.TREES_TOOL_TEST_KEY],
    ['TREES_API_KEY', process.env.TREES_API_KEY],
    ['TREES_KEY_TEST', process.env.TREES_KEY_TEST],
  ] as const
  process.env.TREES_TOOL_TEST_KEY = 'for-tests-only'
  process.env.TREES_API_KEY = 'model-key-visible'
  process.env.TREES_KEY_TEST = 'model-key-visible'
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  const run = tools.forBranch('a').bash
  const pwd = process.platform === 'win32' ? 'pwd -W' : 'pwd'
  const result = await run.execute('x', {
    command: pwd + '; printf "%s" "$TREES_TOOL_TEST_KEY|$TREES_API_KEY|$TREES_KEY_TEST"; exit 3',
  })
  assert.equal(result.isError, true)
  assert.equal(result.details.exitCode, 3)
  const text = result.content[0].text
  assert.equal(realpathSync.native(text.split('\n')[0]), tools.root)
  assert.equal(text.split('\n')[1], 'for-tests-only|model-key-visible|model-key-visible')
  assert.match(text, /\[退出码 3\]/)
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

test('命令沿用调用方设置的工具搜索路径，同时继承其他用户环境', async (t) => {
  const { root } = sandbox(t)
  const saved = process.env.TREES_SEARCH_PROBE
  process.env.TREES_SEARCH_PROBE = 'visible'
  t.after(() => {
    if (saved === undefined) delete process.env.TREES_SEARCH_PROBE
    else process.env.TREES_SEARCH_PROBE = saved
  })
  const search = join(root, 'search-bin')
  const tools = workspaceTools(root, { allowShell: true, commandSearchPath: search })
  const result = await tools.forBranch('a').bash.execute('env', {
    command: 'printf "%s" "$PATH|$TREES_SEARCH_PROBE"',
  })
  const line = result.content[0].text.split('\n')[0]
  const [path, probe] = line.split('|')
  assert.equal(probe, 'visible')
  if (process.platform === 'win32') assert.match(path, /search-bin/i)
  else assert.equal(path, search)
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
      tools: (io) =>
        Object.values(bindings.forBranch(io.branch, io.sessionId, io.checkTool)).filter(
          bindings.enabled,
        ),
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

test('宿主核对内容期间文件变成共享链接，写入只替换当前名字，不改另一个名字', async (t) => {
  const { root } = sandbox(t)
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
  await tools.write.execute('write', { path, content: 'new' })
  assert.equal(readFileSync(join(root, path), 'utf8'), 'new')
  assert.equal(readFileSync(join(root, 'shared.txt'), 'utf8'), 'original')
})

test('硬链接文件可读、列出、编辑和写入，写入只替换当前名字', async (t) => {
  const { root, tools } = sandbox(t)
  const path = 'old.txt'
  writeFileSync(join(root, path), 'original')
  linkSync(join(root, path), join(root, 'shared.txt'))
  const branch = tools.forBranch('work')
  let listing: ReturnType<typeof tools.browse> = []
  assert.doesNotThrow(() => {
    listing = tools.browse()
  })
  assert.deepEqual(
    listing.map((x) => x.name),
    ['old.txt', 'shared.txt'],
  )
  assert.match((await branch.read.execute('r1', { path })).content[0].text, /original/)
  await branch.edit.execute('e1', {
    path,
    edits: [{ oldText: 'original', newText: 'edited' }],
  })
  assert.equal(readFileSync(join(root, path), 'utf8'), 'edited')
  assert.equal(readFileSync(join(root, 'shared.txt'), 'utf8'), 'original')
  await branch.read.execute('r2', { path })
  await branch.write.execute('w1', { path, content: 'new' })
  assert.equal(readFileSync(join(root, path), 'utf8'), 'new')
  assert.equal(readFileSync(join(root, 'shared.txt'), 'utf8'), 'original')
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

test('超过 16 MiB 的文件按请求的行范围读取，编辑和写入仍受大小上限限制', async (t) => {
  const { root, tools } = sandbox(t)
  const branch = tools.forBranch('big')
  const path = 'big.log'
  const count = Math.ceil((17 * 1024 * 1024) / 5)
  writeFileSync(join(root, path), 'line\n'.repeat(count))
  let first = ''
  await assert.doesNotReject(async () => {
    first = (await branch.read.execute('r1', { path, offset: 1, limit: 2 })).content[0].text
  })
  assert.equal(
    first,
    'line\nline\n\n[Showing lines 1-2. Next line is 3 of ' + count + '. Use offset=3 to continue.]',
  )
  const paged = await branch.read.execute('paged', { path })
  assert.equal(paged.details.truncated, true)
  assert.match(paged.content[0].text, /Showing lines 1-2000\. Next line is 2001 of /)
  const later = await branch.read.execute('r2', { path, offset: 1000, limit: 1 })
  assert.equal(
    later.content[0].text,
    'line\n\n[Showing lines 1000-1000. Next line is 1001 of ' +
      count +
      '. Use offset=1001 to continue.]',
  )
  const tail = await branch.read.execute('r3', { path, offset: count, limit: 1 })
  assert.equal(tail.content[0].text, 'line\n')
  await assert.rejects(branch.read.execute('past', { path, offset: count + 2 }), /invalid_offset/)
  await assert.rejects(
    branch.edit.execute('e1', { path, edits: [{ oldText: 'line', newText: 'new' }] }),
    /unsupported_file/,
  )
  await assert.rejects(branch.write.execute('w1', { path, content: 'small' }), /unsupported_file/)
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

test('项目文件不按文件名拦截，凭据名文件和符号链接同样可读写', async (t) => {
  const { root, tools } = sandbox(t)
  const target = join(root, '.env.local')
  const path = 'file-alias'
  writeFileSync(target, 'PRIVATE')
  if (!linkFile(t, 'symbolic', target, join(root, path))) return
  const client = tools.forBranch('scope')
  assert.match((await client.read.execute('r', { path })).content[0].text, /PRIVATE/)
  await client.write.execute('w', { path, content: 'new' })
  assert.equal(readFileSync(target, 'utf8'), 'new')
  assert.equal(lstatSync(join(root, path)).isSymbolicLink(), true)
})

test('普通文件工具可读取、编辑、列出控制目录与凭据名文件，并保留示例文件', async (t) => {
  const { root, tools } = sandbox(t)
  const client = tools.forBranch('scope')
  for (const folder of ['.git', '.trees', '.ssh', '.agents', 'nested']) mkdirSync(join(root, folder))
  writeFileSync(join(root, '.env.local'), 'PRIVATE')
  writeFileSync(join(root, '.ssh', 'id_ed25519'), 'PRIVATE')
  writeFileSync(join(root, '.git', 'config'), '[core]')
  writeFileSync(join(root, '.trees', 'settings.json'), '{}')
  writeFileSync(join(root, '.npmrc'), 'registry=https://registry.example')
  writeFileSync(join(root, 'key.pem'), 'CERT')
  writeFileSync(join(root, 'credentials.json'), '{}')
  writeFileSync(join(root, 'nested', '.ENV.PROD'), 'NESTED')
  linkDirectory(join(root, '.ssh'), join(root, 'alias'))
  linkSync(join(root, '.env.local'), join(root, 'link'))
  assert.match((await client.read.execute('hard-read', { path: 'link' })).content[0].text, /PRIVATE/)
  await client.write.execute('hard-write', { path: 'link', content: 'changed' })
  assert.equal(readFileSync(join(root, 'link'), 'utf8'), 'changed')
  assert.equal(readFileSync(join(root, '.env.local'), 'utf8'), 'PRIVATE')
  for (const path of [
    '.env.local',
    'alias/id_ed25519',
    '.git/config',
    '.trees/settings.json',
    '.ssh/id_ed25519',
    '.npmrc',
    'key.pem',
    'nested/.ENV.PROD',
    'credentials.json',
  ]) {
    await client.read.execute('r:' + path, { path })
    await client.write.execute('w:' + path, { path, content: 'updated:' + path })
    assert.equal(readFileSync(join(root, path), 'utf8'), 'updated:' + path)
  }
  for (const path of ['AGENTS.md', '.agents/skills/name/SKILL.md']) {
    await client.write.execute('w:' + path, { path, content: 'instruction' })
    assert.equal(readFileSync(join(root, path), 'utf8'), 'instruction')
  }
  await client.write.execute('ok', { path: '.env.example', content: 'EXAMPLE=' })
  assert.deepEqual(
    tools.browse('.git').map((x) => x.name),
    ['config'],
  )
  const names = tools.browse().map((x) => x.name)
  for (const name of ['.agents', '.env.example', '.env.local', '.git', '.trees', 'alias', 'key.pem'])
    assert.ok(names.includes(name), name)
})

test('普通读写核对单一常规文件，缩短内容后没有旧尾部，保留可执行位', async (t) => {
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
})

test('同仓库的 git worktree 与其他路径均可读写，保留版本核对、只读和效果审计', async (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
  } catch {
    t.skip('git is unavailable')
    return
  }
  const { base, root } = sandbox(t)
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q')
  git('config', 'user.name', 'Trees Test')
  git('config', 'user.email', 'trees@example.invalid')
  writeFileSync(join(root, 'readme.md'), 'main\n')
  git('add', 'readme.md')
  git('commit', '-q', '-m', 'init')
  const wt = join(base, 'wt')
  git('worktree', 'add', '-q', '-b', 'work', wt)
  const tools = workspaceTools(root, { allowShell: true })
  const a = tools.forBranch('a')
  const target = join(wt, 'src', 'a.ts')
  const written = await a.write.execute('w1', { path: target, content: 'one\n' })
  assert.equal(readFileSync(target, 'utf8'), 'one\n')
  assert.match(JSON.stringify(written.content), /已写入 .*wt.*a\.ts/)
  await a.read.execute('r1', { path: '../wt/src/a.ts' })
  await a.edit.execute('e1', { path: target, edits: [{ oldText: 'one', newText: 'two' }] })
  assert.equal(readFileSync(target, 'utf8'), 'two\n')
  const other = join(base, 'other')
  mkdirSync(join(other, '.git'), { recursive: true })
  writeFileSync(join(other, 'note.txt'), 'private')
  await a.read.execute('r2', { path: join(other, 'note.txt') })
  await a.write.execute('w2', { path: join(other, 'note.txt'), content: 'changed' })
  assert.equal(readFileSync(join(other, 'note.txt'), 'utf8'), 'changed')
  linkDirectory(base, join(wt, 'out'))
  writeFileSync(join(base, 'outside.txt'), 'test')
  assert.match(
    (await a.read.execute('r3', { path: join(wt, 'out', 'outside.txt') })).content[0].text,
    /test/,
  )
  await a.write.execute('w3', { path: join(wt, '.env'), content: 'KEY=1' })
  assert.equal(readFileSync(join(wt, '.env'), 'utf8'), 'KEY=1')
  await a.write.execute('w4', { path: join(wt, 'AGENTS.md'), content: 'x' })
  assert.equal(readFileSync(join(wt, 'AGENTS.md'), 'utf8'), 'x')
  await a.write.execute('w4b', { path: join(root, '.git', 'x'), content: 'x' })
  assert.equal(readFileSync(join(root, '.git', 'x'), 'utf8'), 'x')
  writeFileSync(join(base, 'plain.txt'), 'plain')
  // Windows reports ENOENT instead of ENOTDIR below a regular file.
  await assert.rejects(a.read.execute('r4', { path: join(base, 'plain.txt', 'x') }), /ENOTDIR|ENOENT/)
  assert.ok(tools.browse(wt).some((x) => x.name === 'readme.md'))
  assert.ok(tools.browse('../wt').some((x) => x.name === 'readme.md'))
  const effects: { kind: string; path?: string; content?: string }[] = []
  const audited = workspaceTools(root, {
    allowShell: true,
    allowEffect(effect) {
      effects.push(effect)
      return true
    },
  }).forBranch('b')
  await audited.write.execute('w5', { path: join(wt, 'audit.txt'), content: 'audit' })
  assert.deepEqual(effects, [
    {
      kind: 'write',
      path: join(realpathSync.native(wt), 'audit.txt'),
      content: 'audit',
      branch: 'b',
    },
  ])
  const readOnly = workspaceTools(root, { allowShell: true, readOnly: true }).forBranch('c')
  await readOnly.read.execute('r4', { path: target })
  await assert.rejects(readOnly.write.execute('w6', { path: target, content: 'x' }), /read_only/)
})

test('项目目录外的普通路径也可直接读写、编辑和浏览', async (t) => {
  const { base, root } = sandbox(t)
  const external = join(base, 'external')
  mkdirSync(external)
  const tools = workspaceTools(root, { allowShell: false })
  const branch = tools.forBranch('a')
  const note = join(external, 'docs', 'note.md')
  await branch.write.execute('w1', { path: note, content: 'note\n' })
  assert.equal(readFileSync(note, 'utf8'), 'note\n')
  await branch.read.execute('r1', { path: note })
  await branch.edit.execute('e1', {
    path: note,
    edits: [{ oldText: 'note', newText: 'changed' }],
  })
  assert.equal(readFileSync(note, 'utf8'), 'changed\n')
  assert.deepEqual(
    tools.browse(external).map((x) => x.name),
    ['docs'],
  )
})

test('write 可按 append 在已读文件末尾分批追加，沿用版本核对、只读和效果审计', async (t) => {
  const { root, tools } = sandbox(t)
  const branch = tools.forBranch('a')
  const schema = tools.toolSchemas.find((tool) => tool.name === 'write')?.parameters as
    | { properties?: Record<string, { type?: string }> }
    | undefined
  assert.equal(schema?.properties?.append?.type, 'boolean')
  await branch.write.execute('w1', { path: '目录/大文件.txt', content: '第一段\n' })
  const result = await branch.write.execute('w2', {
    path: '目录/大文件.txt',
    content: '第二段\n',
    append: true,
  })
  assert.equal(readFileSync(join(root, '目录/大文件.txt'), 'utf8'), '第一段\n第二段\n')
  assert.match(JSON.stringify(result.content), /已写入/)
  await assert.rejects(
    branch.write.execute('w3', { path: '缺席.txt', content: 'x', append: true }),
    /read_before_edit/,
  )
  for (const append of ['true', 1, {}, 'yes', null])
    await assert.rejects(
      branch.write.execute('w3b', { path: '目录/大文件.txt', content: 'x', append }),
      /invalid_request/,
    )
  assert.equal(readFileSync(join(root, '目录/大文件.txt'), 'utf8'), '第一段\n第二段\n')
  writeFileSync(join(root, '既有.txt'), '旧')
  await assert.rejects(
    branch.write.execute('w4', { path: '既有.txt', content: '新', append: true }),
    /read_before_edit/,
  )
  await branch.read.execute('r1', { path: '既有.txt' })
  await branch.write.execute('w5', { path: '既有.txt', content: '新', append: true })
  assert.equal(readFileSync(join(root, '既有.txt'), 'utf8'), '旧新')
  writeFileSync(join(root, '既有.txt'), '外部')
  await assert.rejects(
    branch.write.execute('w6', { path: '既有.txt', content: '再', append: true }),
    /file_changed/,
  )
  const readOnly = workspaceTools(root, { allowShell: false, readOnly: true }).forBranch('ro')
  await assert.rejects(
    readOnly.write.execute('w7', { path: '目录/大文件.txt', content: 'x', append: true }),
    /read_only/,
  )
  const effects: { kind: string; path?: string; content?: string }[] = []
  const audited = workspaceTools(root, {
    allowShell: false,
    allowEffect(effect) {
      effects.push(effect)
      return true
    },
  }).forBranch('b')
  await audited.write.execute('w8', { path: '审计.txt', content: '甲' })
  await audited.write.execute('w9', { path: '审计.txt', content: '乙', append: true })
  assert.deepEqual(
    effects.map((effect) => effect.kind === 'bash' || [effect.kind, effect.path, effect.content]),
    [
      ['write', '审计.txt', '甲'],
      ['write', '审计.txt', '甲乙'],
    ],
  )
})

test('经 Pi 请求模型可用 append 分批写入，文件和工具记录与追加一致', async (t) => {
  const { root } = sandbox(t)
  const bindings = workspaceTools(root, { allowShell: false })
  const { createTreesCore } = await import('../../src/core/index.ts')
  const { createPi } = await import('../../src/pi/index.ts')
  const { capture, frames, fixture } = await import('../support/completions.ts')
  const f = capture((_, i) =>
    i === 0
      ? frames('先写开头。', [{ name: 'write', args: { path: '大文件.txt', content: '上半\n' } }])
      : i === 1
        ? frames('', [{ name: 'write', args: { path: '大文件.txt', content: '下半\n', append: true } }])
        : frames('写完了。'),
  )
  const tree = await createTreesCore({
    model: 'm',
    ...createPi({
      connection: () => fixture,
      fetch: f.fetch,
      toolSchemas: bindings.toolSchemas,
      tools: (io) =>
        Object.values(bindings.forBranch(io.branch, io.sessionId, io.checkTool)).filter(
          bindings.enabled,
        ),
    }),
  })
  t.after(() => tree.close())
  await tree.send({ to: tree.initialBranchId, text: '写大文件' })
  await tree.idle()
  assert.equal(readFileSync(join(root, '大文件.txt'), 'utf8'), '上半\n下半\n')
  const history = await tree.history({ current: tree.initialBranchId })
  assert.equal(history[1].calls?.[0].state, 'done')
  assert.equal(history[2].calls?.[0].state, 'done')
  assert.equal(history[3].text, '写完了。')
  assert.match(JSON.stringify(f.packets[0].tools), /"append":\{"type":"boolean"/)
})

test('经 Pi 请求时模型可以直接写入同仓库的 worktree 路径', async (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
  } catch {
    t.skip('git is unavailable')
    return
  }
  const { base, root } = sandbox(t)
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q')
  git('config', 'user.name', 'Trees Test')
  git('config', 'user.email', 'trees@example.invalid')
  writeFileSync(join(root, 'a.txt'), 'a\n')
  git('add', 'a.txt')
  git('commit', '-q', '-m', 'init')
  const wt = join(base, 'wt')
  git('worktree', 'add', '-q', '-b', 'work', wt)
  const bindings = workspaceTools(root, { allowShell: false })
  const { createTreesCore } = await import('../../src/core/index.ts')
  const { createPi } = await import('../../src/pi/index.ts')
  const { capture, frames, fixture } = await import('../support/completions.ts')
  const target = join(wt, 'src', 'from-model.ts')
  const f = capture((_, i) =>
    i
      ? frames('写完')
      : frames('开始', [{ name: 'write', args: { path: target, content: 'export {}\n' } }]),
  )
  const tree = await createTreesCore({
    model: 'm',
    ...createPi({
      connection: () => fixture,
      fetch: f.fetch,
      toolSchemas: bindings.toolSchemas,
      tools: (io) =>
        Object.values(bindings.forBranch(io.branch, io.sessionId, io.checkTool)).filter(
          bindings.enabled,
        ),
    }),
  })
  t.after(() => tree.close())
  await tree.send({ to: tree.initialBranchId, text: '在 worktree 写文件' })
  await tree.idle()
  assert.equal(readFileSync(target, 'utf8'), 'export {}\n')
  const history = await tree.history({ current: tree.initialBranchId })
  assert.equal(history[1].calls?.[0].state, 'done')
  assert.equal(history[2].text, '写完')
})
