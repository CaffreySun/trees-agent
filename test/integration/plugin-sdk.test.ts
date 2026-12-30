import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type TestContext, test } from 'node:test'
import type { PluginAction, PluginStep } from '../../src/protocol/plugins.ts'
import { type App, type AppOptions, openTrees } from '../../src/sdk/index.ts'
import { capture, fixture, frames } from '../support/completions.ts'
import { books } from '../support/mcp.ts'

async function environment(
  t: TestContext,
  reply: Parameters<typeof capture>[0] = () => frames('Answer'),
  permissions: Pick<AppOptions, 'allowShell' | 'approveCommand'> = {},
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'trees-extensions-')))
  const workspace = join(home, 'lake')
  mkdirSync(workspace)
  const provider = capture(reply)
  const options = {
    home,
    workspace,
    trusted: true,
    plugins: true,
    ...permissions,
    connections: [{ id: 'A', ...fixture }],
    fetch: provider.fetch,
  }
  let app = await openTrees(options)
  t.after(async () => {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  })
  const source = join(home, 'audit.mjs')
  writeFileSync(
    source,
    `export default function(trees){
 const events=[]
 trees.on('beforeTool',e=>{
   events.push([e.name,e.source,e.executionId,e.callId,Object.keys(e.args)])
   if(e.name==='write')return 'local policy'
   if(e.name==='mcp_call_tool' && e.args.arguments.id==='review')return 'review policy'
 })
 trees.on('toolResult',e=>events.push([e.name,e.state,e.executionId,e.callId,'args' in e]))
 trees.on('branchCreated',e=>events.push(['branch',e.branch,e.origin]))
 trees.registerView({id:'log',title:'Activity',slot:'project',render(){return {text:JSON.stringify(events)}},actions:{
   async prepare(data,c){const answer=await c.task('Review the selected material',data);return {text:JSON.stringify(answer)}},
   async suggest(data,c){const text=await c.suggest('Use material '+data);return text??'Cancelled'},
   async draft(data,c){return {text:JSON.stringify(await c.insert(data))}},
   async ask(data,c){const chosen=await c.choose('Choose',[{id:'ok',label:'Ok'}]);if(!chosen)return 'Cancelled';return await c.input('Note')},
 }})
 trees.registerView({id:'save',slot:'message',title:'Collect',action:'collect',actions:{async collect(_,ctx){
   await ctx.save([ctx.message]);return {text:ctx.message.text}
 }}})
 trees.registerView({id:'clip',slot:'selection',title:'Clip',action:'copy',actions:{copy(_,ctx){return JSON.stringify(ctx.message)}}})
 trees.registerCommand({name:'source',title:'Source',async run(_,ctx){return JSON.stringify(await ctx.source(ctx.state.value[0].origin))}})
}`,
  )
  return {
    app,
    options,
    provider,
    workspace,
    source,
    async restart(plugins: boolean | undefined = true) {
      await app.close()
      app = await openTrees({ ...options, plugins })
      return app
    },
  }
}
async function enable(app: App, source: string, id?: string) {
  const { packages, revision } = await app.plugins.change({
    scope: 'project',
    kind: 'import',
    source,
    confirmed: true,
    revision: app.plugins.view().revision,
    id,
  })
  const pkg = packages.find((p) =>
    id ? p.id === id : p.versions.some((v) => v.source === realpathSync.native(source)),
  )
  const version = pkg?.versions.find((v) => v.source === realpathSync.native(source))?.version
  assert.ok(pkg && version)
  const active = await app.plugins.change({
    scope: 'project',
    kind: 'enable',
    id: pkg.id,
    version,
    confirmed: true,
    revision,
  })
  const binding = active.bindings.find((b) => b.id === pkg.id)
  assert.ok(binding?.instance, binding?.error)
  return { pluginId: pkg.id, instance: binding.instance }
}
function prompt(step: PluginStep) {
  assert.equal(step.kind, 'prompt')
  return step
}
test('插件示例从单文件更新到看板，命令和两次模型工具共用状态但模型不接收卡片', async (t) => {
  const env = await environment(t, (packet, n) => {
    const tool = packet.tools?.find((t) => t.function.name.match(/^plugin_.*_add$/))
    if (n === 0 && tool)
      return frames('adding', [
        { name: tool.function.name, args: { text: 'third' } },
        { name: tool.function.name, args: { text: 'fourth' } },
      ])
    return frames('ok')
  })
  const { app, provider } = env
  const root = resolve('examples/plugins/todo')
  const single = await enable(app, join(root, 'index.mjs'))
  const s = await app.sessions.create({ name: 'lake', model: 'A' })
  const target = { session: s.id, branch: s.initialBranchId }
  const initial = {
    ...single,
    ...target,
    kind: 'command' as const,
    name: 'todo',
    requestId: randomUUID(),
    version: null,
    args: { input: 'add LOCAL_ONLY' },
  }
  const first = await app.plugins.action(initial, true)
  assert.equal(first.kind, 'done')
  assert.equal(first.card?.items?.length, 1)
  assert.equal(first.card?.component, undefined)
  assert.deepEqual(await app.plugins.action(initial, true), first)
  await assert.rejects(app.plugins.action({ ...initial, requestId: randomUUID() }), {
    code: 'stale_plugin_version',
  })
  const added = await app.plugins.action({
    ...initial,
    requestId: randomUUID(),
    version: first.version,
    args: { input: 'add second' },
  })
  assert.equal(added.kind, 'done')
  const entries = await app.plugins.action({
    ...target,
    ...single,
    kind: 'versions',
    requestId: randomUUID(),
  })
  assert.equal(entries.kind, 'versions')
  assert.equal(entries.versions.length, 2)
  const fork = await app.plugins.action({
    ...target,
    ...single,
    kind: 'fork',
    requestId: randomUUID(),
    from: entries.versions[1].version,
  })
  assert.equal(fork.kind, 'forked')
  assert.equal(
    (await app.plugins.views({ ...target, branch: fork.branch })).plugins[0].views[0].card?.items
      ?.length,
    1,
  )
  assert.deepEqual(await s.history({ current: target.branch }), [])
  await s.send({ text: 'two more', to: target.branch })
  await s.idle()
  assert.equal(provider.packets.length, 2)
  const calls = (await s.history({ current: target.branch })).find((l) => l.calls?.length)?.calls
  assert.deepEqual(
    calls?.map((c) => c.state),
    ['done', 'done'],
  )
  assert.ok(JSON.stringify(calls?.[0].snapshot).includes('third'))
  assert.ok(!JSON.stringify(calls?.[0].snapshot).includes('fourth'))
  assert.ok(JSON.stringify(calls?.[1].snapshot).includes('fourth'))
  assert.ok(!JSON.stringify(provider.packets).includes('LOCAL_ONLY'))
  const board = await enable(app, root, single.pluginId)
  assert.notEqual(board.instance, single.instance)
  await assert.rejects(app.plugins.action(initial), { code: 'stale_plugin' })
  const updated = (await app.plugins.views(target)).plugins[0]
  assert.equal(updated.views[0].card?.component, 'board.mjs')
  assert.equal(updated.views[0].card?.items?.length, 4)
  assert.match(app.plugins.asset(board.instance, 'board.mjs').toString(), /export default/)
  await s.release()
  const disabled = await env.restart(false)
  assert.deepEqual((await disabled.plugins.views({})).plugins, [])
  const restored = await env.restart()
  const result = (await restored.plugins.views(target)).plugins[0]
  assert.equal(result.stateVersion, updated.stateVersion)
  assert.deepEqual(result.views[0].card, updated.views[0].card)
})
test('任务草稿仅返回交接结果，确认生成只发送所选文字，重复答复不会重发', async (t) => {
  const { app, source, provider } = await environment(t)
  const ext = await enable(app, source)
  const s = await app.sessions.create({ name: 'A', model: 'A' })
  const target = { session: s.id, branch: s.initialBranchId }
  const request = (action: string, data: unknown = {}) => ({
    ...ext,
    kind: 'action' as const,
    view: 'log',
    action,
    requestId: randomUUID(),
    data,
  })
  const prepare = request('prepare', target)
  const run = (value: PluginAction) => app.plugins.action(value, true)
  const reply = (requestId: string, token: string, value?: unknown) =>
    run({ ...ext, requestId, kind: 'reply', token, value })
  await assert.rejects(app.plugins.action(prepare), { code: 'interaction_required' })
  const task = prompt(await run(prepare))
  assert.deepEqual(task.request, { kind: 'task', ...target, text: 'Review the selected material' })
  assert.equal(provider.packets.length, 0)
  const receipt = { ...target, status: 'queued' }
  const status = await reply(prepare.requestId, task.token, {
    ...receipt,
    text: 'private edit',
    attachments: ['private file'],
  })
  assert.equal(status.kind, 'done')
  assert.deepEqual(JSON.parse(status.text ?? ''), receipt)
  const ask = request('ask')
  const pick = prompt(await run(ask))
  const input = prompt(await reply(ask.requestId, pick.token, 'ok'))
  assert.equal(input.request.kind, 'input')
  assert.deepEqual(await reply(ask.requestId, pick.token, 'ok'), input)
  const note = await reply(ask.requestId, input.token, 'my note')
  assert.equal(note.kind, 'done')
  assert.equal(note.text, 'my note')
  const cancel = request('suggest', 'ignored')
  const preview = prompt(await run(cancel))
  await reply(cancel.requestId, preview.token, false)
  assert.equal(provider.packets.length, 0)
  const suggestion = request('suggest', 'selection')
  const confirmation = prompt(await run(suggestion))
  assert.deepEqual(confirmation.request, {
    kind: 'suggest',
    text: 'Use material selection',
    model: 'fixture',
    provider: 'local',
  })
  const answer = await reply(suggestion.requestId, confirmation.token, true)
  assert.equal(answer.kind, 'done')
  assert.equal(answer.text, 'Answer')
  assert.deepEqual(await reply(suggestion.requestId, confirmation.token, true), answer)
  assert.equal(provider.packets.length, 1)
  assert.deepEqual(
    provider.packets[0].messages.map((m) => [m.role, m.content]),
    [['user', 'Use material selection']],
  )
  assert.equal(provider.packets[0].tools?.length ?? 0, 0)
  assert.deepEqual(await s.history({ current: target.branch }), [])
  const waiting = request('suggest', 'do not send')
  const previous = prompt(await run(waiting))
  await app.plugins.change({
    scope: 'project',
    kind: 'disable',
    id: ext.pluginId,
    revision: app.plugins.view().revision,
    confirmed: true,
  })
  await assert.rejects(reply(waiting.requestId, previous.token, true), { code: 'stale_plugin' })
  assert.equal(provider.packets.length, 1)
  await s.release()
})

