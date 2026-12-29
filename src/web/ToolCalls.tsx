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
  Plug,
  Save,
  Search,
  Send,
  SquareTerminal,
  Wrench,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import type { Call, Line } from '../core/index.ts'
import { catalogs, type MessageKey } from '../i18n/index.ts'
import { useT } from './i18n.tsx'
import { t } from './locale.ts'
import { McpName, mcpLabel } from './McpName.tsx'
import { policyLabel } from './McpTools.tsx'
import { ToolSnapshot, TurnSnapshots } from './plugins/Messages.tsx'
import { CopyText, lookup, useTree } from './ui.tsx'

// Keep the tool's identity stable through every state. The last value is
// used only when the request doesn't name a specific object.
const tools = new Map<string, [LucideIcon, MessageKey, MessageKey]>([
  ['read', [FileText, 'composer.tool.read', 'composer.tool.subject.file']],
  ['write', [Save, 'composer.tool.write', 'composer.tool.subject.file']],
  ['edit', [PencilLine, 'composer.tool.edit', 'composer.tool.subject.file']],
  ['bash', [SquareTerminal, 'composer.tool.bash', 'composer.tool.subject.bash']],
  ['mcp_list_tools', [Plug, 'mcp.listTools', 'mcp.allServers']],
  ['mcp_call_tool', [Plug, 'mcp.callTool', 'mcp.callTool']],
  [
    'list_trees_branches',
    [GitBranch, 'composer.tool.listBranches', 'composer.tool.subject.allBranches'],
  ],
  ['fork_trees_branch', [GitFork, 'composer.tool.forkBranch', 'composer.tool.subject.newBranch']],
  ['send_to_trees_branch', [Send, 'composer.tool.sendMessage', 'composer.tool.subject.branchMessage']],
  ['check_delivery', [MailCheck, 'composer.tool.checkDelivery', 'composer.tool.subject.receipt']],
  ['compress_context', [Minimize2, 'composer.tool.compressContext', 'composer.tool.subject.summary']],
  ['read_tree', [History, 'composer.tool.readTree', 'composer.tool.subject.history']],
  ['search_tree', [Search, 'composer.tool.searchTree', 'composer.tool.subject.history']],
  ['ask_context', [MessageCircleQuestion, 'composer.tool.askContext', 'composer.tool.subject.selected']],
])
const states: Record<Call['state'], MessageKey> = {
  pending: 'composer.tool.state.pending',
  running: 'composer.tool.state.running',
  done: 'composer.tool.state.done',
  unknown: 'composer.tool.state.unknown',
  skipped: 'composer.tool.state.skipped',
  error: 'composer.tool.state.error',
  aborted: 'composer.tool.state.aborted',
}

function field(value: unknown, key: string) {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined
}

const labels = new Map<string, MessageKey>(
  Object.entries({
    path: 'composer.tool.label.path',
    offset: 'composer.tool.label.offset',
    limit: 'composer.tool.label.limit',
    content: 'composer.tool.label.content',
    edits: 'composer.tool.label.edits',
    oldText: 'composer.tool.label.oldText',
    newText: 'composer.tool.label.newText',
    command: 'composer.tool.label.command',
    timeout: 'composer.tool.label.timeout',
    branch: 'composer.tool.label.branch',
    name: 'composer.tool.label.name',
    from: 'composer.tool.label.from',
    task: 'composer.tool.label.task',
    to: 'composer.tool.label.to',
    message: 'composer.tool.label.message',
    messageId: 'composer.tool.label.messageId',
    text: 'composer.tool.label.text',
    attachments: 'composer.tool.label.attachments',
    term: 'composer.tool.label.term',
    scope: 'composer.tool.label.scope',
    references: 'composer.tool.label.references',
    target: 'composer.tool.label.target',
    question: 'composer.tool.label.question',
    selection: 'composer.tool.label.selection',
    operation: 'composer.tool.label.operation',
    focus: 'composer.tool.label.focus',
    mode: 'composer.tool.label.mode',
    first: 'composer.tool.label.first',
    last: 'composer.tool.label.last',
    current: 'composer.tool.label.current',
    record: 'composer.tool.label.record',
    source: 'composer.tool.label.source',
    range: 'composer.tool.label.range',
    result: 'composer.tool.label.result',
    cursor: 'composer.tool.label.cursor',
    calls: 'composer.tool.label.calls',
    args: 'composer.tool.label.args',
    lines: 'composer.tool.label.lines',
    locations: 'composer.tool.label.locations',
    state: 'composer.tool.label.state',
  }),
)
// Render untrusted arguments as plain text. Keep objects and arrays readable
// without turning command strings, file contents or messages into markup.
function describe(value: unknown, depth = 0): string {
  if (value === null) return t('composer.tool.empty')
  if (typeof value === 'boolean') return value ? t('composer.tool.yes') : t('composer.tool.no')
  if (typeof value !== 'object') return String(value)
  if (depth >= 12) return '…'
  const list = Array.isArray(value)
  return Object.entries(value)
    .map(([key, v]) => {
      const known = labels.get(key)
      const label = list ? String(Number(key) + 1) + '.' : known ? t(known) : key
      const text = describe(v, depth + 1)
      return '  '.repeat(depth) + label + (v && typeof v === 'object' ? '\n' : '  ') + text
    })
    .join('\n')
}

