import { maxAttachments } from './attachments.ts'

interface Schema {
  type?: string
  pattern?: string
  maxLength?: number
  items?: Schema
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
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
const ids = {
  type: 'array',
  items: { ...value, maxLength: 128 },
  maxItems: maxAttachments,
  uniqueItems: true,
}
const direct = [
  obj({ text: value, attachments: ids }, ['text']),
  obj({ text: { type: 'string' }, attachments: { ...ids, minItems: 1 } }, ['attachments']),
]
const files =
  'Reuse workspace attachments by ID from messages or read_tree (up to 20 distinct IDs, 16 MiB each). No paths or base64.'
const schema = (name: string, description: string, parameters: Schema) => ({
  name,
  description,
  parameters,
})
export const treeTools = [
  schema(
    'list_trees_branches',
    'Pass {} to list all conversation branches, including empty ones, or set branch to inspect only that ID. Results include state and fork origin; current is true only on the calling conversation branch. Idle does not imply completion.',
    obj({ branch: value }, []),
  ),
  schema(
    'read_tree',
    'Choose one target. Use {"record":"record ID"} alone for a single record or {"locations":"record ID"} to find its positions in different histories. ' +
      'Use {"path":{"current":"branch ID"}} for the current conversation, {"position":{"current":"branch ID","record":"record ID"}} for history through a record, or {"range":{"originalOf":"referencing record ID"}} for referenced originals. ' +
      'Use path.source with a returned source ID for its original range or path.contextOf for the surrounding conversation. ' +
      'For one tool result, pass record (record ID) and result (calls[].id on that record). For a slice, add a zero-based offset and length in Unicode code points. To continue, use only cursor in target.',
    obj({ target: read }),
  ),
  schema(
    'search_tree',
    'Search by keyword. Set scope to "session" for all history including replaced records, or {"current":"branch ID"} for a branch’s current conversation. Add references:true in a local search to follow references. Verify each hit using record and locations.',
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
    'Ask a separate model about a contiguous range in the requested language. It identifies gaps. Entries in evidencePoints cite only records in the selection, so selecting just a summary cites only that summary. ' +
      'Use range={"originalOf":"referencing record ID"} for referenced originals, range={"compression":{"latest":"self"}} for records replaced by this branch’s latest summary, or range={"compression":{"latest":"self"},"full":true} for the entire conversation before compression.',
    obj({ question: value, range: area }),
  ),
  schema(
    'fork_trees_branch',
    'Create a conversation branch. If ambiguous with Git, ask first. Fork after a record with from={current,record} (this input or another branch’s current history) or {source,record} (specific history, e.g. a verified evidencePoints entry). Use {start:branchID} for empty history or {response:"this"} to share this response. Use a task string, task.text, task.attachments or both fields. ' +
      files,
    obj(
      {
        from: one(obj({ start: value }), point, currentResponse),
        name: value,
        task: one(value, ...direct),
      },
      ['from'],
    ),
  ),
  schema(
    'send_to_trees_branch',
    'Set "to" to another conversation branch ID, even if its name matches a Git branch. Use message.text, message.attachments or both. ' +
      files +
      ' For a summary without files, use message.range over completed consecutive records on this branch. Optional message.focus sets emphasis or language.',
    obj({
      to: value,
      message: one(...direct, obj({ range: area, focus: value }, ['range'])),
    }),
  ),
  schema(
    'check_delivery',
    'Check a messageId sent by this branch’s tools, including fork tasks. queued means waiting, written means recorded. receivedAs=reference means text is paged and files are retained. Do not resend automatically if the check fails.',
    obj({ messageId: value }),
  ),
  schema(
    'compress_context',
    'Replace a contiguous selection on this branch’s current path, including both endpoints. By default, summarize completed records using this turn’s input as background. Use operation.focus for emphasis or summary language, or operation.mode="omit" to omit without summarizing. ' +
      'If selection includes this response, either mode must be the only tool call in this response. The summary sees only selected content before the call. On success the original response records the result and ends. This branch uses the replacement next turn. Other branches sharing the response keep the original.',
    obj({ selection: inputRange, operation }, ['selection']),
  ),
]

function matches(f: Schema, x: unknown): boolean {
  if (f.anyOf) return f.anyOf.some((part) => matches(part, x))
  if (f.type === 'array') {
    const items = f.items
    return (
      Array.isArray(x) &&
      x.length >= (f.minItems ?? 0) &&
      x.length <= (f.maxItems ?? Infinity) &&
      (!f.uniqueItems || new Set(x).size === x.length) &&
      !!items &&
      x.every((item) => matches(items, item))
    )
  }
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
  return (
    typeof x === 'string' &&
    (!f.pattern || !!x.trim()) &&
    x.length <= (f.maxLength ?? Infinity) &&
    (!f.enum || f.enum.includes(x))
  )
}
export function valid(name: string, args: unknown) {
  const tool = treeTools.find((t) => t.name === name)
  return !!tool && matches(tool.parameters, args)
}