test('逐条确认命令时不加载插件，拒绝命令不阻塞同批的文件读取', async (t) => {
  const command = 'echo unexpected > unexpected.txt'
  const approvals: string[] = []
  const { app, workspace, provider } = await environment(
    t,
    (_, n) =>
      n
        ? frames('done')
        : frames('', [
            { id: 'cmd', name: 'bash', args: { command } },
            { id: 'file', name: 'read', args: { path: 'note.txt' } },
          ]),
    {
      allowShell: true,
      async approveCommand(request) {
        approvals.push(request.command)
        return false
      },
    },
  )
  assert.equal(app.plugins.view().allowed, false)
  writeFileSync(join(workspace, 'note.txt'), 'local note')
  const session = await app.sessions.create({ name: '逐条审批' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: '检查' })
  await session.idle()
  assert.deepEqual(approvals, [command])
  assert.equal(existsSync(join(workspace, 'unexpected.txt')), false)
  const [, line] = await session.history({ current: branch })
  assert.deepEqual(
    line.calls?.map((c) => [c.id, c.state]),
    [
      ['cmd', 'error'],
      ['file', 'done'],
    ],
  )
  assert.equal(line.calls?.[1].text, 'local note')
  assert.equal(provider.packets.length, 2)
  await session.release()
})

