import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createTreesCore,
  type Material,
  type Projection,
  type Tree,
  type Turn,
} from '../../src/core/index.ts'

function size(p: Projection) {
  const input = p.records.reduce(
    (n, r) => n + r.text.length + (r.calls ?? []).reduce((n, c) => n + (c.text ?? '').length, 0),
    0,
  )
  return { input, limit: p.purpose === 'task' && p.model === 'small' ? 10 : 1000, exact: true }
}
async function act(tree: Tree, branch: string, kind: 'stop' | 'drain' | 'continue') {
  await tree.control({ branch, kind, guard: await tree.guard(branch, kind) })
}

test('上下文用量只计当前模型将收到的内容，压缩后重算，测量不推进队列', async (t) => {
  const tree = await createTreesCore({
    model: 'large',
    measure(p) {
      return { input: 10 + size(p).input, window: p.model === 'large' ? 200 : 100, reserve: 20 }
    },
    async execute(io) {
      await io.respond('答复')
    },
    async generate() {
      return '摘要'
    },
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: 'abcd' })
  await tree.idle()
  assert.deepEqual(await tree.contextUsage(branch), { input: 16, window: 200, reserve: 20 })
  const [line] = await tree.history({ current: branch })
  await tree.control({
    kind: 'replace',
    branch,
    mode: 'summary',
    range: { view: line.source, firstSegment: line.segment, lastSegment: line.segment },
    guard: await tree.guard(branch, 'replace'),
  })
  await tree.idle()
  await tree.control({ kind: 'model', branch, model: 'small', guard: await tree.guard(branch, 'model') })
  await act(tree, branch, 'stop')
  await tree.send({ to: branch, text: '排队的下一条' })
  const before = await tree.snapshot()
  assert.equal(before.branches[0].queue.length, 1)
  assert.deepEqual(await tree.contextUsage(branch), { input: 12, window: 100, reserve: 20 })
  assert.deepEqual(await tree.snapshot(), before)
})
async function deliver(messages: string[]) {
  const seen: string[][] = [],
    ids: string[] = []
  let to = ''
  const tree = await createTreesCore({
    model: 'large',
    measure: size,
    async execute(io) {
      if (io.branch === to) {
        seen.push(io.records.filter((x) => x.kind === 'message').map((r) => r.text))
        await io.respond('好')
        return
      }
      if (io.records.length > 1) {
        await io.respond('已投递')
        return
      }
      for (const [i, text] of messages.entries()) {
        const id = 's' + i
        await io.respond('', [{ name: 'send_to_trees_branch', id, args: { to, message: { text } } }])
        await io.startCall(id)
        const output = await io.invoke(id)
        ids.push(JSON.parse(output.text).messageId)
      }
    },
  })
  const a = tree.initialBranchId
  to = (await tree.fork({ from: { start: a }, model: 'small' })).branchId
  await act(tree, to, 'stop')
  await tree.send({ to: a, text: '投递' })
  await tree.idle()
  if ((await tree.snapshot()).branches.find((x) => x.id === to)?.actions.some((x) => x.kind === 'drain'))
    await act(tree, to, 'drain')
  await tree.idle()
  const b = async () => {
    const target = (await tree.snapshot()).branches.find((x) => x.id === to)
    assert.ok(target)
    return target
  }
  return { tree, to, b, seen, ids }
}
test('整批刚好能放下一次写入；队列自身超限只可明确确认连续前缀，追加令旧确认失效', async () => {
  const normal = await deliver(['1234', '567890'])
  assert.deepEqual(normal.seen, [['1234', '567890']])
  await normal.tree.close()
  const { tree, to, b, ids, seen } = await deliver(['1234', '5678', '9012'])
  assert.equal((await b()).state, 'stopped')
  assert.deepEqual((await b()).overflow?.prefix, ids.slice(0, 2))
  assert.deepEqual(seen, [])
  await assert.rejects(tree.guard(to, 'acceptReference', ids[0]), /stale_action/)
  const cmd = {
    kind: 'processPrefix',
    branch: to,
    messages: ids.slice(0, 2),
    guard: await tree.guard(to, 'processPrefix'),
  } as const
  await assert.rejects(tree.control({ ...cmd, messages: [ids[1]] }), /not_prefix/)
  const extra = await tree.send({ to, text: '补' })
  await assert.rejects(tree.control(cmd), /stale_action/)
  await tree.control({ ...cmd, guard: await tree.guard(to, 'processPrefix') })
  await tree.idle()
  assert.deepEqual(seen, [['1234', '5678']])
  assert.deepEqual((await b()).queue, [ids[2], extra.messageId])
  assert.ok((await tree.delivery(ids[0])).receivedAt)
  assert.equal((await tree.delivery(ids[2])).state, 'queued')
  assert.equal((await b()).overflow, undefined)
  await tree.close()
})

