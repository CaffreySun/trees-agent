import { Ellipsis, GitBranch, GitFork, Layers, Link2, MapPin, Minimize2 } from 'lucide-react'
import type { Line } from '../core/index.ts'
import { AttachmentItems } from './Attachments.tsx'
import { useLocale, useT } from './i18n.tsx'
import { MessageActions } from './plugins/Messages.tsx'
import { Rich } from './Rich.tsx'
import { ToolCalls } from './ToolCalls.tsx'
import { CopyText, lookup, Mark, Menu, Meta, short, useTree } from './ui.tsx'

export function RecordView({
  line: r,
  chat = false,
  actions = false,
  expanded = false,
  highlight = false,
  continued = false,
  connected = false,
}: {
  line: Line
  chat?: boolean
  actions?: boolean
  expanded?: boolean
  highlight?: boolean
  continued?: boolean
  connected?: boolean
}) {
  const { snapshot: s, branch: b, inspect, edit, writable } = useTree()
  const tr = useT()
  const locale = useLocale()
  const user = r.kind === 'message' && r.actor === 'user' && !r.from
  const replacement = r.kind === 'omit' || r.kind === 'summary'
  const branchMessage = r.kind === 'message' && !!r.from
  const name = user
    ? tr('shell.record.you')
    : replacement
      ? r.kind === 'summary'
        ? r.automatic
          ? tr('common.context.autoSummary')
          : tr('common.context.summary')
        : tr('shell.record.omitted')
      : branchMessage
        ? lookup(s, r.from)
        : 'Trees Agent'
  const hasTools = !!r.calls?.length
  const copy = r.text && !r.attachment && <CopyText text={r.text} />
  const history = (
    <>
      {r.executionId && (
        <button type="button" onClick={() => inspect({ kind: 'turn', record: r.id })}>
          {tr('shell.record.viewTurn')}
        </button>
      )}
      <button
        type="button"
        title={tr('shell.record.recordTitle', { id: r.id })}
        aria-label={tr('shell.record.locationAria', { short: short(r.id) })}
        onClick={() => inspect({ kind: 'locations', record: r.id })}
      >
        <MapPin />
        {hasTools && tr('shell.record.location')}
        <time>
          {new Date(r.created).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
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
            <span className="chip">
              {r.actor === 'user' ? tr('shell.record.sentByUser') : tr('shell.record.sentByAgent')}
            </span>
          )}
          {!continued && r.branch !== b.id && (
            <span className="chip">
              {tr('shell.record.fromBranch', { branch: lookup(s, r.branch) })}
            </span>
          )}
          {r.inProgress && !hasTools && <small>{tr('shell.record.inProgress')}</small>}
          {r.interrupted && <small className="negative">{tr('shell.record.interrupted')}</small>}
        </div>
        <Meta input={r} />
        <div className="reading">
          {!!r.attachments?.length && (
            <AttachmentItems attachments={r.attachments} label={tr('shell.record.attachments')} />
          )}
          {r.attachment ? (
            <button
              type="button"
              className="secondary"
              onClick={() => r.messageId && inspect({ kind: 'delivery', messageId: r.messageId })}
            >
              <Link2 />
              {tr('shell.record.quote', { count: r.attachment.characters })}
            </button>
          ) : (
            r.text && (
              <div className="plugin-message-text">
                {r.kind === 'response' || r.kind === 'summary' ? (
                  <Rich text={r.text} />
                ) : (
                  <div className="raw">{r.text}</div>
                )}
              </div>
            )
          )}
          {hasTools && (
            <ToolCalls line={r} expanded={expanded}>
              {copy}
              {chat && <MessageActions line={r} />}
              <Menu icon={<Ellipsis />} label={tr('shell.record.turnMenu')}>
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
          {chat && !hasTools && <MessageActions line={r} />}
          {r.from && r.messageId && (
            <button
              type="button"
              onClick={() => r.messageId && inspect({ kind: 'delivery', messageId: r.messageId })}
            >
              <Link2 />
              {tr('shell.record.viewSource')}
            </button>
          )}
          {r.reference && (
            <button type="button" onClick={() => inspect({ kind: 'original', record: r.id })}>
              <Link2 />
              {tr('shell.record.viewOriginal')}
            </button>
          )}
          {actions && writable && (
            <>
              <button type="button" onClick={() => edit('fork', range)}>
                <GitFork />
                {tr('shell.action.fork')}
              </button>
              <button type="button" onClick={() => edit('replace', range)}>
                <Minimize2 />
                {tr('shell.action.compress')}
              </button>
            </>
          )}
          {!hasTools && history}
        </div>
      </div>
    </article>
  )
}