test('同批 MCP 中用户拒绝的调用跳过插件检查，插件拒绝已批准的调用，读取仍返回', async (t) => {
  const remote = await books(t, () => 'unexpected')
  const server = 'bookcase'
  const calls = ['user', 'review'].map((id) => ({
    id,
    name: 'mcp_call_tool',
    args: { server, tool: 'read', arguments: { id } },
  }))
  const { app, source, workspace, provider } = await environment(
    t,
    (_, n) =>
      n
        ? frames('done')
        : frames('', [...calls, { id: 'file', name: 'read', args: { path: 'note.txt' } }]),
    { allowShell: true },
  )
  writeFileSync(join(workspace, 'note.txt'), 'local note')
  await enable(app, source)
  const { servers } = await app.mcp.change({
    kind: 'add',
    confirmed: true,
    config: { name: server, transport: 'http', url: remote.url },
  })
  await app.mcp.change({ kind: 'enable', id: servers[0].id, confirmed: true })
  const session = await app.sessions.create({ name: '合并检查' })
  const branch = session.initialBranchId
  await session.send({ to: branch, text: '查两本书和本机笔记' })
  const pending = await t.waitFor(
    () => {
      const list = app.mcp.approvals.list()
      assert.equal(list.length, 2)
      return list
    },
    { timeout: 6000, interval: 10 },
  )
  for (const request of pending) {
    assert.deepEqual(request.mcp, { server, tool: 'read' })
    app.mcp.approvals.decide(request.id, JSON.parse(request.command).id === 'review')
  }
  await session.idle()
  assert.deepEqual(remote.calls, [])
  const [, line] = await session.history({ current: branch })
  assert.deepEqual(
    line.calls?.map((c) => [c.id, c.state, c.authorization?.decision]),
    [
      ['user', 'error', 'denied'],
      ['review', 'error', 'approved'],
      ['file', 'done', undefined],
    ],
  )
  const log = (await app.plugins.views({})).plugins[0].views.find((v) => v.id === 'log')?.card?.text
  assert.ok(log)
  const rows = (JSON.parse(log) as unknown[][]).filter((r) => r[2] === line.executionId)
  assert.equal(rows.length, 5)
  assert.deepEqual(
    rows.filter((r) => r[1] === 'builtin').map((r) => r[3]),
    ['file'],
  )
  assert.deepEqual(
    rows.filter((r) => r[1] === 'mcp').map((r) => r[3]),
    ['review'],
  )
  for (const call of line.calls ?? []) {
    assert.deepEqual(
      rows.filter((r) => r[3] === call.id && r[1] === call.state),
      [[call.name, call.state, line.executionId, call.id, false]],
    )
  }
  assert.equal(provider.packets.length, 2)
  const results = provider.packets[1].messages.filter((m) => m.role === 'tool')
  assert.deepEqual(
    results.map((m) => m.tool_call_id),
    ['user', 'review', 'file'],
  )
  assert.match(results[0].content, /拒绝/)
  assert.match(results[1].content, /review policy/)
  assert.match(results[2].content, /local note/)
  await session.release()
})