test('分支直接投递的附件数量、单文件大小和重复 ID 在入队前检查', async (t) => {
  const tree = await createTreesCore({
    model: 'fixture',
    async execute(io) {
      await io.respond('收到')
    },
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  const { branchId: to } = await tree.fork({ from: { start: branch } })
  await act(tree, to, 'stop')
  const file = {
    id: 'file',
    name: '合成.txt',
    kind: 'text' as const,
    size: 16 * 1024 * 1024,
    mime: 'text/plain',
  }
  const files = Array.from({ length: 20 }, (_, i) => ({ ...file, id: 'f' + i }))
  const send = async (attachments: typeof files) =>
    tree.control({
      kind: 'sendDirect',
      branch,
      to,
      text: '',
      attachments,
      guard: await tree.guard(branch, 'sendDirect'),
    })
  await assert.rejects(send([...files, file]), /invalid_attachment/)
  await assert.rejects(send([{ ...file, size: file.size + 1 }]), /invalid_attachment/)
  await assert.rejects(send([file, file]), /invalid_attachment/)
  await send(files)
  const queue = (await tree.snapshot()).branches.find((b) => b.id === to)?.queue
  assert.equal(queue?.length, 1)
  assert.deepEqual((await tree.delivery(queue?.[0] ?? '')).attachments, files)
})

for (const size of [5, 11]) {
  test(`带附件的 Agent 消息按原始字节限额检查，引用仅替换正文 · ${size} 字节`, async (t) => {
    const file = { id: 'screen', name: '图.png', kind: 'image' as const, size, mime: 'image/png' }
    let to = ''
    const tree = await createTreesCore({
      model: 'large',
      maxBatchBytes: (model) => (model === 'small' ? 10 : undefined),
      lookupAttachment: (id) => (id === file.id ? file : undefined),
      async execute(io) {
        if (io.branch === to || io.records.length > 1) {
          await io.respond('已确认')
          return
        }
        const args = { to, message: { text: '123456', attachments: [file.id] } }
        await io.respond('', [{ name: 'send_to_trees_branch', id: 'forward', args }])
        await io.startCall('forward')
        await io.invoke('forward')
      },
    })
    t.after(() => tree.close())
    const from = tree.initialBranchId
    to = (await tree.fork({ from: { start: from }, model: 'small' })).branchId
    await tree.send({ to: from, text: '发送' })
    await tree.idle()
    const b = (await tree.snapshot()).branches.find((branch) => branch.id === to)
    assert.ok(b?.overflow)
    assert.equal(b.overflow.input, 6 + size)
    const [messageId] = b.queue
    assert.deepEqual((await tree.delivery(messageId)).attachments, [file])
    if (size > 10) {
      assert.equal(b.overflow.referenceId, undefined)
      await assert.rejects(tree.guard(to, 'acceptReference', messageId), /stale_action/)
      assert.equal((await tree.delivery(messageId)).state, 'queued')
      return
    }
    assert.equal(b.overflow.referenceId, messageId)
    await tree.control({
      kind: 'acceptReference',
      confirmed: true,
      branch: to,
      messageId,
      guard: await tree.guard(to, 'acceptReference', messageId),
    })
    await tree.idle()
    const [line] = await tree.history({ current: to })
    assert.equal(line.text, '原文引用')
    assert.deepEqual(line.attachments, [file])
    assert.equal((await tree.delivery(messageId)).text, '123456')
  })
}

test('队首 Agent 消息单条超限显式接收原文引用，不越过、不重发，凭据仍可核对', async () => {
  const { tree, to, b, seen, ids } = await deliver(['12345678901', '短任务'])
  assert.equal((await b()).overflow?.referenceId, ids[0])
  const old = await tree.guard(to, 'acceptReference', ids[0])
  const cmd = {
    branch: to,
    kind: 'acceptReference',
    confirmed: true,
    guard: old,
    messageId: ids[0],
    operationId: 'receive',
  } as const
  await assert.rejects(tree.control({ ...cmd, confirmed: false as true }), /confirmation_required/)
  const got = await tree.control(cmd)
  assert.deepEqual(await tree.control(cmd), got)
  await assert.rejects(tree.control({ ...cmd, operationId: 'another' }), /stale_action/)
  await tree.idle()
  const message = await tree.delivery(ids[0])
  assert.equal(message.state, 'written')
  assert.ok(message.receivedAt)
  assert.equal(message.receivedAs, 'reference')
  assert.equal(message.text, '12345678901')
  assert.deepEqual((await b()).queue, [])
  assert.deepEqual(seen, [['原文引用'], ['原文引用', '短任务']])
  const [line] = await tree.history({ current: to })
  assert.equal(line.attachment?.characters, 11)
  assert.equal(message.receivedAt.record, line.id)
  assert.equal((await tree.search({ scope: { current: to }, term: '12345' }))[0].record, line.id)
  await tree.close()
})
test('仅估计超限时不能分批或改用引用，若是用户过大只能主动取消', async () => {
  for (const exact of [true, false]) {
    const tree = await createTreesCore({
      model: 'small',
      measure: (p) => ({ ...size(p), exact }),
      async execute() {
        throw Error('should not run')
      },
    })
    const a = tree.initialBranchId
    const receipt = await tree.send({ to: a, text: '12345678901' })
    await tree.idle()
    const b = (await tree.snapshot()).branches[0]
    assert.equal(b.stopped, exact ? 'queue_overflow' : 'capacity_exceeded')
    assert.equal(
      b.actions.some((x) => x.kind === 'acceptReference' || x.kind === 'processPrefix'),
      false,
    )
    await tree.control({
      kind: 'cancelDelivery',
      branch: a,
      messageId: receipt.messageId,
      guard: await tree.guard(a, 'cancelDelivery', receipt.messageId),
    })
    assert.equal((await tree.delivery(receipt.messageId)).state, 'cancelled')
    await tree.close()
  }
})

test('自动摘要只读已完成的前缀和全背景，真正节省空间才提交，保留最新记录及原文', async () => {
  const turns: Turn[] = [],
    materials: Material[] = []
  const tree = await createTreesCore({
    model: 'm',
    measure: (p) => ({ ...size(p), limit: 100 }),
    async execute(io) {
      turns.push(io)
      await io.respond('回应')
    },
    async generate(m) {
      materials.push(m)
      return '早期结果'
    },
  })
  const a = tree.initialBranchId
  for (const text of ['a'.repeat(43), 'b'.repeat(27), 'c'.repeat(28)]) {
    await tree.send({ to: a, text })
    await tree.idle()
  }
  assert.equal(materials.length, 1)
  assert.equal(materials[0].purpose, 'automatic')
  assert.equal(materials[0].records.length, 4)
  assert.ok(materials[0].selection.length < 4)
  assert.equal(turns.length, 3)
  const current = turns[2].records
  assert.equal(current[0].kind, 'summary')
  assert.equal(current.at(-1)?.text, 'c'.repeat(28))
  const [entry] = await tree.replacements(a)
  assert.equal(entry.automatic, true)
  assert.equal((await tree.history({ source: entry.before }))[0].text, 'a'.repeat(43))
  await tree.close()
})

test('自动摘要候选因手动替换、取消唯一任务、切模型而作废，迟到内容不进入历史', async () => {
  for (const action of ['manual', 'cancel', 'switch']) {
    const started = Promise.withResolvers<void>(),
      release = Promise.withResolvers<string>()
    const tree = await createTreesCore({
      model: 'm',
      measure: (p) => ({ ...size(p), limit: p.model === 'm' ? 100 : 1000 }),
      async execute(io) {
        await io.respond('回复')
      },
      async generate() {
        started.resolve()
        return release.promise
      },
    })
    const a = tree.initialBranchId
    await tree.send({ to: a, text: 'a'.repeat(72) })
    await tree.idle()
    const [one] = await tree.history({ current: a })
    const next = await tree.send({ to: a, text: 'b'.repeat(22) })
    await started.promise
    assert.ok((await tree.snapshot()).branches[0].automatic)
    if (action === 'manual')
      await tree.control({
        kind: 'replace',
        branch: a,
        mode: 'omit',
        range: { view: one.source, firstSegment: one.segment, lastSegment: one.segment },
        guard: await tree.guard(a, 'replace'),
      })
    if (action === 'cancel')
      await tree.control({
        kind: 'cancelDelivery',
        branch: a,
        messageId: next.messageId,
        guard: await tree.guard(a, 'cancelDelivery', next.messageId),
      })
    if (action === 'switch')
      await tree.control({
        kind: 'model',
        branch: a,
        model: 'large',
        guard: await tree.guard(a, 'model'),
      })
    await tree.idle()
    release.resolve('迟到')
    assert.equal((await tree.snapshot()).branches[0].automatic, undefined)
    assert.equal(
      (await tree.replacements(a)).some((x) => x.automatic),
      false,
    )
    assert.equal(
      (await tree.delivery(next.messageId)).state,
      action === 'cancel' ? 'cancelled' : 'written',
    )
    await tree.close()
  }
})
test('自动摘要没有节约或完整背景放不下时不改路径，不循环调用', async () => {
  for (const full of [false, true]) {
    let count = 0
    const tree = await createTreesCore({
      model: 'm',
      measure: (p) => ({ ...size(p), limit: p.purpose === 'task' || !full ? 100 : 54 }),
      async execute(io) {
        await io.respond('回复')
      },
      async generate() {
        count++
        return '更长'.repeat(80)
      },
    })
    const a = tree.initialBranchId
    await tree.send({ to: a, text: 'a'.repeat(68) })
    await tree.idle()
    const before = await tree.history({ current: a })
    const next = await tree.send({ to: a, text: 'b'.repeat(22) })
    await tree.idle()
    assert.equal(count, full ? 0 : 1)
    assert.equal((await tree.snapshot()).branches[0].stopped, full ? 'material_too_large' : 'no_savings')
    assert.deepEqual(await tree.history({ current: a }), before)
    assert.equal((await tree.delivery(next.messageId)).state, 'queued')
    await tree.close()
  }
})
test('某分支正常使用后才可省略这页，共享历史及另一个分支的请求仍带正文', async () => {
  const inputs: Turn[] = []
  let child = ''
  const page = '日志'.repeat(300) + 'E104'
  const tree = await createTreesCore({
    model: 'm',
    measure: (p) => ({ ...size(p), limit: 850 }),
    async execute(io) {
      inputs.push(io)
      if (inputs.length === 1) {
        const record = await io.respond('', [{ id: 'read1', name: 'read', args: {} }])
        assert.ok(record)
        child = (await tree.fork({ from: { current: io.branch, record } })).branchId
        await io.startCall('read1')
        await io.finishCall('read1', { state: 'done', text: page })
      } else await io.respond('已读')
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '检查' })
  await tree.idle()
  await tree.send({ to: a, text: 'x'.repeat(180) })
  await tree.idle()
  await tree.send({ to: child, text: '核对' })
  await tree.idle()
  assert.equal(inputs[1].records[1].calls?.[0].text, page)
  assert.equal(inputs[2].records[1].calls?.[0].omitted, true)
  assert.equal(inputs[3].records[1].calls?.[0].text, page)
  assert.equal((await tree.history({ current: a }))[1].calls?.[0].text, page)
  assert.equal((await tree.search({ scope: { current: a }, term: 'E104' })).length, 1)
  await tree.close()
})
test('压缩到本次响应时，旧页继续采用省略提示，原文问答仍读保存版本', async () => {
  let count = 0
  const materials: Material[] = []
  const tree = await createTreesCore({
    model: 'm',
    measure: (p) => ({ ...size(p), limit: 850 }),
    async generate(m) {
      materials.push(m)
      return m.purpose === 'question'
        ? JSON.stringify({ answer: 'E104', evidence: [m.selection[0]] })
        : '一份提要'
    },
    async execute(io) {
      count++
      if (count === 1) {
        await io.respond('', [{ id: 'log', name: 'read', args: {} }])
        await io.startCall('log')
        await io.finishCall('log', { state: 'done', text: '日志'.repeat(300) + 'E104' })
      } else if (count === 3) {
        await io.respond('整理', [
          {
            id: 'zip',
            name: 'compress_context',
            args: { selection: { first: io.records[1].id, through: 'this' } },
          },
        ])
        await io.startCall('zip')
        await io.invoke('zip')
      } else if (count === 4) {
        const note = io.records.find((r) => r.kind === 'summary')
        if (!note?.reference) return
        const log = (await tree.history({ source: note.reference.source }))[0].id
        await io.respond('回查', [
          {
            id: 'ask',
            name: 'ask_context',
            args: {
              range: { originalOf: note.id, part: { first: log, last: log } },
              question: '错误码',
            },
          },
        ])
        await io.startCall('ask')
        await io.invoke('ask')
      } else await io.respond('已读')
    },
  })
  const to = tree.initialBranchId
  await tree.send({ to, text: '读' })
  await tree.idle()
  await tree.send({ to, text: 'x'.repeat(180) })
  await tree.idle()
  assert.equal(materials[0]?.purpose, 'summary')
  const first = materials[0].records[0]
  assert.equal(first.calls?.[0].omitted, true)
  assert.match(first.calls?.[0].text ?? '', /omitted.*read_tree.*record.*result/)
  assert.doesNotMatch(JSON.stringify(materials[0].records), /E104/)
  assert.equal(materials[1]?.purpose, 'question')
  assert.match(materials[1].records[0].calls?.[0].text ?? '', /E104/)
  await tree.close()
})

test('容量投影与执行输入带当前分支名，改名后下一次请求使用新名称', async (t) => {
  const measured: (string | undefined)[] = []
  const executed: (string | undefined)[] = []
  const tree = await createTreesCore({
    model: 'm',
    measure(p) {
      if (p.purpose === 'task' && p.branchName && !measured.includes(p.branchName))
        measured.push(p.branchName)
      return {}
    },
    async execute(io) {
      executed.push(io.branchName)
      await io.respond('好')
    },
  })
  t.after(() => tree.close())
  const branch = tree.initialBranchId
  await tree.send({ to: branch, text: '起点' })
  await tree.idle()
  await tree.control({
    branch,
    kind: 'rename',
    name: '复核',
    guard: await tree.guard(branch, 'rename'),
  })
  await tree.send({ to: branch, text: '下一步' })
  await tree.idle()
  assert.deepEqual(executed, ['起始分支', '复核'])
  assert.deepEqual(measured, ['起始分支', '复核'])
})
