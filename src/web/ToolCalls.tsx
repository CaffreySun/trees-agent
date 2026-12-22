import {
  ChevronRight,
  Clock3,
  FileText,
  GitBranch,
  GitFork,
  History,
  ListMinus,
  LoaderCircle,
  type LucideIcon,
  MailCheck,
  MessageCircleQuestion,
  Minimize2,
  PencilLine,
  Save,
  Search,
  Send,
  SquareTerminal,
  Wrench,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { Call, Line } from '../core/index.ts'
import { currentToolCall } from '../core/tool-names.ts'
import { CopyText, lookup, useTree } from './ui.tsx'

// Keep the tool's identity stable through every state. The last value is
// used only when the request doesn't name a specific object.
const tools = new Map<string, [LucideIcon, string, string]>([
  ['read', [FileText, '读取文件', '文件']],
  ['write', [Save, '写入文件', '文件']],
  ['edit', [PencilLine, '编辑文件', '文件']],
  ['bash', [SquareTerminal, '执行命令', 'Bash']],
  ['list_trees_branches', [GitBranch, '查询分支', '全部分支']],
  ['fork_trees_branch', [GitFork, '创建分支', '新分支']],
  ['send_to_trees_branch', [Send, '投递消息', '分支消息']],
  ['check_delivery', [MailCheck, '核对投递', '投递回执']],
  ['compress_context', [Minimize2, '压缩上下文', '上下文摘要']],
  ['read_tree', [History, '读取历史', '历史记录']],
  ['search_tree', [Search, '搜索历史', '历史记录']],
  ['ask_context', [MessageCircleQuestion, '询问上下文', '选中内容']],
])
const states: Record<Call['state'], string> = {
  pending: '等待中',
  running: '进行中',
  done: '已完成',
  unknown: '结果未知',
  skipped: '未启动',
  error: '失败',
  aborted: '已中止',
}

function field(value: unknown, key: string) {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined
}

const labels = new Map(
  Object.entries({
    path: '文件',
    offset: '起始位置',
    limit: '读取行数',
    content: '写入内容',
    edits: '修改',
    oldText: '原文',
    newText: '替换为',
    command: '命令',
    timeout: '超时',
    branch: '分支',
    name: '名称',
    from: '分叉位置',
    task: '任务',
    to: '收件分支',
    message: '消息',
    messageId: '消息编号',
    text: '正文',
    term: '关键词',
    scope: '范围',
    references: '包含引用',
    target: '查询对象',
    question: '问题',
    selection: '选区',
    operation: '操作',
    focus: '重点',
    mode: '方式',
    first: '起点',
    last: '终点',
    current: '当前分支',
    record: '记录',
    source: '出处',
    range: '范围',
    result: '结果',
    cursor: '续读位置',
    calls: '工具调用',
    args: '参数',
    lines: '记录',
    locations: '位置',
    state: '状态',
  }),
)
// Render untrusted arguments as plain text. Keep objects and arrays readable
// without turning command strings, file contents or messages into markup.
function describe(value: unknown, depth = 0): string {
  if (value === null) return '空'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value !== 'object') return String(value)
  if (depth >= 12) return '…'
  const list = Array.isArray(value)
  return Object.entries(value)
    .map(([key, v]) => {
      const label = list ? String(Number(key) + 1) + '.' : (labels.get(key) ?? key)
      const text = describe(v, depth + 1)
      return '  '.repeat(depth) + label + (v && typeof v === 'object' ? '\n' : '  ') + text
    })
    .join('\n')
}

function Command({ command, timeout }: { command: string; timeout: unknown }) {
  return (
    <div className="command-input">
      <span aria-hidden="true">$</span>
      <pre className="raw" dir="ltr">
        {command}
      </pre>
      {typeof timeout === 'number' && <small>超时 {timeout} 秒</small>}
      <CopyText text={command} label="复制命令" />
    </div>
  )
}

function output(c: Call) {
  const text = c.text
  if (text === undefined) return {}
  // The local shell appends its exit status to the final saved output.
  // Only separate the last trailer. Never trim a partial page or progress.
  if (c.name === 'bash' && !c.page && c.exitCode !== undefined) {
    const status = '\n[退出码 ' + c.exitCode + ']'
    if (text.endsWith(status)) return { body: text.slice(0, -status.length).replace(/\n$/, '') }
  }
  if (
    c.state === 'done' &&
    !c.page &&
    tools.has(c.name) &&
    !['read', 'write', 'edit', 'bash'].includes(c.name)
  ) {
    try {
      // Decode only complete Trees receipts. Keep stdout and file contents
      // literal even if they are JSON.
      const result: unknown = JSON.parse(text)
      if (c.name === 'list_trees_branches' && Array.isArray(result)) {
        const states = new Map(
          Object.entries({ idle: '空闲', running: '执行中', waiting: '等待中', stopped: '已停止' }),
        )
        return {
          body: result
            .map((b) =>
              [
                field(b, 'name'),
                states.get(String(field(b, 'state'))),
                field(b, 'queued') ? '排队 ' + field(b, 'queued') + ' 条' : null,
              ]
                .filter(Boolean)
                .join(' · '),
            )
            .join('\n'),
        }
      }
      const state = field(result, 'state')
      if (c.name === 'ask_context') {
        const answer = field(result, 'answer')
        if (typeof answer === 'string') return { body: answer }
      }
      if (c.name === 'compress_context')
        return { body: field(result, 'mode') === 'omit' ? '已省略选定内容' : '已生成摘要并替换选定内容' }
      if (c.name === 'search_tree' && Array.isArray(result))
        return {
          body: result.length
            ? result.map((hit) => field(hit, 'preview')).join('\n\n')
            : '未找到匹配记录',
        }
      if (c.name === 'read_tree') return { body: describe(result) }
      if (c.name === 'fork_trees_branch')
        return { body: state === 'queued' ? '已创建分支并投递任务' : '已创建分支' }
      if (state === 'queued') return { body: '已投递，等待写入' }
      if (state === 'written') return { body: '消息已写入目标分支' }
      if (state === 'cancelled') return { body: '投递已取消' }
    } catch {
      // Older versions and incomplete results may contain plain text.
    }
  }
  return { body: text }
}