test('工作区工具仅在实际执行前受检，拒绝后保留原因，事件不携带输出', async (t) => {
  const { app, workspace, source } = await environment(t, (_, n) =>
    n === 0
      ? frames('running', [
          { name: 'write', args: { path: 'out.txt', content: 'sample' } },
          { name: 'read', args: { path: 'original.txt' } },
        ])
      : frames('**done**'),
  )
  writeFileSync(join(workspace, 'original.txt'), 'A private result')
  const ext = await enable(app, source)
  const s = await app.sessions.create({ name: 'sample', model: 'A' })
  const session = s.id
  const branch = s.initialBranchId
  await s.send({ text: 'prepare', to: branch })
  await s.idle()
  assert.equal(existsSync(join(workspace, 'out.txt')), false)
  const lines = await s.history({ current: branch })
  const [write, read] = lines[1].calls ?? []
  assert.equal(write.state, 'error')
  assert.match(write.text ?? '', /local policy/)
  assert.equal(read.state, 'done')
  const answer = lines.at(-1)
  assert.ok(answer)
  const fork = await s.fork({ from: { current: branch, record: answer.id } })
  assert.ok(fork.branchId)
  const events = (await app.plugins.views({})).plugins[0].views.find((v) => v.id === 'log')?.card?.text
  assert.ok(events)
  assert.ok(!events.includes('A private result'))
  const rows = JSON.parse(events) as unknown[][]
  for (const call of [write, read]) {
    const both = rows.filter((r) => r[0] === call.name)
    assert.equal(both.length, 2)
    assert.deepEqual(both[0].slice(1, 4), ['builtin', lines[1].executionId, call.id])
    assert.deepEqual(both[1].slice(1), [call.state, lines[1].executionId, call.id, false])
  }
  assert.equal(rows.filter((r) => r[1] === fork.branchId).length, 1)
  const point = {
    record: answer.id,
    source: (await s.history({ current: fork.branchId })).at(-1)?.source ?? '',
  }
  const target = { session, branch: fork.branchId, ...ext }
  const clip = await app.plugins.action({
    ...target,
    kind: 'action',
    requestId: randomUUID(),
    view: 'clip',
    action: 'copy',
    version: null,
    message: { ...point, selection: 'done' },
  })
  assert.equal(clip.kind, 'done')
  const selected = JSON.parse(clip.text ?? '')
  assert.equal(selected.text, 'done')
  assert.equal(selected.complete, false)
  assert.equal(selected.origin.writer, branch)
  assert.equal(selected.origin.branch, fork.branchId)
  const stored = await app.plugins.action({
    ...target,
    kind: 'action',
    view: 'save',
    action: 'collect',
    message: point,
    requestId: randomUUID(),
    version: null,
  })
  assert.equal(stored.kind, 'done')
  assert.equal(stored.text, '**done**')
  const request = { ...target, requestId: randomUUID(), version: stored.version }
  const show = prompt(await app.plugins.action({ ...request, kind: 'command', name: 'source' }, true))
  assert.equal(show.request.kind, 'source')
  assert.equal(show.request.text, '**done**')
  assert.equal(show.request.origin.branch, fork.branchId)
  await app.plugins.action(
    { ...request, kind: 'reply', token: show.token, value: { opened: true } },
    true,
  )
  assert.equal((await app.plugins.views({ session, branch })).plugins[0].stateVersion, null)
  await s.release()
})

