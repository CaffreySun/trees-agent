import {
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  GitFork,
  History,
  List,
  LoaderCircle,
  Minimize2,
  Send,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Line } from '../core/index.ts'
import { Composer } from './Composer.tsx'
import { Fault } from './client.ts'
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { RecordView } from './Record.tsx'
import { levelText } from './thinking.ts'
import type { Page, Segment } from './types.ts'
import { contextLabels, Load, lookup, modelTitle, recordCount, useTree } from './ui.tsx'

export function PageActions({
  page,
  load,
}: {
  page: Page
  load: (p: { before?: string; after?: string }) => void
}) {
  const tr = useT()
  if (!page.lines.length || (!page.start && page.total === page.end)) return null
  return (
    <div className="paging">
      <button
        type="button"
        disabled={page.start === 0}
        onClick={() => load({ before: page.lines[0].id })}
      >
        <ChevronLeft />
        {tr('shell.history.older')}
      </button>
      <small>
        {page.start + 1} – {page.end} / {page.total}
      </small>
      <button
        type="button"
        disabled={page.end === page.total}
        onClick={() => load({ after: page.lines.at(-1)?.id })}
      >
        {tr('shell.history.newer')}
        <ChevronRight />
      </button>
      <button type="button" disabled={page.end === page.total} onClick={() => load({})}>
        {tr('shell.history.latest')}
      </button>
    </div>
  )
}
function Context() {
  const { branch: b, snapshot: s, writable, read, edit, inspect } = useTree()
  const tr = useT()
  const { value, error } = useLoad<{ source: string; segments: Segment[] }>(
    b.id,
    (signal) => read({ kind: 'segments', source: b.source }, signal),
    b.source + '/' + (b.active ?? ''),
  )
  const rows = value?.segments ?? []
  // During a refresh the visible previews still refer to the previous version.
  const source = value?.source ?? b.source
  const labels = contextLabels(s, rows)
  const Caption = s.info.archived ? 'div' : 'label'
  const [from, start] = useState(''),
    [to, end] = useState('')
  const i = rows.findIndex((x) => x.id === from),
    j = rows.findIndex((x) => x.id === to)
  const selected = i < 0 || j < 0 ? [] : rows.slice(Math.min(i, j), Math.max(i, j) + 1)
  const checked = new Set(selected.map((r) => r.id))
  const range = { source, first: selected[0]?.id, last: selected.at(-1)?.id }
  function toggle(id: string) {
    if (from && from === to && from !== id && i >= 0) end(id)
    else if (checked.has(id)) {
      start('')
      end('')
    } else {
      start(id)
      end(id)
    }
  }
  return (
    <section className="context-view">
      <div className="selection-bar">
        <div className="content-width">
          <div className="row wrap">
            <h2>{tr('shell.context.current')}</h2>
            {value && (
              <small role="status" className={selected.length ? 'accent' : undefined}>
                {selected.length
                  ? tr('shell.context.selected', { records: recordCount(selected) })
                  : recordCount(rows)}
              </small>
            )}
            <span className="grow" />
            <button type="button" onClick={() => inspect({ kind: 'replacements', branch: b.id })}>
              <History />
              {tr('shell.action.replacements')}
            </button>
          </div>
          {!s.info.archived && (
            <div className="row wrap">
              <button
                type="button"
                disabled={!rows.length}
                onClick={() => {
                  start(rows[0].id)
                  end(rows.at(-1)?.id ?? '')
                }}
              >
                {tr('shell.context.selectAll')}
              </button>
              <button
                type="button"
                disabled={!selected.length}
                onClick={() => {
                  start('')
                  end('')
                }}
              >
                {tr('shell.context.clear')}
              </button>
              {rows.length > 1 && selected.length < 2 && (
                <small className="selection-help">
                  {selected.length ? tr('shell.context.selectSecond') : tr('shell.context.selectEnds')}
                </small>
              )}
              <span className="grow" />
              <button
                type="button"
                className="secondary"
                disabled={!selected.length || !writable || s.branches.length === 1}
                onClick={() => edit('sendSummary', range)}
              >
                <Send />
                {tr('shell.action.sendSummary')}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!selected.length || !writable}
                onClick={() => edit('replace', range)}
              >
                <Minimize2 />
                {tr('shell.action.compress')}
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="context-scroll">
        <div className="content-width">
          {!value ? (
            <Load error={error} />
          ) : !rows.length ? (
            <p className="muted">{tr('shell.context.empty')}</p>
          ) : (
            rows.map((r, n) => (
              <section key={r.id} className={'segment-row' + (checked.has(r.id) ? ' chosen' : '')}>
                <Caption className="context-caption">
                  {!s.info.archived && (
                    <input
                      type="checkbox"
                      aria-label={tr('shell.context.selectAria', { choice: labels[n].choice })}
                      checked={checked.has(r.id)}
                      onChange={() => toggle(r.id)}
                    />
                  )}
                  <span className="reading">
                    {labels[n].tag && <span className="chip">{labels[n].tag}</span>}
                    {labels[n].text}
                  </span>
                </Caption>
                <div className="row wrap context-actions">
                  <button
                    type="button"
                    onClick={() =>
                      inspect({
                        kind: 'source',
                        branch: b.id,
                        source,
                        record: r.first,
                        segment: r.id,
                        title: tr('shell.context.recordTitle'),
                      })
                    }
                  >
                    <List />
                    {tr('shell.context.viewRecords', { count: r.count })}
                  </button>
                  {writable && (
                    <button type="button" onClick={() => edit('fork', { source, first: r.id })}>
                      <GitFork />
                      {tr('shell.context.forkHere')}
                    </button>
                  )}
                  {r.running && (
                    <small className="row accent">
                      <LoaderCircle className="spin" />
                      {tr('shell.context.responding')}
                    </small>
                  )}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </section>
  )
}
function adjacentReply(line: Line, other?: Line) {
  return (
    line.kind === 'response' &&
    other?.kind === 'response' &&
    line.branch === other.branch &&
    line.segment === other.segment
  )
}
type Offset = { before?: string; after?: string; around?: string }
const limit = 80
function pageCenter(page: Page) {
  return (page.lines[limit / 2] ?? page.lines[0])?.id
}
const positions = new Map<
  string,
  { cursor: Offset; anchor?: string; center?: string; top: number; bottom: boolean }
>()
function Chat() {
  const { snapshot: s, branch: b, space, read, inspect } = useTree()
  const tr = useT()
  const scroll = useRef<HTMLDivElement>(null)
  const [{ cursor, visit }, load] = useState<{ cursor: Offset; visit: number }>(() => ({
    cursor: positions.get(b.id)?.cursor ?? {},
    visit: 0,
  }))
  const fixed = !!(cursor.before || cursor.after || cursor.around)
  const [fresh, mark] = useState(false)
  const keepBottom = useRef(positions.get(b.id)?.bottom ?? true)
  const last = useRef<Line | undefined>(undefined)
  const { value: page, error } = useLoad<Page>(
    b.id + '/' + visit,
    async (signal) => {
      const query = { kind: 'history', selection: { current: b.id }, limit, ...cursor }
      // Center the page on the same record while reading above the bottom.
      const center = () => (fixed || keepBottom.current ? undefined : positions.get(b.id)?.center)
      const aroundRecord = async (around: string) => {
        try {
          return await read<Page>({ ...query, around }, signal)
        } catch (e) {
          if (!(e instanceof Fault && e.message === 'stale_point')) throw e
        }
      }
      const fetchPage = async (around?: string) => {
        if (!around) return read<Page>(query, signal)
        const page = await aroundRecord(around)
        if (page) return page
        // Another tab can replace the middle record but leave the line the
        // reader actually sees intact. Try that line before the newest page.
        const anchor = positions.get(b.id)?.anchor
        if (anchor && anchor !== around) {
          const visible = await aroundRecord(anchor)
          if (visible) return visible
        }
        return read<Page>(query, signal)
      }
      const requested = center()
      const result = await fetchPage(requested)
      // The reader may have scrolled after the request left the browser.
      const current = center()
      return current === requested ? result : fetchPage(current)
    },
    s.version,
  )
  const show = (p: Offset) => {
    positions.delete(b.id)
    load({ cursor: p, visit: visit + 1 })
    keepBottom.current = !p.after
    mark(false)
  }
  useLayoutEffect(() => {
    const host = scroll.current
    if (!host || !page) return
    const end = page.lines.at(-1)
    const old = positions.get(b.id)
    if (keepBottom.current) host.scrollTop = host.scrollHeight
    else {
      if (old?.anchor) {
        const anchor = host.querySelector<HTMLElement>('[data-record="' + CSS.escape(old.anchor) + '"]')
        if (anchor) {
          host.scrollTop +=
            anchor.getBoundingClientRect().top - host.getBoundingClientRect().top - old.top
          old.center = pageCenter(page)
        }
      }
      if (!fixed && page.end < page.total) mark(true)
      else if (end && last.current && end.id !== last.current.id)
        mark(host.scrollHeight - host.clientHeight - host.scrollTop >= 35)
    }
    last.current = end
  }, [page, b.id, fixed])
  useEffect(() => {
    const host = scroll.current,
      content = host?.firstElementChild
    if (!host || !content) return
    const observer = new ResizeObserver(() => {
      if (keepBottom.current) host.scrollTop = host.scrollHeight
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [])
  function remember(inspecting = false) {
    const host = scroll.current
    if (!host || !page) return
    keepBottom.current =
      !inspecting &&
      (fixed || page.end === page.total) &&
      host.scrollHeight - host.clientHeight - host.scrollTop < 35
    const top = host.getBoundingClientRect().top
    const first = Array.from(host.querySelectorAll<HTMLElement>('[data-record]')).find(
      (x) => x.getBoundingClientRect().bottom > top,
    )
    if (keepBottom.current && !fixed) mark(false)
    positions.set(b.id, {
      cursor,
      center: pageCenter(page),
      anchor: first?.dataset.record,
      top: first ? first.getBoundingClientRect().top - top : 0,
      bottom: keepBottom.current,
    })
  }
  const busy = b.state === 'running' && page?.end === page?.total && !page?.lines.at(-1)?.inProgress
  return (
    <>
      <div className="chat-wrap">
        <div
          ref={scroll}
          className="chat-scroll"
          onScroll={() => remember()}
          onClickCapture={(e) => {
            // Hold the reading position while opening. Recheck after a collapse
            // in case the conversation now fits without scrolling.
            if (!(e.target instanceof Element)) return
            const details = e.target.closest('.tools summary')?.closest('details')
            if (!details) return
            if (details.open) requestAnimationFrame(() => remember())
            else remember(true)
          }}
        >
          <div className="content-width timeline">
            {b.origin && (
              <button
                className="origin"
                type="button"
                onClick={() =>
                  b.origin &&
                  inspect({ kind: 'source', ...b.origin, title: tr('shell.history.origin.title') })
                }
              >
                <GitBranch />
                {b.origin.record
                  ? tr('shell.history.origin.fork', { branch: lookup(s, b.origin.branch) })
                  : tr('shell.history.origin.start', { branch: lookup(s, b.origin.branch) })}
              </button>
            )}
            {!page ? (
              <Load error={error} />
            ) : (
              <>
                <PageActions page={page} load={show} />
                {!page.total && (
                  <div className="first-message">
                    <GitBranch />
                    <h2>{lookup(s, b.id)}</h2>
                    <p className="muted">
                      {s.info.archived
                        ? tr('shell.history.emptyArchived')
                        : tr('shell.history.emptyHint')}
                    </p>
                  </div>
                )}
                {page.lines.map((line, n) => {
                  const start = line.segment !== page.lines[n - 1]?.segment
                  const next = page.lines[n + 1]
                  const end = line.segment !== next?.segment
                  return (
                    <div key={line.id}>
                      {start && n > 0 && <hr className="segment-boundary" />}
                      <RecordView
                        line={line}
                        actions={end}
                        connected={adjacentReply(line, next)}
                        continued={adjacentReply(line, page.lines[n - 1])}
                      />
                    </div>
                  )
                })}
                {error && <Load error={error} />}
              </>
            )}
            {(busy ||
              (b.executionModel &&
                (b.executionModel !== b.model ||
                  b.executionThinking !==
                    (b.thinking ?? space.connections.find((x) => x.id === b.model)?.recommended)))) && (
              <p className="muted row waiting" role="status">
                <LoaderCircle className="spin" />
                {b.retry
                  ? tr('shell.history.retry', {
                      seconds: b.retry.seconds,
                      attempt: b.retry.attempt,
                      count: b.retry.count,
                    })
                  : busy
                    ? tr('shell.history.waitingModel')
                    : tr('shell.history.using')}{' '}
                · {modelTitle(space, b.executionModel)}
                {b.executionThinking &&
                  tr('shell.history.thinking', { level: levelText[b.executionThinking] })}
              </p>
            )}
            {page && !!page.total && page.end < page.total && <PageActions page={page} load={show} />}
          </div>
        </div>
        {(fresh || fixed) && (
          <button
            className="to-bottom secondary"
            type="button"
            onClick={() => {
              show({})
              if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
            }}
          >
            <ArrowDown />
            {fresh ? tr('shell.history.viewNew') : tr('shell.history.backToLatest')}
          </button>
        )}
      </div>
      {s.info.archived ? (
        <div className="archive-tip">{tr('shell.history.archiveTip')}</div>
      ) : (
        <Composer />
      )}
    </>
  )
}
export function Conversation({ mode }: { mode: 'chat' | 'context' }) {
  const { branch } = useTree()
  return mode === 'chat' ? <Chat key={branch.id} /> : <Context key={branch.id} />
}
