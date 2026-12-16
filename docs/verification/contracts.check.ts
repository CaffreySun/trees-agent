// Compile only. Tests the public surface without importing any Pi dependency.
import type { CreateTreesCore, Storage, Tool } from '../design/core/contract.ts'

declare const createTreesCore: CreateTreesCore
declare const searchPapers: Tool
declare const storage: Storage
const options = { model: 'local/research', tools: [searchPapers] }
const tree = await createTreesCore(options)
const a = tree.initialBranchId
const started = tree.nextEvent({ branchId: a, type: 'toolStarted', tool: 'searchPapers' })
const task = await tree.send({ to: a, text: '检索论文' })
const point = await started
const from = { source: point.source, record: point.recordId }
const b = await tree.fork({ from, task: '复核样本数' })
const delivered = await tree.delivery(b.messageId)
if (delivered.state === 'written') {
  const first: string = delivered.receivedAt.source
  await tree.read({ kind: 'segments', view: first })
} else {
  // @ts-expect-error no receiving position until the message is written
  const impossible: string = delivered.receivedAt.source
}
const c = await tree.fork({ from })
await tree.operation(task.operationId)
await tree.control({ kind: 'stop', branch: a, guard: 'execution-guard' })
await tree.close()
const durable = await createTreesCore({ ...options, ...storage })
await durable.snapshot()
await createTreesCore({ ...options, ...storage, sessionId: 'provisioned', initialState: null })
const { initialState, ...withoutLoad } = storage
// @ts-expect-error a missing load result cannot implicitly create a session
await createTreesCore({ ...options, ...withoutLoad })
// @ts-expect-error undefined is not an explicit new-session decision
await createTreesCore({ ...options, ...storage, initialState: undefined })
// @ts-expect-error no task means no message receipt
await tree.delivery(c.messageId)
// @ts-expect-error current and historical selectors are mutually exclusive
await tree.fork({ from: { ...from, current: a } })
// @ts-expect-error an omission has no summary focus
await tree.control({kind:'replace', branch:a, guard:'g', mode:'omit', focus:'x', range:{view:'v',firstSegment:'s',lastSegment:'s'}})
// @ts-expect-error durable construction must resolve lost acknowledgements
await createTreesCore({ ...options, confirmChange: storage.confirmChange })

import type { OpenTrees } from '../design/sdk/contract.ts'
declare const openTrees: OpenTrees
const app=await openTrees({ workspace: '/example/project' })
const session=await app.sessions.create({ name: '检查超时处理' })
const info=await app.workspace()
const clientReceipt=await session.send({
  to:session.initialBranchId, text:'检查超时处理', skills:info.skills.map(s=>s.id)
})
await session.delivery(clientReceipt.messageId)
const impact=await app.sessions.preview(session.id,'delete')
// @ts-expect-error preview does not confirm deletion
await app.sessions.delete(impact)
// @ts-expect-error a UI session forks by segment with control, never by arbitrary record
await session.fork({ from })
await session.release()
await app.sessions.delete({ ...impact, confirmed:true })
await app.close()
