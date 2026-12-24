import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore, type Material, type Turn } from '../../src/core/index.ts'

async function use(io: Turn, id: string, name: string, args: Record<string, unknown>) {
  await io.respond('', [{ id, name, args }])
  await io.startCall(id)
  return io.invoke(id)
}

test('search_tree 标明同一响应中正文、参数、结果各自的命中和调用编号', async (t) => {
  let turn = 0
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      if (++turn === 1) {
        await io.respond('答复 A123 共用', [
          { id: 'file1', name: 'read', args: { path: 'B456共用.txt' } },
          { id: 'file2', name: 'read', args: { path: 'other.txt' } },
        ])
        for (const id of ['file1', 'file2']) {
          await io.startCall(id)
          await io.finishCall(id, { state: 'done', text: '日志 C789 共用' })
        }
      } else if (turn === 2) {
        for (const term of ['A123', 'b456', 'C789', '共用'])
          await use(io, term, 'search_tree', { term, scope: 'session' })
      } else await io.respond('结束')
    },
  })
  t.after(() => tree.close())
  const to = tree.initialBranchId
  await tree.send({ to, text: '核对' })
  await tree.idle()
  const [, record, search] = await tree.history({ current: to })
  assert.ok(search.calls)
  const hits = search.calls.map((call) => {
    assert.equal(call.state, 'done')
    const [hit] = JSON.parse(call.text ?? '')
    assert.equal(hit.record, record.id)
    assert.equal(hit.locations[0].branch, to)
    return hit
  })
  const text = { field: 'text' }
  const args = { field: 'toolArgs', callId: 'file1' }
  const results = ['file1', 'file2'].map((callId) => ({ field: 'toolResult', callId }))
  assert.deepEqual(
    hits.map((hit) => hit.matches),
    [[text], [args], results, [text, args, ...results]],
  )
  assert.deepEqual(
    hits.slice(0, 3).map((hit) => hit.preview),
    ['答复 A123 共用', '{"path":"B456共用.txt"}', '日志 C789 共用'],
  )
})

test('Agent 查位置和搜索都以本轮输入为当前对话，保留同一记录在省略前的出处', async (t) => {
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      if (io.records.at(-1)?.text !== '核对时间') {
        await io.respond('收到')
        return
      }
      const record = io.records.find((r) => r.text === '周六开幕')?.id
      assert.ok(record)
      await use(io, 'locations', 'read_tree', { target: { locations: record } })
      await use(io, 'search', 'search_tree', { term: '周六开幕', scope: 'session' })
    },
  })
  t.after(() => tree.close())
  const to = tree.initialBranchId
  for (const text of ['会场备选方案', '周六开幕']) {
    await tree.send({ to, text })
    await tree.idle()
  }
  const [first, , event] = await tree.history({ current: to })
  await tree.control({
    branch: to,
    kind: 'replace',
    mode: 'omit',
    guard: await tree.guard(to, 'replace'),
    range: { view: first.source, firstSegment: first.segment, lastSegment: first.segment },
  })
  await tree.idle()
  await tree.send({ to, text: '核对时间' })
  await tree.idle()
  const response = (await tree.history({ current: to })).find((r) => r.calls?.length)
  assert.ok(response?.calls)
  const [locations, hits] = response.calls.map((c) => {
    assert.equal(c.state, 'done')
    assert.ok(c.text)
    return JSON.parse(c.text)
  })
  assert.deepEqual(locations.locations, hits[0].locations)
  const [now, before] = locations.locations
  assert.equal(now.current, true)
  assert.equal(now.record, event.id)
  assert.equal((await tree.history({ source: now.source })).at(-1)?.text, '核对时间')
  assert.equal(before.current, false)
  assert.equal(before.source, first.source)
  assert.ok(before.replacement)
})

test('分叉和查阅历史必须选定一个出处，不能省去、混用或多填选择条件', async (t) => {
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      const [item] = io.records
      if (io.records.length > 1) {
        await io.respond('完成')
        return
      }
      const current = io.branch
      const source = item.source
      const record = item.id
      for (const [i, from] of [{ record }, { current, source }, { current, source, record }].entries())
        await use(io, 'fork-' + i, 'fork_trees_branch', { from })
      const on = { current }
      const span = { first: record, last: record }
      for (const [i, target] of [
        { path: {} },
        { path: { current, contextOf: source } },
        { range: { on } },
        { range: { on, span, through: record } },
        { range: { compression: { latest: 'self', at: source } } },
      ].entries())
        await use(io, 'read-' + i, 'read_tree', { target })
    },
  })
  t.after(() => tree.close())
  const to = tree.initialBranchId
  await tree.send({ to, text: '核对出处' })
  await tree.idle()
  const [, response] = await tree.history({ current: to })
  assert.deepEqual(
    response.calls?.map((c) => c.text),
    Array(8).fill('invalid_arguments'),
  )
  assert.equal((await tree.snapshot()).branches.length, 1)
})