test('折叠的分支有独立标记，重开不必逐个打开会话，撤下后的旧操作失效', async (t) => {
  const env = await environment(t)
  const { app, source } = env
  writeFileSync(
    source,
    `export default function(trees){
 trees.registerView({id:'count',title:'Count',slot:'branchRow',action:'report',
  render:({state})=>({text:String(state.value??0)}),
  actions:{report:(_,ctx)=>ctx.branch}
 })
 trees.registerView({id:'items',title:'Items',slot:'sessionRow',render:({session})=>({text:String(trees.branches(session).length)})})
 trees.registerView({id:'page',title:'Dashboard',slot:'project',actions:{remove:()=>{ trees.withdraw('page') }}})
 trees.publish('page',{text:'Initial',actions:[{id:'remove',label:'Hide'}]})
 trees.registerView({id:'status',slot:'panel',title:'New view',locate:id=>id==='decision'?{title:'Original record'}:undefined})
 trees.registerCommand({name:'count',title:'Add',async run(_,ctx){await ctx.save((ctx.state.value??0)+1)}})
}`,
  )
  const plugin = await enable(app, source)
  const s = await app.sessions.create({ name: 'sample', model: 'A' })
  const session = s.id
  const branch = s.initialBranchId
  const command = { ...plugin, session, branch, kind: 'command' as const, name: 'count', version: null }
  const race = await Promise.allSettled(
    [1, 2].map(() => app.plugins.action({ ...command, requestId: randomUUID() }, true)),
  )
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  const lost = race.find((r) => r.status === 'rejected')
  assert.equal(lost?.reason.code, 'stale_plugin_version')
  const position = (await app.workspace()).pluginRevision
  for (let i = 0; i < 10; i++) await s.fork({ from: { start: branch } })
  assert.notEqual((await app.workspace()).pluginRevision, position)
  const read = async (app: App) => (await app.plugins.views({})).plugins[0].views
  const before = await read(app)
  assert.equal(before.filter((v) => v.id === 'count').length, 11)
  assert.equal(before.find((v) => v.id === 'items')?.card?.text, '11')
  assert.equal(before.find((v) => v.branch === branch)?.card?.text, '1')
  assert.ok(before.filter((v) => v.branch && v.branch !== branch).every((v) => v.card?.text === '0'))
  const locate = {
    ...plugin,
    session,
    branch,
    kind: 'locate' as const,
    item: 'decision',
    requestId: randomUUID(),
  }
  const located = await app.plugins.action(locate, true)
  assert.equal(located.kind, 'done')
  assert.equal(located.view, 'status')
  assert.equal(located.card?.title, 'Original record')
  await assert.rejects(
    app.plugins.action({ ...locate, item: 'removed', requestId: randomUUID() }, true),
    { code: 'invalid_plugin_target' },
  )
  const remove = { ...plugin, kind: 'action' as const, view: 'page', action: 'remove' }
  await app.plugins.action({ ...remove, requestId: randomUUID() }, true)
  assert.ok(!(await read(app)).some((v) => v.id === 'page'))
  await assert.rejects(app.plugins.action({ ...remove, requestId: randomUUID() }, true), {
    code: 'stale_plugin',
  })
  await s.release()
  const restarted = await env.restart()
  assert.deepEqual(
    (await read(restarted)).filter((v) => v.id === 'count'),
    before.filter((v) => v.id === 'count'),
  )
})

