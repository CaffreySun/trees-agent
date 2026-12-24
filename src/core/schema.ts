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
    'Create a conversation branch. If the branch type is ambiguous (e.g. just a name in a Git project), ask before calling this tool. Use from={"current":"branch ID","record":"record ID"} to fork just after a record in this turn’s input or another branch’s current conversation. ' +
      'Use {"source":"source ID","record":"record ID"} for the history at a specific location. You can pass an evidencePoints entry directly after verifying that its source includes the intended record. ' +
      'Use {"start":"branch ID"} for an empty history or {"response":"this"} to share this response. Optionally assign the first task with task.',
    obj({ from: one(obj({ start: value }), point, currentResponse), name: value, task: value }, [
      'from',
    ]),
  ),
  schema(
    'send_to_trees_branch',
    'Set "to" to the ID of another conversation branch, even when a Git branch shares its name. Use message.text for a direct message, or message.range to send a summary with references from completed consecutive records on this branch, e.g. {"on":{"current":"this branch ID"},"span":{"first":"first record ID","last":"last record ID"}}. Use message.focus for emphasis or a requested summary language.',
    obj({
      to: value,
      message: one(obj({ text: value }), obj({ range: area, focus: value }, ['range'])),
    }),
  ),
  schema(
    'check_delivery',
    'Use messageId to check a message or fork task sent by a tool on this branch. queued means waiting, written means recorded. If receivedAs is reference, only a reference to the body was written. Do not automatically resend if the check fails.',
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