function Command({ command, timeout }: { command: string; timeout: unknown }) {
  const tr = useT()
  return (
    <div className="command-input">
      <span aria-hidden="true">$</span>
      <pre className="raw" dir="ltr">
        {command}
      </pre>
      {typeof timeout === 'number' && <small>{tr('composer.tool.timeout', { timeout })}</small>}
      <CopyText text={command} label={tr('composer.tool.copyCommand')} />
    </div>
  )
}

function isMcp(c: Call) {
  return c.name === 'mcp_list_tools' || c.name === 'mcp_call_tool'
}

// Saved errors contain plain text in the host's language at the time of the
// call. Avoid a second notice on these receipts. Older tool errors may have
// no host notice, so keep the fallback for them.
const mcpNotices = new Set(
  Object.values(catalogs).flatMap((messages) => [
    messages['server.mcp.denied'],
    messages['server.mcp.invalid'],
    messages['server.mcp.unavailable'],
    messages['error.mcp_timeout'],
    messages['error.mcp_disconnected'],
    messages['error.mcp_cancelled'],
    messages['error.mcp_invalid_response'],
    messages['error.mcp_call_failed'],
  ]),
)
const mcpErrorHeaders = Object.values(catalogs).map(
  (messages) => messages['server.mcp.externalError'] + '\n',
)

function hasMcpNotice(text = '') {
  return mcpNotices.has(text) || mcpErrorHeaders.some((header) => text.startsWith(header))
}

