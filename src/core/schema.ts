interface Schema {
  type?: string
  pattern?: string
  enum?: string[]
  minimum?: number
  properties?: Record<string, Schema>
  required?: string[]
  minProperties?: number
  maxProperties?: number
  additionalProperties?: boolean
  anyOf?: Schema[]
}
const value = { type: 'string', pattern: '\\S' }
const literal = (text: string) => ({ type: 'string', enum: [text] })
const obj = (properties: Record<string, Schema>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const one = (...anyOf: Schema[]) => ({ anyOf }) // each object alternative rejects unrelated properties
// Require exactly one selector in addition to the shared fields, without
// repeating those fields and their nested schemas in every alternative.
const select = (choices: Record<string, Schema>, shared: Record<string, Schema> = {}) => {
  const required = Object.keys(shared)
  return {
    ...obj({ ...shared, ...choices }, required),
    minProperties: required.length + 1,
    maxProperties: required.length + 1,
  }
}
const positions = { current: value, source: value }
const point = select(positions, { record: value })
const span = obj({ first: value, last: value })
const path = select({ ...positions, contextOf: value })
const area = one(
  select({ span, through: value }, { on: path }),
  obj({ source: value }),
  obj({ originalOf: value, part: span }, ['originalOf']),
  obj(
    {
      compression: select({ latest: literal('self'), at: value, previousOf: value }),
      full: { type: 'boolean' },
      part: span,
    },
    ['compression'],
  ),
)
const read = one(
  obj({ record: value, result: value }, ['record']),
  obj({ locations: value, branch: value }, ['locations']),
  obj({ sharedAt: point }),
  obj({
    around: point,
    before: { type: 'integer', minimum: 0 },
    after: { type: 'integer', minimum: 0 },
  }),
  obj({ range: area }),
  obj({ position: point }),
  obj({ path }),
  obj({ cursor: value }),
  obj({ message: value }),
  obj({
    record: value,
    result: value,
    offset: { type: 'integer', minimum: 0 },
    length: { type: 'integer', minimum: 1 },
  }),
)
const currentResponse = obj({ response: literal('this') })
const inputRange = one(span, obj({ first: value, through: literal('this') }), currentResponse)
const summary = obj({ mode: literal('summary'), focus: value }, [])
const operation = one(summary, obj({ mode: literal('omit') }))
const schema = (name: string, description: string, parameters: Schema) => ({
  name,
  description,
  parameters,
})
export const treeTools = [
  schema(
    'list_trees_branches',
    '传 {} 列出全部会话分支（含空分支），指定 branch 只查该会话分支。结果含状态和分叉来源，空闲不代表任务完成。',
    obj({ branch: value }, []),
  ),
  schema(
    'read_tree',
    'target 选一种。读单条用 {"record":"记录编号"}，查同一记录在不同前文中的位置用 {"locations":"记录编号"}。' +
      '读当前对话用 {"path":{"current":"会话分支标识"}}，读引用原文用 {"range":{"originalOf":"引用记录编号"}}。' +
      'source 填查到的出处编号，限定原范围，path.contextOf 可展开所在对话。record 填记录的 id。只查某次工具结果时加 result，填该记录的 calls[].id。截取时再加 offset 和 length（从 0 按码点计）。续读只传 cursor。',
    obj({ target: read }),
  ),
  schema(
    'search_tree',
    '按关键词搜索。scope 用 "session" 查整个会话及替换前的历史，用 {"current":"会话分支标识"} 查当前对话。局部搜索可加 references:true 追查引用原文。按命中的 record 和 locations 核对出处。',
    obj(
      {
        term: value,
        scope: one(literal('session'), path, obj({ range: area })),
        references: { type: 'boolean' },
      },
      ['term', 'scope'],
    ),
  ),
  schema(
    'ask_context',
    '单独请模型依据一段连续记录回答并指出缺口。evidencePoints 只指向选区内的记录，仅选摘要时证据也只会指向摘要。' +
      '问引用原文用 range={"originalOf":"引用记录编号"}。问本分支最近一次摘要替换的原文用 range={"compression":{"latest":"self"}}，在 range 内加 full:true 可问压缩前完整对话。',
    obj({ question: value, range: area }),
  ),
  schema(
    'fork_trees_branch',
    '从对话记录末尾创建会话分支。用户要求建分支但类型不明时先问清。from 用 {"current":"会话分支标识","record":"记录编号"} 选择本分支本轮输入或其他分支的当前对话。' +
      '沿用当时的前文用 {"source":"出处编号","record":"记录编号"}，确认出处包含目标记录后可直接用 evidencePoints 中的一项。' +
      '从起点用 {"start":"会话分支标识"}，共享本次响应用 {"response":"this"}。可用 task 交代首条任务。',
    obj({ from: one(obj({ start: value }), point, currentResponse), name: value, task: value }, [
      'from',
    ]),
  ),
  schema(
    'send_to_trees_branch',
    'to 填另一条会话分支的标识。message.text 直接发正文，或用 message.range 从本分支已结束的连续记录生成带引用的摘要，如 {"on":{"current":"本分支标识"},"span":{"first":"首记录编号","last":"末记录编号"}}。focus 只影响摘要重点。',
    obj({
      to: value,
      message: one(obj({ text: value }), obj({ range: area, focus: value }, ['range'])),
    }),
  ),
  schema(
    'check_delivery',
    '用 messageId 核对本分支通过工具发出的消息或分叉任务。queued 表示排队，written 表示已写入，receivedAs 为 reference 时只写入了正文引用。查询失败勿自动重发。',
    obj({ messageId: value }),
  ),
  schema(
    'compress_context',
    '只替换本分支当前连续记录，含首尾。默认以本轮输入为背景概括已结束的选区，focus 只提示重点。mode=omit 直接省略。' +
      '若包含本次响应，两种方式都须作为本次唯一工具调用，摘要只读选区内调用前的内容。成功后结果写回原响应再结束它，本分支下轮使用替换记录，共享方仍见原响应。',
    obj({ selection: inputRange, operation }, ['selection']),
  ),
]

function matches(f: Schema, x: unknown): boolean {
  if (f.anyOf) return f.anyOf.some((part) => matches(part, x))
  if (f.type === 'object') {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return false
    const props = f.properties ?? {}
    const entries = Object.entries(x)
    return (
      entries.length >= (f.minProperties ?? 0) &&
      entries.length <= (f.maxProperties ?? Infinity) &&
      (f.required ?? []).every((k) => Object.hasOwn(x, k)) &&
      entries.every(([k, v]) => Object.hasOwn(props, k) && matches(props[k], v))
    )
  }
  if (f.type === 'integer')
    return typeof x === 'number' && Number.isSafeInteger(x) && x >= (f.minimum ?? 0)
  if (f.type === 'boolean') return typeof x === 'boolean'
  return typeof x === 'string' && !!x.trim() && (!f.enum || f.enum.includes(x))
}
export function valid(name: string, args: unknown) {
  const tool = treeTools.find((t) => t.name === name)
  return !!tool && matches(tool.parameters, args)
}