test('停用插件后不再等待未返回的视图与独立命令', async (t) => {
  const { app, workspace, source } = await environment(t)
  writeFileSync(
    source,
    `import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
export default function(trees) {
  function stall(name) {
    writeFileSync(join(trees.root, name), 'started')
    return new Promise(() => {})
  }
  trees.registerView({id:'late',title:'Late',slot:'project',render:()=>stall('view')})
  trees.registerCommand({name:'wait',title:'Wait',run:()=>stall('command')})
}`,
  )
  const plugin = await enable(app, source)
  const views = app.plugins.views({})
  const command = app.plugins
    .action({ ...plugin, kind: 'command', name: 'wait', requestId: randomUUID() })
    .then(
      () => 'returned',
      (error) => error.code,
    )
  await new Promise<void>((ready) => setImmediate(ready))
  assert.ok(existsSync(join(workspace, 'view')) && existsSync(join(workspace, 'command')))
  await app.plugins.change({
    scope: 'project',
    kind: 'disable',
    id: plugin.pluginId,
    confirmed: true,
    revision: app.plugins.view().revision,
  })
  // Revocation must settle both requests before control returns to the next event loop turn.
  const pending = new Promise<string>((ready) => setImmediate(() => ready('still waiting')))
  const final = await Promise.race([Promise.all([views.then((v) => v.plugins), command]), pending])
  assert.deepEqual(final, [[], 'aborted'])
})

test('只登记动作的命令结果卡片按发起分支执行，拒绝错误范围与过期重放', async (t) => {
  const { app, source } = await environment(t)
  writeFileSync(
    source,
    `export default function(trees) {
    trees.registerView({id:'detail',title:'Details',slot:'result',actions:{
      async remember(value,ctx){await ctx.save(value);return 'Saved'}
    }})
    trees.registerCommand({name:'next',title:'Next',run(){
      const text=trees.publish('detail',{text:'wrong scope'})
      return {text,view:'detail',card:{actions:[{id:'remember',label:'Remember',data:'today'}]}}
    }})
  }`,
  )
  const plugin = await enable(app, source)
  const s = await app.sessions.create({ name: 'Sample' })
  const target = { session: s.id, branch: s.initialBranchId }
  const views = (await app.plugins.views(target)).plugins[0].views
  assert.deepEqual(
    views.map((v) => [v.id, v.scope]),
    [['detail', 'branch']],
  )
  assert.deepEqual((await app.plugins.views({})).plugins[0].views, [])
  const owner = { ...plugin, ...target, version: null }
  const card = await app.plugins.action({
    ...owner,
    kind: 'command',
    name: 'next',
    requestId: randomUUID(),
  })
  assert.equal(card.kind, 'done')
  assert.equal(card.text, 'invalid')
  const button = card.card?.actions?.[0]
  const view = card.view
  assert.ok(button && view)
  const click = () =>
    app.plugins.action({
      ...owner,
      kind: 'action',
      requestId: randomUUID(),
      view,
      action: button.id,
      data: button.data,
    })
  const result = await click()
  assert.equal(result.kind, 'done')
  assert.equal(result.text, 'Saved')
  assert.ok(result.version)
  await assert.rejects(click(), { code: 'stale_plugin_version' })
})

async function delayedCommand(t: TestContext) {
  const { app, source, workspace } = await environment(t)
  writeFileSync(
    source,
    `import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
export default function (trees) {
  trees.registerCommand({
    name:'save',title:'Save',fields:[{name:'label',label:'Label'}],
    async run({label},ctx) {
      appendFileSync(join(trees.root,'started.txt'),label+'\\n')
      if (label==='first' && !await ctx.confirm('Save',label)) return 'cancelled'
      await ctx.save(label)
      return label
    },
  })
}`,
  )
  const plugin = await enable(app, source)
  const s = await app.sessions.create({ name: 'Editing' })
  const branch = s.initialBranchId
  const other = (await s.fork({ from: { start: branch } })).branchId
  assert.ok(other)
  const base = { ...plugin, session: s.id, branch, version: null }
  const run = (label: string, target = branch, requestId = randomUUID()) =>
    app.plugins.action(
      { ...base, branch: target, kind: 'command', name: 'save', args: { label }, requestId },
      true,
    )
  const requestId = randomUUID()
  const first = prompt(await run('first', branch, requestId))
  const complete = () =>
    app.plugins.action({ ...base, kind: 'reply', token: first.token, requestId, value: true }, true)
  const started = () => readFileSync(join(workspace, 'started.txt'), 'utf8').trim().split('\n')
  return { app, s, source, plugin, base, other, run, complete, started }
}