test('工具按实际调用方分叉和投递，只有发起方可查凭据，派生分支不接管调用', async () => {
  const turns: Turn[] = []
  let sent = '',
    child = '',
    source = '',
    auth = '',
    invalid = ''
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      turns.push(io)
      if (turns.length === 1) {
        const response = await io.respond('核查')
        assert.ok(response)
        source = response
        const result = await use(io, 'fork', 'fork_trees_branch', {
          from: { response: 'this' },
          task: '并行核查',
        })
        assert.equal(result.state, 'done')
        const { branchId, messageId } = JSON.parse(result.text)
        child = branchId
        sent = messageId
        invalid = (
          await use(io, 'inject', 'send_to_trees_branch', {
            to: child,
            from: 'fake',
            message: { text: '冒充' },
          })
        ).state
        const status = await use(io, 'lookup', 'check_delivery', { messageId })
        assert.equal(JSON.parse(status.text).state, 'queued')
        await use(io, 'send', 'send_to_trees_branch', { to: child, message: { text: '再核对' } })
      } else if (io.branch === child && io.records.at(-1)?.kind === 'message') {
        auth = (await use(io, 'notmine', 'check_delivery', { messageId: sent })).text
      } else await io.respond('完成')
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '安排工作' })
  await tree.idle()
  assert.ok(child)
  const m = await tree.delivery(sent)
  assert.deepEqual([m.actor, m.from, m.sentAt?.record, m.state], ['agent', a, source, 'written'])
  assert.equal(invalid, 'error')
  assert.match(auth, /not_sender/)
  assert.equal(turns.length, 4)
  const childInput = turns.find((t) => t.branch === child)
  assert.deepEqual(
    childInput?.records.map((r) => r.text),
    ['安排工作', '核查', '并行核查', '再核对'],
  )
  assert.equal(childInput?.records[1].calls?.length, 4)
  await tree.close()
})

test('询问只允许已选证据，引用失效、跨分支摘要与凭据越权不能触发额外模型调用', async () => {
  const materials: Material[] = []
  const answers: string[] = []
  let b = '',
    count = 0
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      if (count++ === 0 || count > 2) {
        await io.respond('回答')
        return
      }
      const id = io.records[0].id
      const area = { on: { current: b }, span: { first: id, last: id } }
      for (const [i, args] of [
        area,
        area,
        { on: { current: b }, span: { first: 'absent', last: id } },
      ].entries()) {
        answers.push(
          (await use(io, 'ask' + i, 'ask_context', { range: args, question: '用户原话？' })).text,
        )
      }
      answers.push(
        (await use(io, 'cross', 'send_to_trees_branch', { to: b, message: { range: area } })).text,
      )
      answers.push(
        (
          await use(io, 'ok', 'send_to_trees_branch', {
            to: b,
            message: { range: { on: { current: io.branch }, span: { first: id, last: id } } },
          })
        ).text,
      )
    },
    async generate(m) {
      materials.push(m)
      if (m.purpose === 'send') return '已发送'
      return JSON.stringify({
        answer: '选区内',
        evidence: [materials.length === 1 ? m.selection[0] : 'fake'],
      })
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '原话' })
  await tree.idle()
  const records = await tree.history({ current: a })
  b = (await tree.fork({ from: { current: a, record: records[1].id } })).branchId
  await tree.send({ to: a, text: '询问' })
  await tree.idle()
  assert.deepEqual(
    materials.map((m) => m.records.map((r) => r.text)),
    [['原话'], ['原话'], ['原话']],
  )
  assert.match(answers[0], /选区内/)
  const reply = JSON.parse(answers[0])
  assert.deepEqual(reply.evidencePoints, [{ source: reply.source, record: records[0].id }])
  const proof = await tree.fork({ from: reply.evidencePoints[0] })
  assert.deepEqual(
    (await tree.history({ current: proof.branchId })).map((r) => r.id),
    [records[0].id],
  )
  assert.match(answers[1], /invalid_evidence/)
  assert.match(answers[2], /outside_range/)
  assert.match(answers[3], /not_own_history/)
  const delivery = await tree.delivery(JSON.parse(answers[4]).messageId)
  assert.equal(delivery.reference?.first, records[0].node)
  assert.equal(delivery.state, 'written')
  await tree.close()
})

