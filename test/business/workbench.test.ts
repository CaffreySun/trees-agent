import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setActiveLocale } from '../../src/web/locale.ts'
import { compressionNote, compressionNotice, compressionText } from '../../src/web/state/compression.ts'
import { directions, geometry } from '../../src/web/state/graph.ts'
import {
  activeCompression,
  compressionsOf,
  edit,
  initial,
  input,
  pendingCompression,
  replaceToken,
  trigger,
} from '../../src/web/state/input.ts'
import { candidates, openingCandidates } from '../../src/web/state/menu.ts'
import { projectLabels } from '../../src/web/state/projects.ts'

// Workbench helper text follows the active locale. Pin it so these assertions
// don't depend on the machine running the tests.
setActiveLocale('zh-CN')

test('项目同名时显示足以区分的上级目录，普通项目仍显示短名', () => {
  assert.deepEqual(projectLabels(['/team/red/app', '/team/blue/app', '/team/docs']), [
    'red/app',
    'blue/app',
    'docs',
  ])
  assert.deepEqual(projectLabels(['/one/web/app', '/two/web/app', '/two/server/app']), [
    'one/web/app',
    'two/web/app',
    'server/app',
  ])
  assert.deepEqual(projectLabels(['/app', '/else/app']), ['/app', 'else/app'])
  assert.deepEqual(projectLabels(['C:\\team\\red\\app', 'D:\\team\\blue\\app', 'D:\\Atlas Web']), [
    'red/app',
    'blue/app',
    'Atlas Web',
  ])
})

test('草稿基于分支隔离，发送后继续写下一条。断线只查回执，迟到的结果不会清除新草稿', () => {
  let state = input(initial, {
    type: 'edit',
    branch: 'a',
    draft: { text: '投递', skills: ['项目/review'] },
  })
  state = input(state, { type: 'begin', branch: 'a', operationId: 'one' })
  assert.deepEqual(state.drafts.a, { text: '' })
  assert.equal(state.outbox.one.draft.text, '投递')
  state = input(state, { type: 'edit', branch: 'b', draft: { text: '另一个分支' } })
  state = input(state, { type: 'edit', branch: 'a', draft: { text: '补充' } })
  state = input(state, { type: 'uncertain', operationId: 'one' })
  assert.equal(state.outbox.one.state, 'checking')
  state = input(state, { type: 'ack', operationId: 'one' })
  assert.equal(state.drafts.a.text, '补充')
  assert.equal(state.drafts.b.text, '另一个分支')
  assert.deepEqual(state.outbox, {})
  assert.equal(input(state, { type: 'failed', operationId: 'one' }), state)
})
test('输入法候选按光标前文本识别，路径和邮箱留在正文。命令保留原草稿，分支标识随文字移动', () => {
  for (const text of [
    '地址 a@b',
    'src/web',
    'https://a.com',
    '/tmp/one',
    '@x y',
    '请查@接',
    '文档/说明.md',
    '用户@域名.com',
    'user_@example.com',
    '用户-@域名.com',
    '文档-/说明.md',
    '请查 src_/说明.md',
    '文件 C:/说明.md',
    'C:/',
    './目录',
    '../文件',
  ])
    assert.equal(trigger({ text }, text.length), undefined)
  for (const lead of [
    '',
    '请查 ',
    '请查\n',
    '请查，',
    '请查：',
    '请查「',
    'check,',
    'check(',
    'check:',
  ]) {
    for (const symbol of ['@', '/']) {
      const text = lead + symbol + '查'
      assert.equal(trigger({ text }, text.length)?.start, lead.length)
    }
  }
  const token = trigger({ text: '请查 @接的情况' }, 5)
  assert.deepEqual(token, { symbol: '@', query: '接', start: 3, end: 5 })
  assert.ok(token)
  const next = replaceToken({ text: '请查 @接的情况', skills: ['审查'] }, token, {
    kind: 'branch',
    label: '接口',
    id: '目标',
  })
  assert.equal(next.text, '请查 @接口 的情况')
  assert.deepEqual(next.mentions, [{ kind: 'branch', id: '目标', span: [3, 6] }])
  assert.equal(trigger(next, 5), undefined)
  const draft = edit(next, '请先查 @接口 的情况')
  assert.deepEqual(draft.mentions?.[0].span, [4, 7])
  assert.equal(edit(draft, '请先查 @界面 的情况').mentions?.length, 0)
  const command = edit(draft, draft.text + ' /分叉')
  const match = trigger(command, command.text.length)
  assert.ok(match)
  const kept = replaceToken(command, match)
  assert.equal(kept.text, draft.text + ' ')
  assert.equal(kept.mentions?.[0].id, '目标')
  assert.deepEqual(kept.skills, ['审查'])
})