function output(c: Call) {
  const text = c.text
  if (text === undefined) return {}
  // External JSON can look like a Trees delivery receipt. Keep it literal.
  if (isMcp(c)) return { body: text }
  // Write and edit receipts are model-facing text saved in one fixed shape.
  // Show the same fact in the interface language without touching the record.
  if ((c.name === 'write' || c.name === 'edit') && c.state === 'done' && !c.page) {
    const receipt = /^已(写入|编辑) ([\s\S]+)$/.exec(text)
    if (receipt)
      return {
        body: t(receipt[1] === '写入' ? 'composer.tool.output.wrote' : 'composer.tool.output.edited', {
          path: receipt[2],
        }),
      }
  }
  // The local shell appends its exit status to the final saved output.
  // Only separate the last trailer. Never trim a partial page or progress.
  if (c.name === 'bash' && c.exitCode !== undefined) {
    const status = '\n[退出码 ' + c.exitCode + ']'
    if (text.endsWith(status)) {
      const head = text.slice(0, -status.length).replace(/\n$/, '')
      if (!c.page) return { body: head }
      return { body: head + '\n' + t('composer.tool.exitLine', { code: c.exitCode }) }
    }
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
        const states = new Map<string, MessageKey>(
          Object.entries({
            idle: 'composer.tool.branch.idle',
            running: 'composer.tool.branch.running',
            waiting: 'composer.tool.branch.waiting',
            stopped: 'composer.tool.branch.stopped',
          }),
        )
        return {
          body: result
            .map((b) => {
              const state = states.get(String(field(b, 'state')))
              const queued = field(b, 'queued')
              return [
                field(b, 'name'),
                state && t(state),
                queued ? t('composer.tool.queued', { count: String(queued) }) : null,
              ]
                .filter(Boolean)
                .join(' · ')
            })
            .join('\n'),
        }
      }
      const state = field(result, 'state')
      if (c.name === 'ask_context') {
        const answer = field(result, 'answer')
        if (typeof answer === 'string') return { body: answer }
      }
      if (c.name === 'compress_context')
        return {
          body: t(
            field(result, 'mode') === 'omit'
              ? 'composer.tool.output.omitted'
              : 'composer.tool.output.summary',
          ),
        }
      if (c.name === 'search_tree' && Array.isArray(result))
        return {
          body: result.length
            ? result.map((hit) => field(hit, 'preview')).join('\n\n')
            : t('composer.tool.output.noMatches'),
        }
      if (c.name === 'read_tree') return { body: describe(result) }
      if (c.name === 'fork_trees_branch')
        return {
          body: t(
            state === 'queued' ? 'composer.tool.output.forkedWithTask' : 'composer.tool.output.forked',
          ),
        }
      if (state === 'queued') return { body: t('composer.tool.output.queued') }
      if (state === 'written') return { body: t('composer.tool.output.written') }
      if (state === 'cancelled') return { body: t('composer.tool.output.cancelled') }
    } catch {
      // Incomplete results may contain plain text.
    }
  }
  return { body: text }
}