test('压缩本次响应须单独成批，替换后写回原工具成功结果，旧分支仍能核对', async () => {
  const turns: Turn[] = [],
    materials: Material[] = []
  let b = '',
    old = '',
    one = ''
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      turns.push(io)
      if (turns.length === 1) {
        const args = { selection: { response: 'this' } }
        await io.respond('先检查', [
          { id: 'x', name: 'compress_context', args },
          { id: 'y', name: 'list_trees_branches', args: {} },
        ])
        for (const id of ['x', 'y']) {
          await io.startCall(id)
          await io.invoke(id)
        }
      } else if (turns.length === 2) {
        const record = await io.respond('核对得到 42')
        assert.ok(record)
        old = record
        b = (await tree.fork({ from: { current: io.branch, record } })).branchId
        const result = await use(io, 'single', 'compress_context', {
          selection: { response: 'this' },
          operation: { focus: '数值' },
        })
        one = result.state
      } else await io.respond('完成')
    },
    async generate(m) {
      materials.push(m)
      return '摘要 42'
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '起点' })
  await tree.idle()
  assert.equal(turns[1].records[1].calls?.[0].state, 'error')
  assert.equal(one, 'done')
  assert.equal(materials.length, 1)
  assert.deepEqual(
    materials[0].records.map((r) => [r.text, r.calls]),
    [['核对得到 42', undefined]],
  )
  assert.deepEqual(materials[0].selection, [old])
  assert.equal(turns[2].records.at(-1)?.text, '摘要 42')
  const original = (await tree.history({ current: b })).at(-1)
  assert.equal(original?.calls?.[0].state, 'done')
  assert.equal(original?.id, old)
  await tree.close()
})

