interface Schema {
  type?: string
  pattern?: string
  enum?: string[]
  minimum?: number
  properties?: Record<string, Schema>
  required?: string[]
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
const positions = [obj({ current: value }), obj({ source: value })]
const point = one(obj({ current: value, record: value }), obj({ source: value, record: value }))
const span = obj({ first: value, last: value })
const path = one(...positions, obj({ contextOf: value }))
const area = one(
  obj({ on: path, span }),
  obj({ on: path, through: value }),
  obj({ source: value }),
  obj({ originalOf: value, part: span }, ['originalOf']),
  obj(
    {
      compression: one(obj({ latest: literal('self') }), obj({ at: value }), obj({ previousOf: value })),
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
  schema('list_branches', '查本会话全部或指定分支，含空分支与分叉来源。', obj({ branch: value }, [])),
  schema(
    'read_tree',
    '读取分支当前历史用 {"target":{"path":{"current":"分支标识"}}}，单条原文用 {"target":{"record":"记录编号"}}。也可查位置、范围、共享分支或结果片段。source 固定原范围，转到所在完整上下文要用 contextOf。target.message 用于读取已接收的超限 Agent 消息原文引用，传 messageId。offset 从 0 起，按 Unicode 码点计，只有读取指定工具结果 result 时才可使用 offset 和 length。所有查询的续读只传原游标。',
    obj({ target: read }),
  ),
  schema(
    'search_tree',
    '按关键词查会话、路径或区间。全会话用 {"term":"关键词","scope":"session"}，单个分支用 {"term":"关键词","scope":{"current":"分支标识"}}。局部搜索可包含引用原文。',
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
    '仅按选区原文回答，列出依据或说明缺口。对摘要替换的原文提问用 {"range":{"originalOf":"摘要记录编号"},"question":"问题"}。本分支最近一次压缩所替换的原文用 {"compression":{"latest":"self"}}，压缩前完整上下文用 {"compression":{"latest":"self"},"full":true}，把该对象直接传给 range。evidencePoints 是原文证据位置，可直接用作 fork_tree 的 from。独立调用一次模型。',
    obj({ question: value, range: area }),
  ),
  schema(
    'fork_tree',
    '从指定记录末尾分叉用 {"from":{"current":"分支标识","record":"记录编号"}} 或把 current 改为 source 并传出处编号。沿压缩前的原文分叉要用原出处，例如 {"from":{"source":"原出处编号","record":"原记录编号"}}。可直接使用 ask_context 返回的一个 evidencePoints 元素。也可从起点或本次响应分叉。task 可选，无任务不会启动。',
    obj({ from: one(obj({ start: value }), point, currentResponse), name: value, task: value }, [
      'from',
    ]),
  ),
  schema(
    'send_branch',
    'to 传目标分支标识。message.text 直接发送；摘要用 message.range 指定本分支已结束的连续记录，例如 {"on":{"current":"本分支标识"},"span":{"first":"首记录编号","last":"末记录编号"}}。成功只表示已投递。',
    obj({
      to: value,
      message: one(obj({ text: value }), obj({ range: area, focus: value }, ['range'])),
    }),
  ),
  schema(
    'check_delivery',
    '查本分支通过工具投递的消息，不查询其他分支的队列正文。',
    obj({ messageId: value }),
  ),
  schema(
    'compress_context',
    '只替换本分支所选连续记录。默认摘要，focus 只提示重点。已结束记录以本轮输入为背景。明确 omit 则直接省略。含本次响应时摘要只取选区中调用前已生成的内容，两种方式均须为最后且单独的调用，无其他调用在途。替换成功后先写回原响应再结束它，本分支下轮使用新路径，共享方仍见原响应。',
    obj({ selection: inputRange, operation }, ['selection']),
  ),
]

function matches(f: Schema, x: unknown): boolean {
  if (f.anyOf) return f.anyOf.some((part) => matches(part, x))
  if (f.type === 'object') {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return false
    const props = f.properties ?? {}
    return (
      (f.required ?? []).every((k) => Object.hasOwn(x, k)) &&
      Object.entries(x).every(([k, v]) => Object.hasOwn(props, k) && matches(props[k], v))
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
