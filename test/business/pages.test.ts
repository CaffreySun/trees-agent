import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTreesCore, type Outcome, type Turn } from '../../src/core/index.ts'

async function resume(io: Turn, cursor: string, id: string) {
  await io.respond('', [{ name: 'read_tree', id, args: { target: { cursor } } }])
  await io.startCall(id)
  return io.invoke(id)
}
test('并行输出共用本批空间，按码点保存，回查第一页和游标续读彼此独立', async () => {
  const turns: Turn[] = [],
    pages: Outcome[] = []
  const logs = ['📝甲乙丙丁戊己庚辛壬癸', 'abcdefghijk']
  const tree = await createTreesCore({
    model: 'm',
    pageChars: 8,
    async execute(io) {
      turns.push(io)
      if (turns.length === 1) {
        await io.respond(
          '',
          logs.map((_, i) => ({ id: String(i), name: 'bash', args: {} })),
        )
        for (const i of ['0', '1']) await io.startCall(i)
        for (const i of ['1', '0']) await io.finishCall(i, { state: 'done', text: logs[Number(i)] })
      } else if (turns.length === 2) {
        const cursor = io.records[1].calls?.[0].page?.cursor
        if (cursor) pages.push(await resume(io, cursor, 'continue'))
        else await io.respond('无游标')
      } else await io.respond('完成')
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '检查' })
  await tree.idle()
  const record = turns[1].records[1],
    first = record.calls?.[0]
  assert.deepEqual(
    record.calls?.map((c) => c.text),
    ['📝甲乙丙', 'abcd'],
  )
  assert.equal(first?.page?.end, 4)
  assert.equal(pages[0].text, '丁戊己庚辛壬癸')
  assert.equal(pages[0].page?.cursor, undefined)
  const result = await tree.read({ record: record.id, result: '0', offset: 1, length: 2 })
  assert.equal(result.result?.text, '甲乙')
  assert.equal(result.total, 4)
  assert.equal((await tree.savedResult(record.id, '0', 0, 30)).text, logs[0])
  await tree.close()
})

test('没有正文空间时保留原游标和原因，下一轮可续读，原始外部调用只有一次', async () => {
  let n = 0,
    cursor = '',
    originalRuns = 0
  const tree = await createTreesCore({
    model: 'm',
    pageChars: 5,
    async execute(io) {
      n++
      if (n === 1) {
        originalRuns++
        await io.respond('', [{ name: 'read', args: {}, id: 'x' }])
        await io.startCall('x')
        await io.finishCall('x', { state: 'done', text: '0123456789' })
      } else if (n === 2) {
        cursor = io.records[1].calls?.[0].page?.cursor ?? ''
        await io.respond('', [{ name: 'read', args: {}, id: 'other' }])
        await io.startCall('other')
        await io.finishCall('other', { state: 'done', text: '占用完成页' })
        await resume(io, cursor, 'y')
      } else if (n === 3) await resume(io, cursor, 'z')
      else await io.respond('已读')
    },
  })
  const a = tree.initialBranchId
  await tree.send({ to: a, text: '读' })
  await tree.idle()
  const lines = await tree.history({ current: a })
  assert.equal(lines[2].calls?.[1].page?.cursor, cursor)
  assert.equal(lines[2].calls?.[1].page?.reason, 'no_space')
  assert.equal(lines[2].calls?.[1].text, '')
  assert.equal(lines[3].calls?.[0].text, '56789')
  assert.equal(originalRuns, 1)
  await tree.close()
})

test('单条超限原文只在接收引用后允许用消息编号分页读取，支持按结果回查', async () => {
  const last = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  const raw = '🔑规则\n中文“1”😀\n不丢行'
  const pages: Outcome[] = []
  let to = '',
    message = '',
    denied: Outcome | undefined
  const tree = await createTreesCore({
    model: 'm',
    maxBatchBytes: () => 12,
    pageChars: 4,
    maxCalls: 10,
    async execute(io) {
      if (io.branch !== to) {
        if (io.records.length > 1) {
          await io.respond('已投递')
          return
        }
        await io.respond('', [
          { name: 'send_to_trees_branch', id: 's', args: { to, message: { text: raw } } },
        ])
        await io.startCall('s')
        message = JSON.parse((await io.invoke('s')).text).messageId
        await io.respond('', [{ name: 'read_tree', id: 'try', args: { target: { message } } }])
        await io.startCall('try')
        denied = await io.invoke('try')
        return
      }
      const cursor = pages.at(-1)?.page?.cursor
      if (pages.length > 0 && !cursor) {
        if (!io.records.at(-1)?.calls?.some((c) => c.id === 'repeat')) {
          last.resolve()
          await done.promise
          await io.respond('', [{ name: 'read_tree', id: 'repeat', args: { target: { message } } }])
          await io.startCall('repeat')
          await io.invoke('repeat')
          return
        }
        await io.respond('已读')
        return
      }
      if (cursor) pages.push(await resume(io, cursor, 'next'))
      else {
        await io.respond('', [{ name: 'read_tree', id: 'read', args: { target: { message } } }])
        await io.startCall('read')
        pages.push(await io.invoke('read'))
      }
    },
  })
  const a = tree.initialBranchId
  to = (await tree.fork({ from: { start: a } })).branchId
  await tree.send({ to: a, text: '发' })
  await tree.idle()
  assert.equal(denied?.state, 'error')
  assert.equal(denied?.text, 'not_received_reference')
  await assert.rejects(tree.referenceProgress(message), /not_received_reference/)
  assert.deepEqual(await tree.search({ term: '规则', scope: { current: to } }), [])
  await tree.control({
    kind: 'acceptReference',
    branch: to,
    confirmed: true,
    messageId: message,
    guard: await tree.guard(to, 'acceptReference', message),
  })
  await last.promise
  const atLast = await tree.referenceProgress(message)
  const length = Array.from(raw).length
  assert.equal(atLast.returned, length)
  assert.equal(atLast.confirmed, 12)
  done.resolve()
  await tree.idle()
  const complete = await tree.referenceProgress(message)
  assert.equal(complete.returned, length)
  assert.equal(complete.confirmed, length)
  assert.equal(complete.pages.length, 5)
  assert.equal(complete.pages.at(-1)?.start, 0)
  const lines = await tree.history({ current: to })
  assert.equal(lines[0].text, '原文引用')
  assert.deepEqual(
    pages.map((p) => p.page?.start),
    [0, 4, 8, 12],
  )
  assert.equal(pages.map((p) => p.text).join(''), raw)
  assert.equal(pages.at(-1)?.page?.end, Array.from(raw).length)
  assert.equal((await tree.savedResult(lines[1].id, 'read')).text, raw)
  assert.equal(lines.at(-1)?.text, '已读')
  await tree.close()
})