test('同一来源和目录的技能只保留最后选中的版本，目录内的 @ 和同名全局技能不受影响', () => {
  const older = 'project/check@work@1111111111111111'
  const local = 'project/check@1111111111111111'
  const global = 'global/check@work@1111111111111111'
  const id = 'project/check@work@2222222222222222'
  const draft = { text: '请检查 /复核', skills: [older, local, global] }
  const token = trigger(draft, draft.text.length)
  assert.ok(token)
  const updated = replaceToken(draft, token, { kind: 'skill', label: '复核', id })
  assert.deepEqual(updated.skills, [id, local, global])
})

test('重复的引用按实际光标位置移动，前面有表情也保留原标识', () => {
  const draft = {
    text: '📎 @复查 @复查 ',
    mentions: ['A', 'B'].map((id, i) => ({
      kind: 'branch' as const,
      id,
      span: [3 + i * 4, 6 + i * 4] as [number, number],
    })),
  }
  const removed = '📎 @复查 '
  assert.deepEqual(edit(draft, removed, 3).mentions, [{ kind: 'branch', id: 'B', span: [3, 6] }])
  assert.deepEqual(edit(draft, removed, 7).mentions, [{ kind: 'branch', id: 'A', span: [3, 6] }])
  const inserted = edit(draft, '📎 @复查 @复查 @复查 ', 7)
  assert.deepEqual(
    inserted.mentions?.map((x) => x.span),
    [
      [7, 10],
      [11, 14],
    ],
  )
})

test('空上下文从会话根分出，深层后代不重叠，消息按投递 ID 和方向计数', () => {
  const rows = [
    { id: 'A' },
    { id: 'B', origin: { branch: 'A', record: 'one' } },
    { id: 'C', origin: { branch: 'B', record: null } },
    { id: 'D', origin: { branch: 'B', record: 'two' } },
  ]
  const layout = geometry(rows, 'D')
  assert.deepEqual(
    layout.nodes.map((x) => [x.id, x.depth, x.active]),
    [
      ['A', 1, true],
      ['B', 2, true],
      ['D', 3, true],
      ['C', 1, false],
    ],
  )
  assert.notEqual(layout.nodes[0].y, layout.nodes.at(-1)?.y)
  const link = { from: 'A', to: 'D', messageId: '1', state: 'queued' }
  const ways = directions([
    link,
    link,
    { ...link, state: 'written', messageId: '2' },
    { ...link, from: 'D', to: 'A', messageId: '3' },
    { ...link, from: 'D', to: 'C', messageId: '4', state: 'cancelled' },
  ])
  assert.deepEqual(
    ways.map((d) => [d.from, d.to, d.queued, d.written]),
    [
      ['A', 'D', 1, 1],
      ['D', 'A', 1, 0],
    ],
  )
})

test('首条任务按工作区暂存，只有同一次创建能接走草稿，迟到确认不能覆盖新任务', () => {
  let state = initial
  for (const workspace of ['甲', '乙'])
    state = input(state, {
      type: 'prepare',
      workspace,
      value: { name: '同名', task: '给' + workspace, operationId: workspace },
    })
  const created = {
    type: 'created' as const,
    workspace: '甲',
    branch: 'a',
    operationId: '甲',
    check: true,
  }
  assert.equal(input(state, { ...created, operationId: '乙' }), state)
  state = input(state, created)
  assert.deepEqual(state.outbox['甲.first'], { draft: { text: '给甲' }, branch: 'a', state: 'checking' })
  assert.equal(state.openings.乙.task, '给乙')
  assert.equal(state.openings.甲, undefined)
  state = input(state, {
    type: 'prepare',
    workspace: '甲',
    value: { name: '下一个会话', task: '新要求' },
  })
  assert.equal(input(state, created), state)
  assert.equal(input(state, { type: 'ack', operationId: '甲.first' }).openings.甲.task, '新要求')
})

