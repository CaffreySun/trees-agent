import { Ellipsis, GitBranch, GitFork, Layers, Link2, MapPin, Minimize2 } from 'lucide-react'
import type { Line } from '../core/index.ts'
import { AttachmentItems } from './Attachments.tsx'
import { Rich } from './Rich.tsx'
import { ToolCalls } from './ToolCalls.tsx'
import { CopyText, lookup, Mark, Menu, Meta, short, useTree } from './ui.tsx'

export function RecordView({
  line: r,
  actions = false,
  expanded = false,
  highlight = false,
  continued = false,
  connected = false,
}: {
  line: Line
  actions?: boolean
  expanded?: boolean
  highlight?: boolean
  continued?: boolean
  connected?: boolean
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
  const hasTools = !!r.calls?.length
  const copy = r.text && !r.attachment && <CopyText text={r.text} />
  const history = (
    <>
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
        {hasTools && '记录位置'}
        <time>
          {new Date(r.created).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
        </time>
      </button>
    </>
  )
  const range = { source: r.source, first: r.segment }
  return (
    <article
      data-record={r.id}
      aria-label={name}
      data-continued={continued}
      data-connected={connected}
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
          {r.inProgress && !hasTools && <small>进行中</small>}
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
          ) : (
            <>
              {!!r.attachments?.length && (
                <AttachmentItems attachments={r.attachments} label="消息附件" />
              )}
              {r.kind === 'response' || r.kind === 'summary'
                ? r.text && <Rich text={r.text} />
                : r.text && <div className="raw">{r.text}</div>}
            </>
          )}
          {hasTools && (
            <ToolCalls line={r} expanded={expanded}>
              {copy}
              <Menu icon={<Ellipsis />} label="本轮操作">
                {history}
              </Menu>
            </ToolCalls>
          )}
          {r.inProgress && r.activity && !r.calls?.length && (
            <span className="muted">{r.activity}…</span>
          )}
        </div>
        <div className="entry-actions">
          {!hasTools && copy}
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
          {!hasTools && history}
        </div>
      </div>
    </article>
  )
}
