import { existsSync } from 'node:fs'

// Import this file alone for the built-in list, or update the same plugin with
// the entire directory for a custom board. Both use exactly the same state.
const board = existsSync(new URL('./board.mjs', import.meta.url))
function list(rows) {
  const done = rows.filter((item) => item.done).length
  const title = '待办 · ' + done + ' / ' + rows.length
  const card = { title, items: rows.map((row) => ({ text: row.id + ' · ' + row.text, done: row.done })) }
  if (!board) return card
  return {
    ...card,
    component: 'board.mjs',
    style: 'board.css',
    data: rows,
    actions: rows
      .filter((row) => !row.done)
      .map((row) => ({
        id: 'complete-' + row.id,
        label: '完成 ' + row.id,
        command: 'todo',
        data: { input: 'complete ' + row.id },
      })),
  }
}

async function change(ctx, action, input) {
  const rows = [...(ctx.state.value ?? [])]
  let text
  if (action === 'add') {
    if (!input.trim()) return { text: '请输入待办内容。', error: true }
    const id = rows.length + 1
    rows.push({ id, text: input.trim(), done: false })
    text = '已新增第 ' + id + ' 项。'
  } else if (action === 'complete') {
    const id = Number(input)
    const row = Number.isSafeInteger(id) && id > 0 && rows[id - 1]
    if (!row) return { text: '请输入已有待办的正整数编号。', error: true }
    if (row.done) return { text: '第 ' + id + ' 项已完成。', card: list(rows) }
    rows[id - 1] = { ...row, done: true }
    text = '已完成第 ' + id + ' 项。'
  } else if (action) return { text: '请用 add 添加内容，或用 complete 完成一项。', error: true }
  if (text) await ctx.save(rows)
  const card = list(rows)
  return {
    text:
      text ?? (rows.map((r) => (r.done ? '☑ ' : '☐ ') + r.id + ' ' + r.text).join('\n') || '暂无待办'),
    card,
    turn: { text: card.title },
  }
}

export default function todo(trees) {
  trees.stateSchema('todo.v1')
  trees.registerCommand({
    name: 'todo',
    title: '当前清单',
    description: '查看、添加或完成待办',
    usage: 'add 核对需求 · complete 1',
    fields: [{ name: 'input', label: '操作（留空查看）' }],
    async run({ input = '' }, ctx) {
      const [action, ...args] = input.trim().split(/\s+/)
      return { ...(await change(ctx, action, args.join(' '))), view: 'list' }
    },
  })
  trees.registerView({
    id: 'list',
    title: '当前清单',
    slot: 'panel',
    scope: 'branch',
    render: (ctx) => list(ctx.state.value ?? []),
  })
  trees.registerView({ id: 'quick', title: '待办', slot: 'toolbar', command: 'todo' })
  for (const [name, description, field, rule] of [
    ['add', 'Add a task to the current branch.', 'text', { type: 'string', minLength: 1 }],
    [
      'complete',
      'Complete a known task by its number. Ask if the number is unknown.',
      'id',
      { type: 'integer', minimum: 1 },
    ],
  ]) {
    trees.registerTool({
      name,
      description,
      parameters: {
        type: 'object',
        properties: { [field]: rule },
        required: [field],
        additionalProperties: false,
      },
      execute: (args, ctx) => change(ctx, name, String(args[field])),
    })
  }
}
