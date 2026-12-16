import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  GitBranch,
  GitFork,
  Layers,
  Link2,
  LoaderCircle,
  MapPin,
  Minimize2,
  SquareTerminal,
} from 'lucide-react'
import type { Call, Line } from '../core/index.ts'
import { Rich } from './Rich.tsx'
import { CopyText, lookup, Mark, Meta, short, useTree } from './ui.tsx'

const names: Record<string, string> = {
  read: '读取文件',
  write: '写入文件',
  edit: '编辑文件',
  bash: '执行命令',
  list_branches: '查询分支',
  fork_tree: '分叉',
  send_branch: '投递消息',
  check_delivery: '核对投递',
  compress_context: '压缩上下文',
  read_tree: '读取历史',
  search_tree: '搜索历史',
  ask_context: '询问上下文',
}
const state: Record<string, string> = {
  pending: '待开始',
  running: '执行中',
  unknown: '结果未知，请核对外部状态',
  skipped: '未启动',
  error: '失败',
  aborted: '中止',
  done: '已完成',
}
function CallResult({ c, r }: { c: Call; r: Line }) {
  const { inspect } = useTree()
  const page = c.page
  const done = c.state === 'done'
  return (
    <section className="call">
      <div className="row">
        <b>{names[c.name] ?? c.name}</b>
        <code>{c.name}</code>
        <span className="grow" />
        <span className={done ? 'accent' : c.state === 'running' ? 'muted' : 'negative'}>
          {state[c.state]}
        </span>
      </div>
      <pre>{JSON.stringify(c.args, null, 2)}</pre>
      {c.progress && c.state === 'running' && <pre>{c.progress}</pre>}
      {c.omitted && <p>本次上下文已省略该项结果正文。历史原件仍保留。</p>}
      {page && (
        <p>
          {page.origin.startsWith('message/') ? '消息原文' : '返回片段'} · 第{' '}
          {page.start === page.end ? page.start : page.start + 1}–{page.end} 字，共 {page.total} 字
          {page.reason === 'no_space' ? ' · 本轮空间不足' : ''}
        </p>
      )}
      {c.text !== undefined && <pre className="raw">{c.text || '（无正文）'}</pre>}
      {c.truncated && <p className="negative">其余输出未保存，无法续读。</p>}
      {page?.expired && <p className="negative">续读材料已失效，保留本次实际返回的片段。</p>}
      {(done || page) && !page?.expired && (
        <div className="row">
          <button type="button" onClick={() => inspect({ kind: 'result', record: r.id, result: c.id })}>
            回查原件
          </button>
          {page?.cursor && (
            <button
              type="button"
              onClick={() => inspect({ kind: 'result', record: r.id, result: c.id, start: page.end })}
            >
              续读
            </button>
          )}
        </div>
      )}
    </section>
  )
}
function Tools({ line: r, expanded }: { line: Line; expanded: boolean }) {
  const list = r.calls ?? []
  if (!list.length) return null
  const active = list.filter((c) => c.state === 'running' || c.state === 'pending').length
  const problem = list.filter(
    (c) => c.state !== 'done' && c.state !== 'running' && c.state !== 'pending',
  ).length
  const omitted = list.filter((c) => c.omitted).length
  const current = list.find((c) => c.state === 'running') ?? list[0]
  const target = typeof current.args.path === 'string' ? current.args.path : undefined
  return (
    <details className="tools" open={expanded || undefined}>
      <summary>
        {!problem && !active ? (
          <CircleCheck className="accent" aria-label="已完成" />
        ) : problem ? (
          <CircleAlert className="negative" />
        ) : (
          <LoaderCircle className="spin" />
        )}
        {current.name === 'bash' && <SquareTerminal />}
        <span className="tool-label">
          {names[current.name] ?? current.name}
          {target && <bdi title={target}>{target}</bdi>}
        </span>
        {list.length > 1 && <span>共 {list.length} 项</span>}
        {!!active && <span>{active} 进行中</span>}
        {!!problem && <span className="negative">{problem} 异常或中断</span>}
        {!!omitted && <span>{omitted} 项已省略</span>}
        <ChevronRight />
      </summary>
      {list.map((c) => (
        <CallResult key={c.id} c={c} r={r} />
      ))}
    </details>
  )
}
export function RecordView({
  line: r,
  actions = false,
  expanded = false,
  highlight = false,
  continued = false,
}: {
  line: Line
  actions?: boolean
  expanded?: boolean
  highlight?: boolean
  continued?: boolean
}) {
  const { snapshot: s, branch: b, inspect, edit, writable } = useTree()
  const user = r.kind === 'message' && r.actor === 'user' && !r.from
  const replacement = r.kind === 'omit' || r.kind === 'summary'
  const branchMessage = r.kind === 'message' && !!r.from
  const name = user
    ? '你'
    : replacement
      ? r.kind === 'summary'
        ? r.automatic
          ? '自动压缩摘要'
          : '压缩摘要'
        : '主动省略'
      : branchMessage
        ? lookup(s, r.from)
        : 'Trees Agent'
  const range = { source: r.source, first: r.segment }
  return (
    <article
      data-record={r.id}
      aria-label={name}
      data-continued={continued}
      className={
        'entry ' +
        (user
          ? 'user-entry'
          : branchMessage
            ? 'from-entry'
            : replacement
              ? 'replaced-entry'
              : 'agent-entry') +
        (highlight ? ' found' : '')
      }
    >
      {!user &&
        !continued &&
        (replacement ? (
          <span className="avatar">
            <Layers />
          </span>
        ) : branchMessage ? (
          <span className="avatar">
            <GitBranch />
          </span>
        ) : (
          <Mark mini />
        ))}
      <div className="entry-text">
        <div className="entry-title">
          {!continued && <b>{name}</b>}
          {branchMessage && (
            <span className="chip">{r.actor === 'user' ? '用户发送' : 'Agent 发送'}</span>
          )}
          {!continued && r.branch !== b.id && <span className="chip">来自 {lookup(s, r.branch)}</span>}
          {r.inProgress && <small>进行中</small>}
          {r.interrupted && <small className="negative">已中断</small>}
        </div>
        <Meta input={r} />
        <div className="reading">
          {r.attachment ? (
            <button
              type="button"
              className="secondary"
              onClick={() => r.messageId && inspect({ kind: 'delivery', messageId: r.messageId })}
            >
              <Link2 />
              原文引用 · {r.attachment.characters} 字
            </button>
          ) : r.kind === 'response' || r.kind === 'summary' ? (
            <Rich text={r.text} />
          ) : (
            <div className="raw">{r.text}</div>
          )}
          <Tools line={r} expanded={expanded} />
          {r.inProgress && r.activity && !r.calls?.length && (
            <span className="muted">{r.activity}…</span>
          )}
        </div>
        <div className="entry-actions">
          {r.text && !r.attachment && <CopyText text={r.text} />}
          {r.from && r.messageId && (
            <button
              type="button"
              onClick={() => r.messageId && inspect({ kind: 'delivery', messageId: r.messageId })}
            >
              <Link2 />
              查看来源
            </button>
          )}
          {r.reference && (
            <button type="button" onClick={() => inspect({ kind: 'original', record: r.id })}>
              <Link2 />
              查看原文
            </button>
          )}
          {actions && writable && (
            <>
              <button type="button" onClick={() => edit('fork', range)}>
                <GitFork />
                分叉
              </button>
              <button type="button" onClick={() => edit('replace', range)}>
                <Minimize2 />
                压缩
              </button>
            </>
          )}
          {r.executionId && (
            <button type="button" onClick={() => inspect({ kind: 'turn', record: r.id })}>
              查看本轮输入
            </button>
          )}
          <button
            type="button"
            title={'记录 ' + r.id}
            aria-label={'查看记录位置 ' + short(r.id)}
            onClick={() => inspect({ kind: 'locations', record: r.id })}
          >
            <MapPin />
            <time>
              {new Date(r.created).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
            </time>
          </button>
        </div>
      </div>
    </article>
  )
}