test('新会话页候选只列文件目录与技能，首条消息可以带技能和引用', () => {
  const token = { symbol: '+' as const, query: '', start: 0, end: 0 }
  const space = {
    skills: [{ id: 'proj/check', name: '复核', source: 'project', description: '检查分页' }],
  } as never
  const entries = [
    { path: 'src', directory: true },
    { path: 'README.md', directory: false },
  ] as never
  assert.deepEqual(
    openingCandidates(token, space, entries).map((x) => [x.kind, x.label, x.group]),
    [
      ['skill', '复核', '技能'],
      ['path', 'src', '目录'],
      ['path', 'README.md', '文件'],
    ],
  )
  assert.deepEqual(
    openingCandidates({ ...token, symbol: '@' }, space, entries).map((x) => x.id),
    ['src', 'README.md'],
  )
  assert.deepEqual(
    openingCandidates({ ...token, symbol: '/' }, space, entries).map((x) => x.id),
    ['proj/check'],
  )
  assert.deepEqual(
    openingCandidates({ ...token, query: 'read' }, space, entries).map((x) => x.id),
    ['README.md'],
  )
  let state = input(initial, {
    type: 'prepare',
    workspace: '甲',
    value: {
      name: '',
      task: '@README 检查',
      skills: ['proj/check'],
      mentions: [{ kind: 'path', id: 'README.md', span: [0, 8] }],
      operationId: 'op',
    },
  })
  state = input(state, {
    type: 'created',
    workspace: '甲',
    branch: 'b',
    operationId: 'op',
    check: false,
  })
  assert.deepEqual(state.outbox['op.first'], {
    branch: 'b',
    state: 'posting',
    draft: {
      text: '@README 检查',
      skills: ['proj/check'],
      mentions: [{ kind: 'path', id: 'README.md', span: [0, 8] }],
    },
  })
})

test('压缩与自定义压缩相邻显示，说明发送后的行为并可搜索', () => {
  const token = { symbol: '/' as const, query: '压缩', start: 0, end: 3 }
  const space = { skills: [] } as never
  const snapshot = { branches: [] } as never
  const list = candidates(token, space, snapshot, undefined)
  assert.deepEqual(
    list.map((x) => [x.id, x.label, x.hint]),
    [
      ['replace', '压缩', '发送后直接压缩全部对话'],
      ['customReplace', '自定义压缩', '发送后弹窗选择范围和方式'],
    ],
  )
  assert.deepEqual(
    candidates({ ...token, query: '自定义' }, space, snapshot, undefined).map((x) => x.id),
    ['customReplace'],
  )
})

test('待发送的压缩命令随分支草稿保留，不写入普通消息输入字段', () => {
  let state = input(initial, {
    type: 'edit',
    branch: 'a',
    draft: { text: '保留', command: 'replace' },
  })
  state = input(state, { type: 'edit', branch: 'b', draft: { text: '另一个分支' } })
  assert.deepEqual(state.drafts.a, { text: '保留', command: 'replace' })
  assert.equal(state.drafts.b.command, undefined)
  state = input(state, {
    type: 'edit',
    branch: 'a',
    draft: { ...state.drafts.a, command: undefined },
  })
  assert.deepEqual(state.drafts.a, { text: '保留', command: undefined })
})