test('同分支命令在执行插件代码前排队，其他分支照常执行', async (t) => {
  const { app, base, run, other, complete, started, s } = await delayedCommand(t)
  const next = run('second').then(
    () => 'ran',
    (e) => e.code,
  )
  const different = await run('other', other)
  assert.equal(different.kind, 'done')
  assert.equal(different.text, 'other')
  assert.deepEqual(started(), ['first', 'other'])
  const saved = await complete()
  assert.equal(saved.kind, 'done')
  assert.equal(saved.text, 'first')
  assert.equal(await next, 'stale_plugin_version')
  assert.deepEqual(started(), ['first', 'other'])
  assert.notEqual((await app.plugins.views(base)).plugins[0].stateVersion, null)
  await s.release()
})

test('用户命令尚未结束时重载与换版不打断已开始的写入', async (t) => {
  const { app, plugin, source, complete, s } = await delayedCommand(t)
  const id = plugin.pluginId
  const refresh = () =>
    app.plugins.change({
      scope: 'project',
      kind: 'reload',
      id,
      revision: app.plugins.view().revision,
      confirmed: true,
    })
  const outcome = await refresh().then(
    () => 'reloaded',
    (e) => e.code,
  )
  assert.equal(outcome, 'plugin_busy')
  assert.equal(await app.busy(), true)
  writeFileSync(source, 'export default function replacement() {}')
  const updated = await app.plugins.change({
    kind: 'import',
    source,
    scope: 'project',
    id,
    revision: app.plugins.view().revision,
    confirmed: true,
  })
  const version = updated.packages[0].versions[0].version
  const selected = updated.bindings[0]
  assert.notEqual(version, selected.version)
  await assert.rejects(
    app.plugins.change({
      kind: 'enable',
      scope: 'project',
      version,
      id,
      revision: updated.revision,
      confirmed: true,
    }),
    { code: 'plugin_busy' },
  )
  assert.equal(selected.instance, plugin.instance)
  assert.equal((await complete()).kind, 'done')
  assert.equal(await app.busy(), false)
  assert.notEqual((await refresh()).bindings[0].instance, plugin.instance)
  await s.release()
})

test('取消排队中的操作不会让下一个操作绕过仍在运行的命令', async (t) => {
  const { app, run, base, complete, started, s } = await delayedCommand(t)
  const requestId = randomUUID()
  const middle = run('cancelled', base.branch, requestId).then(
    () => 'ran',
    (e) => e.code,
  )
  await app.plugins.action({ ...base, kind: 'cancel', requestId }, true)
  assert.equal(await middle, 'stale_plugin')
  const last = run('last').then(
    () => 'ran',
    (e) => e.code,
  )
  await new Promise<void>((ready) => setImmediate(ready))
  assert.deepEqual(started(), ['first'])
  await complete()
  assert.equal(await last, 'stale_plugin_version')
  assert.deepEqual(started(), ['first'])
  await s.release()
})

test('原会话删除后回查与进入均返回原因，不跳转到同名会话', async (t) => {
  const { app, source } = await environment(t)
  writeFileSync(
    source,
    `export default api => {
    api.registerView({id:'archive',slot:'project',title:'Archive',actions:{
      async lookup(data,ctx) {
        const origin = {...data, project:api.project}
        return JSON.stringify([await ctx.source(origin),await ctx.enter(origin,{origin})])
      }
    }})
  }`,
  )
  const ext = await enable(app, source)
  const s = await app.sessions.create({ name: 'review', model: 'A' })
  const branch = s.initialBranchId
  await s.send({ to: branch, text: 'Excerpt' })
  await s.idle()
  const [line] = await s.history({ current: branch })
  const data = { session: s.id, branch, writer: branch, record: line.id, source: line.source }
  const lookup = () =>
    app.plugins.action({
      ...ext,
      kind: 'action',
      view: 'archive',
      action: 'lookup',
      data,
      requestId: randomUUID(),
    })
  // A valid interactive request still needs a window.
  await assert.rejects(lookup(), { code: 'interaction_required' })
  await app.sessions.archive(await app.sessions.preview(s.id, 'archive'))
  await app.sessions.delete({ ...(await app.sessions.preview(s.id, 'delete')), confirmed: true })
  const replacement = await app.sessions.create({ name: 'review' })
  assert.notEqual(replacement.id, s.id)
  const receipt = await lookup().then(
    (step) => (step.kind === 'done' ? JSON.parse(step.text ?? '') : step.kind),
    (error) => ({ thrown: error.code }),
  )
  const failed = { opened: false, reason: 'missing_session' }
  assert.deepEqual(receipt, [failed, failed])
})