function Detail({ c, record }: { c: Call; record: string }) {
  const tr = useT()
  const { inspect, snapshot } = useTree()
  const page = c.page
  const { body } = output(c)
  const command = c.name === 'bash' && typeof c.args.command === 'string' ? c.args.command : undefined
  const message = c.name === 'send_to_trees_branch' ? field(c.args.message, 'text') : undefined
  let parameters = ''
  if (isMcp(c)) parameters = JSON.stringify(c.args, null, 2)
  else if (typeof message === 'string' && field(c.args.message, 'attachments') === undefined)
    parameters = message
  else if (c.name === 'send_to_trees_branch' && typeof c.args.to === 'string')
    parameters = describe({ ...c.args, to: lookup(snapshot, c.args.to) })
  else if (c.name === 'list_trees_branches' && typeof c.args.branch === 'string')
    parameters = lookup(snapshot, c.args.branch)
  else if (command === undefined) parameters = describe(c.args)
  return (
    <div className="tool-detail">
      {c.name === 'mcp_call_tool' && c.authorization && (
        <p className="muted">
          {tr('mcp.decision', {
            decision: tr(`mcp.decision.${c.authorization.decision}`),
            policy: tr(policyLabel(c.authorization.policy)),
          })}
        </p>
      )}
      {command !== undefined && <Command command={command} timeout={c.args.timeout} />}
      {parameters && <pre className="raw tool-parameters">{parameters}</pre>}
      {c.progress && c.state === 'running' && <pre className="raw">{c.progress}</pre>}
      {c.state === 'unknown' && <p className="negative">{tr('composer.tool.unknownNotice')}</p>}
      {c.name === 'mcp_call_tool' &&
        (c.state === 'aborted' || (c.state === 'error' && !hasMcpNotice(body))) && (
          <p className="negative">{tr('mcp.check')}</p>
        )}
      {c.omitted && <p>{tr('composer.tool.omittedNotice')}</p>}
      {page && (
        <p>
          {tr('composer.tool.page.range', {
            origin: tr(
              page.origin.startsWith('message/')
                ? 'composer.tool.page.message'
                : 'composer.tool.page.excerpt',
            ),
            start: page.start === page.end ? page.start : page.start + 1,
            end: page.end,
            total: page.total,
          }) + (page.reason === 'no_space' ? tr('composer.tool.page.noSpace') : '')}
        </p>
      )}
      {body !== undefined && (
        <pre className="raw tool-output">{body || tr('composer.tool.emptyOutput')}</pre>
      )}
      <ToolSnapshot call={c} record={record} />
      {c.truncated && <p className="negative">{tr('composer.tool.truncated')}</p>}
      {page?.expired && <p className="negative">{tr('composer.tool.expired')}</p>}
      <div className="tool-links">
        {c.exitCode === 0 && <span className="muted">{tr('composer.tool.exitZero')}</span>}
        {(c.state === 'done' || page) && !page?.expired && (
          <>
            <button type="button" onClick={() => inspect({ kind: 'result', record, result: c.id })}>
              {tr('composer.tool.viewSaved')}
            </button>
            {page?.cursor && (
              <button
                type="button"
                onClick={() => inspect({ kind: 'result', record, result: c.id, start: page.end })}
              >
                {tr('composer.tool.continue')}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function Tool({ c, record, expanded }: { c: Call; record: string; expanded: boolean }) {
  const tr = useT()
  const { snapshot } = useTree()
  const [open, setOpen] = useState(expanded)
  const omit = c.name === 'compress_context' && field(c.args.operation, 'mode') === 'omit'
  const known = tools.get(c.name)
  const Icon = omit ? ListMinus : (known?.[0] ?? Wrench)
  const action = omit ? tr('composer.tool.omitContext') : known ? tr(known[1]) : c.name
  const fallback = omit ? tr('composer.tool.subject.selected') : known ? tr(known[2]) : c.name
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
  const mcp = isMcp(c)
  const server = mcp && typeof c.args.server === 'string' && c.args.server
  const tool = c.name === 'mcp_call_tool' && typeof c.args.tool === 'string' && c.args.tool
  const all = c.name === 'mcp_list_tools' && !server
  const subject = mcp
    ? [
        action,
        all && fallback,
        server && tr('mcp.server') + ' ' + mcpLabel(server),
        tool && tr('mcp.tool') + ' ' + mcpLabel(tool),
      ]
        .filter(Boolean)
        .join(' · ')
    : preview || fallback
  const status = tr(states[c.state])
  const problem = c.state !== 'done' && c.state !== 'pending' && c.state !== 'running'
  const exit =
    c.exitCode !== undefined && c.exitCode !== 0
      ? tr('composer.tool.exitCode', { code: c.exitCode })
      : undefined
  const hint = [action, status, exit].filter(Boolean).join(' · ')
  return (
    <details
      className="call"
      open={expanded || undefined}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary
        title={mcp ? subject + ' · ' + status : hint}
        aria-label={
          (mcp ? status : hint) +
          ' · ' +
          subject +
          (c.omitted ? ' · ' + tr('composer.tool.resultOmitted') : '')
        }
      >
        <span
          className={'tool-symbol' + (problem ? ' negative' : c.state === 'running' ? ' accent' : '')}
          aria-hidden="true"
        >
          <Icon />
          {c.state === 'running' && <LoaderCircle className="spin" />}
          {c.state === 'pending' && <Clock3 className="tool-clock" />}
        </span>
        {mcp ? (
          <bdi className="mcp-subject" dir="ltr">
            {action}
            {all && ' · ' + fallback}
            {server && (
              <>
                {' '}
                · <McpName name={server} />
              </>
            )}
            {tool && (
              <>
                {' '}
                · <McpName name={tool} />
              </>
            )}
          </bdi>
        ) : (
          <bdi className={c.name === 'bash' || c.args.path ? 'tool-code' : undefined}>
            {open && c.name === 'bash' ? fallback : subject}
          </bdi>
        )}
        {(problem || mcp) && <span className={problem ? 'negative' : 'muted'}>{status}</span>}
        {exit && <span className="negative">{exit}</span>}
        {c.omitted && <span>{tr('composer.tool.omittedTag')}</span>}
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
        <Tool key={c.id} c={c} record={line.id} expanded={expanded} />
      ))}
      <TurnSnapshots line={line} />
      <div className="tool-actions">{children}</div>
    </div>
  )
}