test('压缩受理只清理对应命令，迟到或失败不覆盖新稿、新命令和普通发送失败后的标签', () => {
  const body = { kind: 'replace' } as never
  let state = input(initial, {
    type: 'edit',
    branch: 'a',
    draft: { text: '保留', command: 'replace', commandId: 'c1' },
  })
  state = input(state, {
    type: 'compressBegin',
    branch: 'a',
    operationId: 'op1',
    command: 'replace',
    commandId: 'c1',
    epoch: 'e1',
  })
  state = input(state, { type: 'compressSubmit', branch: 'a', operationId: 'op1', body })
  state = input(state, { type: 'edit', branch: 'a', draft: { ...state.drafts.a, text: '新稿' } })
  state = input(state, { type: 'compressAck', branch: 'a', operationId: 'op1' })
  assert.deepEqual(state.drafts.a, { text: '新稿', command: undefined, commandId: undefined })
  assert.deepEqual(state.compressions, {})

  state = input(state, {
    type: 'edit',
    branch: 'a',
    draft: { text: '新稿', command: 'replace', commandId: 'c2' },
  })
  state = input(state, {
    type: 'compressBegin',
    branch: 'a',
    operationId: 'op2',
    command: 'replace',
    commandId: 'c2',
    epoch: 'e1',
  })
  state = input(state, {
    type: 'edit',
    branch: 'a',
    draft: { text: '新稿', command: 'customReplace', commandId: 'c3' },
  })
  state = input(state, { type: 'compressAck', branch: 'a', operationId: 'op2' })
  assert.equal(state.drafts.a.command, 'customReplace')
  assert.equal(state.drafts.a.commandId, 'c3')

  let other = input(initial, { type: 'edit', branch: 'a', draft: { text: '普通消息' } })
  other = input(other, { type: 'begin', branch: 'a', operationId: 'send1' })
  other = input(other, {
    type: 'edit',
    branch: 'a',
    draft: { text: '', command: 'replace', commandId: 'c4' },
  })
  other = input(other, { type: 'failed', operationId: 'send1' })
  assert.equal(other.drafts.a.command, 'replace')
  assert.equal(other.drafts.a.commandId, 'c4')
})

test('按操作区分待查压缩，新命令读取失败或开始不丢失旧查询入口', () => {
  const body = { kind: 'replace' } as never
  let state = input(initial, {
    type: 'edit',
    branch: 'a',
    draft: { text: '保留', command: 'replace', commandId: 'c1' },
  })
  state = input(state, {
    type: 'compressBegin',
    branch: 'a',
    operationId: 'op1',
    command: 'replace',
    commandId: 'c1',
    epoch: 'e1',
  })
  state = input(state, { type: 'compressSubmit', branch: 'a', operationId: 'op1', body })
  state = input(state, { type: 'compressCheck', branch: 'a', operationId: 'op1' })
  state = input(state, { type: 'compressFinding', branch: 'a', operationId: 'op1', finding: 'absent' })
  assert.equal(pendingCompression(state, 'a', state.drafts.a)?.operationId, 'op1')

  // 另选一条新命令并读取失败，只清理新记录，旧入口和标签都保留。
  state = input(state, {
    type: 'edit',
    branch: 'a',
    draft: { text: '保留', command: 'replace', commandId: 'c2' },
  })
  state = input(state, {
    type: 'compressBegin',
    branch: 'a',
    operationId: 'op2',
    command: 'replace',
    commandId: 'c2',
    epoch: 'e1',
  })
  state = input(state, { type: 'compressFail', branch: 'a', operationId: 'op2' })
  assert.deepEqual(Object.keys(state.compressions), ['op1'])
  assert.equal(state.compressions.op1.finding, 'absent')
  assert.equal(pendingCompression(state, 'a', state.drafts.a), undefined)
  assert.equal(state.drafts.a.commandId, 'c2')

  // 另一分支的待查记录不混入本分支。
  state = input(state, {
    type: 'compressBegin',
    branch: 'b',
    operationId: 'op3',
    command: 'replace',
    commandId: 'c3',
    epoch: 'e1',
  })
  assert.deepEqual(
    compressionsOf(state, 'a').map((x) => x.operationId),
    ['op1'],
  )
  assert.deepEqual(
    compressionsOf(state, 'b').map((x) => x.operationId),
    ['op3'],
  )
})