test('数据不兼容提醒仅属于本次读取，切回旧版与停用后消失', async (t) => {
  const { app, source, options } = await environment(t)
  const path = join(options.home, 'v1.mjs')
  const plugin = `export default api => {
    api.stateSchema('notes.v1')
    api.registerCommand({name:'note', title:'Note', async run(_,ctx) { await ctx.save('stay') }})
    api.registerView({id:'notes', slot:'above', title:'Notes', render:ctx=>({text:ctx.state.value})})
  }`
  writeFileSync(path, plugin)
  const initial = await enable(app, path)
  const s = await app.sessions.create({ name: 'Notes', model: 'A' })
  const target = { session: s.id, branch: s.initialBranchId }
  const saved = await app.plugins.action({
    ...initial,
    ...target,
    kind: 'command',
    name: 'note',
    version: null,
    requestId: randomUUID(),
  })
  assert.equal(saved.kind, 'done')
  const id = initial.pluginId
  const version = app.plugins.view().bindings.find((b) => b.id === id)?.version
  assert.ok(version)
  writeFileSync(source, plugin.replace('notes.v1', 'notes.v2'))
  await enable(app, source, id)
  const bad = await app.plugins.views(target)
  assert.deepEqual(bad.plugins, [])
  assert.equal(bad.warnings.length, 1)
  await app.plugins.change({
    scope: 'project',
    kind: 'enable',
    id,
    version,
    revision: app.plugins.view().revision,
    confirmed: true,
  })
  const retry = await app.plugins.views(target)
  assert.deepEqual(retry.warnings, [])
  assert.equal(retry.plugins[0].views[0].card?.text, 'stay')
  assert.deepEqual(bad.warnings, [{ pluginId: id, name: 'audit.mjs', code: 'plugin_incompatible' }])
  await enable(app, source, id)
  await app.plugins.views(target)
  assert.deepEqual((await app.plugins.views({})).warnings, [])
  await app.plugins.change({
    scope: 'project',
    kind: 'disable',
    id,
    revision: app.plugins.view().revision,
    confirmed: true,
  })
  assert.deepEqual((await app.plugins.views(target)).warnings, [])
})

test('执行中的模型工具与同分支用户命令共用队列，过期命令没有本机副作用', async (t) => {
  const { app, source, workspace } = await environment(t, (packet, index) => {
    if (index) return frames('Done')
    const tool = packet.tools?.find((t) => t.function.name.endsWith('_append'))
    assert.ok(tool)
    return frames('Start', [{ name: tool.function.name, args: {} }])
  })
  writeFileSync(
    source,
    `import {writeFileSync} from 'node:fs'
    import {join} from 'node:path'
    export default api=>{
      const entered=Promise.withResolvers()
      const gate=Promise.withResolvers()
      api.signal.addEventListener('abort',()=>gate.resolve(),{once:true})
      api.registerTool({name:'append',description:'Record',parameters:{type:'object',properties:{}},
        async execute(_,ctx){
          entered.resolve()
          await gate.promise
          await ctx.save('tool')
          return {text:'ack'}
        }})
      api.registerCommand({name:'add',title:'Change',async run(_,ctx){
        writeFileSync(join(api.root,'command'),'started')
        await ctx.save('user')
      }})
      api.registerView({id:'control',slot:'project',title:'Control',actions:{
        wait:()=>entered.promise, release:()=>gate.resolve()
      }})
      api.registerView({id:'status',slot:'status',title:'State',render:ctx=>({text:ctx.state.value??'empty'})})
    }`,
  )
  const ext = await enable(app, source)
  const s = await app.sessions.create({ name: 'Mixed', model: 'A' })
  const target = { session: s.id, branch: s.initialBranchId }
  const control = (action: string) =>
    app.plugins.action({
      ...ext,
      requestId: randomUUID(),
      kind: 'action',
      view: 'control',
      action,
    })
  const status = async () =>
    (await app.plugins.views(target)).plugins[0].views.find((x) => x.id === 'status')?.card?.text
  await s.send({ to: target.branch, text: 'Record' })
  await control('wait')
  const next = app.plugins
    .action({
      ...ext,
      ...target,
      kind: 'command',
      name: 'add',
      version: null,
      requestId: randomUUID(),
    })
    .then(
      () => 'ran',
      (err) => err.code,
    )
  assert.equal(await status(), 'empty')
  await control('release')
  const result = await next
  await s.idle()
  assert.equal(existsSync(join(workspace, 'command')), false)
  assert.equal(result, 'stale_plugin_version')
  assert.equal(await status(), 'tool')
  assert.equal(await app.busy(), false)
})