test('工具返回的区间出处跨查询沿用，不能用受限出处要求整段前缀，显式扩展才可问', async () => {
  const answers: string[] = []
  const results: string[][] = []
  let task = 0,
    untrusted = ''
  const tree = await createTreesCore({
    model: 'demo',
    async generate(m) {
      results.push(m.records.map((r) => r.id))
      return JSON.stringify({ answer: '原话', evidence: m.selection })
    },
    async execute(io) {
      if (++task !== 3) {
        await io.respond('已收到')
        return
      }
      const [first, , third, fourth] = io.records
      const range = { on: { current: io.branch }, span: { first: third.id, last: fourth.id } }
      const hit = await use(io, 'lookup', 'search_tree', { scope: { range }, term: '中段' })
      const source = JSON.parse(hit.text)[0].locations[0].source
      untrusted = source
      for (const on of [{ source }, { contextOf: source }]) {
        const read = await use(io, 'read' + answers.length, 'read_tree', { target: { path: on } })
        answers.push(
          JSON.parse(read.text)
            .lines.map((r: { text: string }) => r.text)
            .join(','),
        )
        const ask = await use(io, 'ask' + answers.length, 'ask_context', {
          range: { on, through: third.id },
          question: '原话？',
        })
        answers.push(ask.state === 'done' ? JSON.parse(ask.text).answer : ask.text)
      }
      answers.push(
        (await use(io, 'new', 'fork_trees_branch', { from: { source, record: first.id } })).state,
      )
    },
  })
  const a = tree.initialBranchId
  for (const text of ['开头', '中段', '结尾']) {
    await tree.send({ to: a, text })
    await tree.idle()
  }
  const lines = await tree.history({ current: a })
  assert.deepEqual(answers, [
    '中段,已收到',
    'outside_range',
    '开头,已收到,中段,已收到,结尾',
    '原话',
    'error',
  ])
  assert.deepEqual(results, [lines.slice(0, 3).map((r) => r.id)])
  assert.equal((await tree.history({ source: untrusted })).length, 2)
  assert.equal((await tree.snapshot()).branches.length, 1)
  await tree.close()
})
for (const mode of ['summary', 'omit'] as const) {
  test('替换提交后立刻停止，原响应补齐成功，继承者只看到一份结果 · ' + mode, async () => {
    let stopGuard = '',
      peer = '',
      old = '',
      generated = 0
    const seen: string[] = []
    const inputs: Turn[] = []
    const tree = await createTreesCore({
      model: 'demo',
      async execute(io) {
        inputs.push(io)
        if (inputs.length > 1) {
          await io.respond('继续')
          return
        }
        const record = await io.respond('工具之前')
        assert.ok(record)
        old = record
        peer = (await tree.fork({ from: { current: io.branch, record } })).branchId
        stopGuard = await tree.guard(io.branch, 'stop')
        await use(io, 'last', 'compress_context', {
          selection: { response: 'this' },
          operation: { mode },
        })
      },
      async generate() {
        generated++
        return '提要'
      },
    })
    const a = tree.initialBranchId
    let stop: Promise<unknown> | undefined
    tree.subscribe((change) => {
      if (!change.events.some((e) => e.table === 'replacements')) return
      // Both reads capture the just-published state, before the queued stop.
      const pair = Promise.all([tree.history({ current: a }), tree.history({ current: peer })])
      stop = tree.control({ branch: a, kind: 'stop', guard: stopGuard }).then(async () => {
        const [left, right] = await pair
        seen.push(left.at(-1)?.kind ?? '', right.at(-1)?.calls?.[0].state ?? '')
      })
    })
    await tree.send({ to: a, text: '整理' })
    await tree.idle()
    assert.ok(stop)
    await stop
    assert.deepEqual(seen, [mode, 'running'])
    const original = (await tree.history({ current: peer })).at(-1)
    assert.equal(original?.id, old)
    assert.equal(original?.interrupted, true)
    assert.equal(original?.calls?.length, 1)
    assert.equal(original.calls[0].state, 'done')
    assert.equal(JSON.parse(original.calls[0].text ?? '{}').mode, mode)
    assert.equal((await tree.snapshot()).branches[0].stopped, 'user_stop')
    await tree.control({ branch: a, kind: 'continue', guard: await tree.guard(a, 'continue') })
    await tree.send({ to: peer, text: '重新检查' })
    await tree.idle()
    assert.equal((await tree.replacements(a)).length, 1)
    assert.equal(generated, mode === 'summary' ? 1 : 0)
    assert.equal(inputs.length, 3)
    assert.ok(inputs.some((io) => io.records.at(-1)?.kind === mode))
    assert.deepEqual(
      inputs.find((io) => io.branch === peer)?.records.find((r) => r.id === old)?.calls,
      original.calls,
    )
    await tree.close()
  })
}

test('询问超限时说明所选区间和估算，自行缩小前不发出请求，缺参、冲突或越界不取材', async () => {
  const answers: string[] = [],
    taken: Material[] = []
  let other = '',
    blank = '',
    own = '',
    turns = 0
  const tree = await createTreesCore({
    model: 'm',
    measure(p) {
      return p.purpose === 'question' ? { input: p.records.length * 60, window: 140, reserve: 40 } : {}
    },
    async generate(m) {
      taken.push(m)
      return JSON.stringify({ answer: '有记录', evidence: m.selection })
    },
    async execute(io) {
      if (turns++ !== 1) {
        await io.respond('答')
        return
      }
      own = io.records[0].id
      const range = { on: { current: other }, span: { first: foreign[0].id, last: foreign[1].id } }
      const question = '原话是什么？'
      for (const [i, args] of [
        { range },
        { range, question: '   ' },
        { range: { ...range, through: foreign[0].id }, question },
        { range: { ...range, span: { first: foreign[0].id, last: own } }, question },
        {
          range: { on: { current: other }, span: { first: foreign[1].id, last: foreign[0].id } },
          question,
        },
        { range: { source: 'missing' }, question },
        { range: { source: blank }, question },
        { range, question },
        { range: { on: { current: other }, through: foreign[0].id }, question },
      ].entries())
        answers.push((await use(io, 'ask-' + i, 'ask_context', args)).text)
    },
  })
  const main = tree.initialBranchId
  other = (await tree.fork({ from: { start: main } })).branchId
  const empty = (await tree.snapshot()).branches.find((b) => b.id === other)
  assert.ok(empty)
  blank = empty.source
  await tree.send({ to: other, text: '超限材料不应放入错误说明' })
  await tree.idle()
  const foreign = await tree.history({ current: other })
  await tree.send({ to: main, text: '询问其他分支' })
  await tree.idle()
  assert.deepEqual(
    taken.map((m) => m.selection),
    [[foreign[0].id]],
  )
  assert.deepEqual(
    answers.slice(0, 7).map((a) => a.split(':')[0]),
    [
      'invalid_arguments',
      'invalid_arguments',
      'invalid_arguments',
      'outside_range',
      'outside_range',
      'missing_sources',
      'empty_range',
    ],
  )
  assert.match(answers[7], /^material_too_large: /)
  assert.deepEqual(JSON.parse(answers[7].slice('material_too_large: '.length)), {
    first: foreign[0].id,
    last: foreign[1].id,
    count: 2,
    input: 120,
    limit: 100,
  })
  assert.deepEqual(JSON.parse(answers[8]).evidence, [foreign[0].id])
  assert.deepEqual(await tree.history({ current: other }), foreign)
  assert.equal((await tree.snapshot()).branches.length, 2)
  await tree.close()
})