test('查询只更新阶段和错误，重新提交复用原记录，放弃只清理对应命令', () => {
  const body = { kind: 'replace' } as never
  let state = input(initial, {
    type: 'edit',
    branch: 'a',
    draft: { text: '保留', command: 'replace', commandId: 'c1' },
  })
  state = input(state, {
    type: 'compressBegin',
    branch: 'a',
    operationId: 'op1',
    command: 'replace',
    commandId: 'c1',
    epoch: 'e1',
  })
  state = input(state, { type: 'compressSubmit', branch: 'a', operationId: 'op1', body })
  state = input(state, { type: 'compressCheck', branch: 'a', operationId: 'op1' })
  assert.equal(pendingCompression(state, 'a', state.drafts.a)?.state, 'unknown')
  state = input(state, { type: 'compressQueryStart', branch: 'a', operationId: 'op1' })
  assert.equal(state.compressions.op1.querying, true)
  state = input(state, { type: 'compressProblem', branch: 'a', operationId: 'op1', problem: '连接中断' })
  assert.deepEqual(
    [state.compressions.op1.querying, state.compressions.op1.problem],
    [false, '连接中断'],
  )
  state = input(state, { type: 'compressFinding', branch: 'a', operationId: 'op1', finding: 'running' })
  assert.deepEqual(
    [state.compressions.op1.finding, state.compressions.op1.problem],
    ['running', undefined],
  )
  state = input(state, { type: 'compressResend', branch: 'a', operationId: 'op1' })
  assert.equal(state.compressions.op1.state, 'posting')
  assert.equal(state.compressions.op1.operationId, 'op1')
  state = input(state, { type: 'compressCheck', branch: 'a', operationId: 'op1' })
  state = input(state, { type: 'compressFinding', branch: 'a', operationId: 'op1', finding: 'foreign' })
  assert.equal(pendingCompression(state, 'a', state.drafts.a)?.operationId, 'op1')
  state = input(state, { type: 'compressDrop', branch: 'a', operationId: 'op1' })
  assert.deepEqual(state.compressions, {})
  assert.deepEqual(state.drafts.a, { text: '保留', command: undefined, commandId: undefined })
})

test('同一命令重新发出时只清理已经确定无法执行的原记录', () => {
  let state = input(initial, {
    type: 'edit',
    branch: 'a',
    draft: { text: '保留', command: 'replace', commandId: 'c1' },
  })
  state = input(state, {
    type: 'compressBegin',
    branch: 'a',
    operationId: 'op1',
    command: 'replace',
    commandId: 'c1',
    epoch: 'e1',
  })
  state = input(state, { type: 'compressCheck', branch: 'a', operationId: 'op1' })
  state = input(state, { type: 'compressFinding', branch: 'a', operationId: 'op1', finding: 'absent' })
  state = input(state, {
    type: 'compressBegin',
    branch: 'a',
    operationId: 'op2',
    command: 'replace',
    commandId: 'c1',
    epoch: 'e1',
  })
  assert.deepEqual(Object.keys(state.compressions), ['op2'])

  // 结果未明的记录不会因重选同名标签被丢弃。
  state = input(state, { type: 'compressCheck', branch: 'a', operationId: 'op2' })
  state = input(state, {
    type: 'compressBegin',
    branch: 'a',
    operationId: 'op3',
    command: 'replace',
    commandId: 'c1',
    epoch: 'e1',
  })
  assert.deepEqual(Object.keys(state.compressions).sort(), ['op2', 'op3'])
})

test('按原范围重提被拒后保留旧命令的绑定，放弃时不移除新选的同名命令', () => {
  const target = { branch: 'a', operationId: 'op' }
  const command = { command: 'replace' as const, commandId: 'old' }
  const body = {
    kind: 'replace' as const,
    branch: 'a',
    guard: 'g',
    range: { view: 'v', firstSegment: 'first', lastSegment: 'third', confirmed: true as const },
    mode: 'summary' as const,
  }
  const span = { mode: body.mode, first: 1, last: 3, records: 6 }
  const draft = { ...command, text: '草稿' }
  let state = input(initial, { type: 'edit', branch: 'a', draft })
  state = input(state, { type: 'compressBegin', ...target, ...command, epoch: 'original' })
  state = input(state, { type: 'compressSubmit', ...target, body, span })
  state = input(state, { type: 'compressCheck', ...target })
  state = input(state, { type: 'compressFinding', ...target, finding: 'absent' })
  state = input(state, { type: 'compressResend', ...target })
  state = input(state, { type: 'compressFail', ...target })
  const pending = pendingCompression(state, 'a', draft)
  assert.ok(pending)
  assert.equal(pending.finding, 'rejected')
  assert.match(compressionNote(pending), /重新确认范围.*6 条/)
  assert.deepEqual(pending.body, body)
  const fresh = { ...draft, commandId: 'new' }
  state = input(state, { type: 'edit', branch: 'a', draft: fresh })
  state = input(state, { type: 'compressDrop', ...target })
  assert.deepEqual(state.drafts.a, fresh)
  assert.deepEqual(state.compressions, {})
  assert.equal(input(state, { type: 'compressAck', ...target }), state)
})