function Detail({ c, record }: { c: Call; record: string }) {
  const { inspect, snapshot } = useTree()
  const page = c.page
  const { body } = output(c)
  const command = c.name === 'bash' && typeof c.args.command === 'string' ? c.args.command : undefined
  const message = c.name === 'send_to_trees_branch' ? field(c.args.message, 'text') : undefined
  let parameters = ''
  if (typeof message === 'string') parameters = message
  else if (c.name === 'send_to_trees_branch' && typeof c.args.to === 'string')
    parameters = describe({ ...c.args, to: lookup(snapshot, c.args.to) })
  else if (c.name === 'list_trees_branches' && typeof c.args.branch === 'string')
    parameters = lookup(snapshot, c.args.branch)
  else if (command === undefined) parameters = describe(c.args)
  return (
    <div className="tool-detail">
      {command !== undefined && <Command command={command} timeout={c.args.timeout} />}
      {parameters && <pre className="raw tool-parameters">{parameters}</pre>}
      {c.progress && c.state === 'running' && <pre className="raw">{c.progress}</pre>}
      {c.state === 'unknown' && <p className="negative">请核对外部状态，确认操作是否生效。</p>}
      {c.omitted && <p>本次上下文已省略该项结果正文。历史原件仍保留。</p>}
      {page && (
        <p>
          {page.origin.startsWith('message/') ? '消息原文' : '返回片段'} · 第{' '}
          {page.start === page.end ? page.start : page.start + 1}–{page.end} 字，共 {page.total} 字
          {page.reason === 'no_space' ? ' · 本轮空间不足' : ''}
        </p>
      )}
      {body !== undefined && <pre className="raw tool-output">{body || '（无输出）'}</pre>}
      {c.truncated && <p className="negative">其余输出未保存，无法续读。</p>}
      {page?.expired && <p className="negative">续读材料已失效，保留本次实际返回的片段。</p>}
      <div className="tool-links">
        {c.exitCode === 0 && <span className="muted">退出码 0</span>}
        {(c.state === 'done' || page) && !page?.expired && (
          <>
            <button type="button" onClick={() => inspect({ kind: 'result', record, result: c.id })}>
              回查原件
            </button>
            {page?.cursor && (
              <button
                type="button"
                onClick={() => inspect({ kind: 'result', record, result: c.id, start: page.end })}
              >
                续读
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function Tool({ c, record, expanded }: { c: Call; record: string; expanded: boolean }) {
  const { snapshot } = useTree()
  const [open, setOpen] = useState(expanded)
  const omit = c.name === 'compress_context' && field(c.args.operation, 'mode') === 'omit'
  const [Icon, action, fallback] = omit
    ? ([ListMinus, '省略上下文', '所选内容'] as const)
    : (tools.get(c.name) ?? [Wrench, c.name, c.name])
  const branch =
    c.name === 'send_to_trees_branch'
      ? c.args.to
      : c.name === 'list_trees_branches'
        ? c.args.branch
        : field(field(c.args.target, 'path'), 'current')
  const target =
    typeof branch === 'string'
      ? lookup(snapshot, branch)
      : (c.args.command ??
        c.args.path ??
        c.args.term ??
        c.args.question ??
        c.args.name ??
        field(c.args.operation, 'focus'))
  const preview =
    typeof target === 'string'
      ? target
          .trim()
          .slice(0, 240)
          .replace(/[\r\n][\s\S]*/, ' …')
      : undefined
  const subject = preview || fallback
  const status = states[c.state]
  const problem = c.state !== 'done' && c.state !== 'pending' && c.state !== 'running'
  const exit = c.exitCode !== undefined && c.exitCode !== 0 ? '退出码 ' + c.exitCode : undefined
  const hint = [action, status, exit].filter(Boolean).join(' · ')
  return (
    <details
      className="call"
      open={expanded || undefined}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary title={hint} aria-label={hint + ' · ' + subject + (c.omitted ? ' · 结果已省略' : '')}>
        <span
          className={'tool-symbol' + (problem ? ' negative' : c.state === 'running' ? ' accent' : '')}
          aria-hidden="true"
        >
          <Icon />
          {c.state === 'running' && <LoaderCircle className="spin" />}
          {c.state === 'pending' && <Clock3 className="tool-clock" />}
        </span>
        <bdi className={c.name === 'bash' || c.args.path ? 'tool-code' : undefined}>
          {open && c.name === 'bash' ? fallback : subject}
        </bdi>
        {problem && <span className="negative">{status}</span>}
        {exit && <span className="negative">{exit}</span>}
        {c.omitted && <span>已省略</span>}
        <ChevronRight className="tool-arrow" />
      </summary>
      {open && <Detail c={c} record={record} />}
    </details>
  )
}

export function ToolCalls({
  line,
  expanded,
  children,
}: {
  line: Line
  expanded: boolean
  children: ReactNode
}) {
  return (
    <div className="tools">
      {line.calls?.map((c) => (
        <Tool key={c.id} c={currentToolCall(c)} record={line.id} expanded={expanded} />
      ))}
      <div className="tool-actions">{children}</div>
    </div>
  )
}