test('询问另一分支进行中的响应只使用当时已落账的部分，之后可另行询问完整结果', async () => {
  const started = Promise.withResolvers<string>(),
    finish = Promise.withResolvers<void>(),
    firstSelection = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>(),
    recorded = Promise.withResolvers<void>()
  const samples: Material[] = [],
    answers: string[] = []
  let worker = '',
    record = '',
    asked = false
  const tree = await createTreesCore({
    model: 'm',
    async generate(m) {
      samples.push(m)
      if (samples.length === 1) {
        firstSelection.resolve()
        await resume.promise
      }
      return JSON.stringify({ answer: m.records[0].text, evidence: m.selection })
    },
    async execute(io) {
      if (io.branch === worker) {
        if (io.records.at(-1)?.kind === 'message') {
          const id = await io.respond('正在查', [{ id: 'log', name: 'read', args: {} }])
          await io.startCall('log')
          if (id) started.resolve(id)
          await finish.promise
          await io.finishCall('log', { state: 'done', text: '第二次才可见' })
        } else {
          await io.respond('已完成')
          recorded.resolve()
        }
      } else if (!asked) {
        asked = true
        for (const id of ['first', 'second']) {
          answers.push(
            (
              await use(io, id, 'ask_context', {
                question: '结果是什么？',
                range: { on: { current: worker }, span: { first: record, last: record } },
              })
            ).text,
          )
        }
      } else await io.respond('无其他操作')
    },
  })
  const main = tree.initialBranchId
  worker = (await tree.fork({ from: { start: main } })).branchId
  await tree.send({ to: worker, text: '检查' })
  record = await started.promise
  await tree.send({ to: main, text: '查看进度' })
  await firstSelection.promise
  finish.resolve()
  await recorded.promise
  resume.resolve()
  await tree.idle()
  assert.deepEqual(
    answers.map((x) => JSON.parse(x).inProgress),
    [[record], []],
  )
  assert.equal(samples.length, 2)
  const [live, done] = samples.map((s) => s.records[0])
  assert.equal(live.inProgress, true)
  assert.equal(live.calls?.[0].state, 'running')
  assert.doesNotMatch(JSON.stringify(samples[0]), /第二次才可见/)
  assert.equal(done.inProgress, undefined)
  assert.equal(done.calls?.[0].text, '第二次才可见')
  assert.deepEqual(
    samples.map((s) => s.selection),
    [[record], [record]],
  )
  await tree.close()
})