test('压缩提示按原分支和操作核对，过期的失败不覆盖重试，任务消失不等于替换成功', () => {
  const entry = { branch: 'a', operationId: 'op' }
  const failed = { phase: 'failed' as const, attempt: 1, version: 7, error: '第一次失败' }
  const notice = compressionNotice(entry, { current: failed })
  const job = {
    id: 'op',
    branch: 'a',
    kind: 'summary' as const,
    range: { source: 'v', first: 'f', last: 'l' },
    phase: 'running' as const,
    attempt: 2,
    error: undefined,
  }
  assert.equal(compressionText(notice, { id: 'b', work: undefined }, 6, String), '')
  assert.match(compressionText(notice, { id: 'a', work: undefined }, 6, String), /第一次失败/)
  assert.equal(compressionText(notice, { id: 'a', work: [job] }, 8, String), '')
  assert.equal(compressionText(notice, { id: 'a', work: [] }, 9, String), '')
  const work = [{ ...job, phase: 'failed' as const, error: '重试失败' }]
  assert.match(compressionText(notice, { id: 'a', work }, 9, String), /重试失败/)
  // Cancellation is final even if the window still has the old failed job.
  const cancelled = compressionNotice(entry, { phase: 'cancelled', attempt: 2, version: 7 })
  assert.match(compressionText(cancelled, { id: 'a', work }, 9, String), /已取消压缩/)
  const accepted = compressionNotice(entry, { phase: 'running', version: 7 })
  assert.equal(compressionText(accepted, { id: 'a', work: [] }, 9, String), '已提交摘要压缩。')
})

test('同分支同实例的完整请求在待确认和提交中都复用原操作，范围与条数随提交保存', () => {
  const body = {
    kind: 'replace',
    mode: 'summary',
    branch: 'a',
    guard: 'g',
    range: { view: 'v1', firstSegment: 's1', lastSegment: 's2', confirmed: true },
  } as const
  const other = { ...body, range: { ...body.range, lastSegment: 's1' } }
  const span = { mode: 'summary' as const, first: 1, last: 2, records: 4 }
  let state = input(initial, {
    type: 'compressBegin',
    branch: 'a',
    operationId: 'op1',
    command: 'customReplace',
    commandId: 'c1',
    epoch: 'e1',
  })
  // 尚未记录请求体的读取阶段不参与去重。
  assert.equal(activeCompression(state, 'a', 'e1', body), undefined)
  state = input(state, { type: 'compressSubmit', branch: 'a', operationId: 'op1', body, span })
  assert.deepEqual(state.compressions.op1.span, span)
  // 提交中或回执不明时，同一分支、同一实例、同一请求复用原操作。
  assert.equal(activeCompression(state, 'a', 'e1', body)?.operationId, 'op1')
  state = input(state, { type: 'compressCheck', branch: 'a', operationId: 'op1' })
  assert.equal(activeCompression(state, 'a', 'e1', body)?.operationId, 'op1')
  assert.equal(activeCompression(state, 'a', 'e2', body), undefined)
  assert.equal(activeCompression(state, 'b', 'e1', body), undefined)
  assert.equal(activeCompression(state, 'a', 'e1', other), undefined)
  // 查询、重提和迟到受理都不丢失原范围与条数。
  state = input(state, { type: 'compressFinding', branch: 'a', operationId: 'op1', finding: 'absent' })
  assert.deepEqual(state.compressions.op1.span, span)
  state = input(state, { type: 'compressResend', branch: 'a', operationId: 'op1' })
  assert.deepEqual(state.compressions.op1.span, span)
  assert.equal(activeCompression(state, 'a', 'e1', body)?.operationId, 'op1')
  state = input(state, { type: 'compressAck', branch: 'a', operationId: 'op1' })
  assert.deepEqual(state.compressions, {})
  assert.equal(activeCompression(state, 'a', 'e1', body), undefined)
})