test('同段内的两次工具响应可以主动省略，按原出处再问或分叉，前次压缩跳过省略', async () => {
  const inputs: Material[] = [],
    results: string[] = []
  let reads = 0
  const tree = await createTreesCore({
    model: 'm',
    async generate(m) {
      inputs.push(m)
      if (m.purpose === 'question') return JSON.stringify({ answer: '已检查', evidence: m.selection })
      return m.focus ?? '摘要'
    },
    async execute(io) {
      const last = io.records.at(-1)?.text
      if (last === '查代码' || last === '查到一处') {
        const id = 'file-' + ++reads
        await io.respond(reads === 1 ? '查到一处' : '另一个文件', [
          { id, name: 'read', args: { path: id } },
        ])
        await io.startCall(id)
        await io.finishCall(id, { state: 'done', text: '结果' + reads })
      } else if (last === '省略') {
        const [one, two] = io.records.filter((r) => r.calls?.some((c) => c.name === 'read'))
        const call = await use(io, 'omit', 'compress_context', {
          selection: { first: one.id, last: two.id },
          operation: { mode: 'omit' },
        })
        results.push(call.state)
      } else if (last === '核实') {
        const note = io.records.find((r) => r.kind === 'omit')
        if (!note) return
        const original = await use(io, 'raw', 'read_tree', {
          target: { range: { originalOf: note.id } },
        })
        const { lines, source } = JSON.parse(original.text)
        const record = lines[1].id
        results.push(
          (await use(io, 'invalid', 'fork_trees_branch', { from: { current: io.branch, record } })).text,
        )
        results.push((await use(io, 'copy', 'fork_trees_branch', { from: { source, record } })).text)
        const ranges = [
          { on: { current: io.branch }, span: { first: note.id, last: note.id } },
          { originalOf: note.id },
        ]
        for (const [n, range] of ranges.entries())
          results.push(
            (await use(io, 'ask-' + n, 'ask_context', { range, question: '能确认什么？' })).state,
          )
      } else await io.respond('完成')
    },
  })
  const a = tree.initialBranchId
  const send = async (text: string) => {
    await tree.send({ to: a, text })
    await tree.idle()
  }
  const compressTail = async (focus: string) => {
    const lines = await tree.history({ current: a }),
      tail = lines[lines.length - 1]
    await tree.control({
      kind: 'replace',
      branch: a,
      mode: 'summary',
      focus,
      guard: await tree.guard(a, 'replace'),
      range: { view: tail.source, firstSegment: tail.segment, lastSegment: tail.segment },
    })
    await tree.idle()
    return lines.filter((r) => r.segment === tail.segment).map((r) => r.id)
  }
  await send('初始任务')
  const first = await compressTail('第一次')
  await send('查代码')
  const before = await tree.history({ current: a })
  assert.equal(before[2].segment, before[3].segment)
  await send('省略')
  assert.deepEqual(results, ['done'])
  assert.equal(inputs.length, 1)
  const note = (await tree.history({ current: a }))[2]
  assert.equal(note.kind, 'omit')
  for (const r of before.slice(2, 4))
    assert.deepEqual((await tree.read({ record: r.id })).record?.calls, r.calls)
  await send('核实')
  assert.match(results[1], /record_replaced/)
  assert.match(results[1], /read_tree.*locations/)
  assert.doesNotMatch(results[1], /\p{Script=Han}/u)
  const copy = JSON.parse(results[2]).branchId
  assert.deepEqual(
    (await tree.history({ current: copy })).map((r) => r.id),
    before.slice(0, 4).map((r) => r.id),
  )
  assert.deepEqual(results.slice(3), ['done', 'done'])
  assert.deepEqual(
    inputs.slice(1).map((m) => m.selection),
    [[note.id], [before[2].id, before[3].id]],
  )
  assert.deepEqual(
    inputs[2].records.map((r) => r.calls?.[0].text),
    ['结果1', '结果2'],
  )
  await send('新结论')
  const last = await compressTail('第二次')
  const latest = await tree.read({ range: { compression: { latest: 'self' } } }, a)
  assert.ok(latest.compression)
  assert.deepEqual(
    latest.lines?.map((r) => r.id),
    last,
  )
  const previous = await tree.read({ range: { compression: { previousOf: latest.compression } } }, a)
  assert.deepEqual(
    previous.lines?.map((r) => r.id),
    first,
  )
  assert.equal(reads, 2)
  assert.equal((await tree.snapshot()).branches.length, 2)
  await tree.close()
})

test('查询分支用 current 标出调用方自己的分支，其他分支为 false', async (t) => {
  const lists = new Map<string, { branch: string; current: boolean }[]>()
  const tree = await createTreesCore({
    model: 'm',
    async execute(io) {
      if (io.records.at(-1)?.text === '查分支') {
        const result = await use(io, 'list', 'list_trees_branches', {})
        lists.set(io.branch, JSON.parse(result.text))
      } else await io.respond('好')
    },
  })
  t.after(() => tree.close())
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '起点' })
  await tree.idle()
  const [, reply] = await tree.history({ current: a })
  const b = (await tree.fork({ from: { current: a, record: reply.id }, name: '复核' })).branchId
  for (const branch of [a, b]) {
    await tree.send({ to: branch, text: '查分支' })
    await tree.idle()
  }
  const flags = (branch: string) =>
    Object.fromEntries(lists.get(branch)?.map((x) => [x.branch, x.current]) ?? [])
  assert.deepEqual(flags(a), { [a]: true, [b]: false })
  assert.deepEqual(flags(b), { [a]: false, [b]: true })
})
