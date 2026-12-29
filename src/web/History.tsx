import {
  ArrowDown,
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
import { describe, Fault } from './client.ts'
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { SelectionActions } from './plugins/Messages.tsx'
import { RecordView } from './Record.tsx'
import { levelText } from './thinking.ts'
import type { Page, Segment } from './types.ts'
import { contextLabels, Load, lookup, modelTitle, recordCount, useTree } from './ui.tsx'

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
type HistoryView = { source: string; lines: Line[]; start: number; total: number }
type SavedPosition = { anchor?: string; top: number; bottom: boolean; view?: HistoryView }
const savedPositions = new Map<string, SavedPosition>()
const keepPosition = 8
function savePosition(id: string, value: SavedPosition) {
  savedPositions.delete(id)
  savedPositions.set(id, value)
  while (savedPositions.size > keepPosition) {
    const oldest = savedPositions.keys().next().value
    if (oldest === undefined) break
    savedPositions.delete(oldest)
  }
}
const limit = 80
const topLoad = 120
const bottomFollow = 35
function fromPage(page: Page): HistoryView {
  return { source: page.source, lines: page.lines, start: page.start, total: page.total }
}
function firstVisible(host: HTMLElement) {
  const top = host.getBoundingClientRect().top
  return Array.from(host.querySelectorAll<HTMLElement>('[data-record]')).find(
    (x) => x.getBoundingClientRect().bottom > top,
  )
}
function tailChanged(a: Line, b: Line) {
  return (
    a.text !== b.text ||
    a.activity !== b.activity ||
    a.inProgress !== b.inProgress ||
    a.interrupted !== b.interrupted ||
    a.truncated !== b.truncated ||
    JSON.stringify(a.calls ?? null) !== JSON.stringify(b.calls ?? null)
  )
}
function advanced(prev: HistoryView, next: HistoryView) {
  const lastOld = prev.lines.at(-1)
  if (!lastOld) return next.lines.length > 0
  const lastNew = next.lines.at(-1)
  if (!lastNew) return false
  const index = next.lines.findIndex((x) => x.id === lastOld.id)
  if (index >= 0) return index < next.lines.length - 1 ? true : tailChanged(lastOld, lastNew)
  return false
}
function Chat() {
  const { snapshot: s, branch: b, space, read, inspect } = useTree()
  const tr = useT()
  const scroll = useRef<HTMLDivElement>(null)
  const initial = savedPositions.get(b.id)
  const [view, setView] = useState<HistoryView | undefined>(() => initial?.view)
  const viewRef = useRef(view)
  const [fresh, mark] = useState(false)
  const [error, fail] = useState<string | undefined>(undefined)
  const keepBottom = useRef(initial?.bottom ?? true)
  const anchor = useRef<{ id: string; top: number } | undefined>(
    initial && !initial.bottom && initial.anchor ? { id: initial.anchor, top: initial.top } : undefined,
  )
  const alive = useRef(true)
  const abort = useRef<AbortController | null>(null)
  if (!abort.current) abort.current = new AbortController()
  const chain = useRef<Promise<void>>(Promise.resolve())
  const syncing = useRef(false)
  const older = useRef(false)
  const syncRef = useRef<() => void>(() => {})
  const checkOlderRef = useRef<() => void>(() => {})
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      abort.current?.abort()
    }
  }, [])
  function enqueue(task: () => Promise<void>) {
    chain.current = chain.current.then(async () => {
      if (!alive.current) return
      try {
        await task()
      } catch (e) {
        if (alive.current) fail(describe(e))
      }
    })
  }
  function history(extra: object) {
    return read<Page>(
      { kind: 'history', selection: { current: b.id }, limit, ...extra },
      abort.current?.signal,
    )
  }
  async function rebuild(firstId: string, freshPage: Page): Promise<HistoryView | undefined> {
    try {
      const around = await history({ around: firstId })
      if (!alive.current) return
      const index = around.lines.findIndex((x) => x.id === firstId)
      if (index < 0) return
      let lines = around.lines.slice(index)
      const start = around.start + index
      let total = around.total
      const seen = new Set(lines.map((x) => x.id))
      while (start + lines.length < total) {
        const last = lines.at(-1)
        if (!last) break
        const next = await history({ after: last.id })
        if (!alive.current) return
        if (next.start !== start + lines.length) return
        const added = next.lines.filter((x) => !seen.has(x.id))
        for (const line of added) seen.add(line.id)
        total = next.total
        if (!added.length) break
        lines = lines.concat(added)
      }
      return { source: freshPage.source, lines, start, total: start + lines.length }
    } catch (e) {
      if (e instanceof Fault && e.message === 'stale_point') return
      throw e
    }
  }
  async function mergeTail(current: HistoryView | undefined, freshPage: Page): Promise<HistoryView> {
    const next = fromPage(freshPage)
    if (!current?.lines.length) return next
    if (freshPage.start <= current.start) return next
    const offset = freshPage.start - current.start
    const aligned = offset < current.lines.length && current.lines[offset]?.id === freshPage.lines[0]?.id
    if (aligned) {
      // A one-for-one replacement keeps every index. Rebuild when the branch
      // history version changed without growing.
      if (freshPage.source !== current.source && freshPage.total === current.total) {
        const rebuilt = await rebuild(current.lines[0].id, freshPage)
        if (rebuilt) return rebuilt
      }
      return {
        source: freshPage.source,
        lines: [...current.lines.slice(0, offset), ...freshPage.lines],
        start: current.start,
        total: freshPage.total,
      }
    }
    const rebuilt = await rebuild(current.lines[0].id, freshPage)
    if (rebuilt) return rebuilt
    const visible = anchor.current?.id
    if (visible && visible !== current.lines[0].id) {
      const fromVisible = await rebuild(visible, freshPage)
      if (fromVisible) return fromVisible
    }
    return next
  }
  function commit(next: HistoryView, detect: boolean) {
    const old = viewRef.current
    const changed = detect && !!old && advanced(old, next)
    viewRef.current = next
    setView(next)
    fail(undefined)
    if (changed && !keepBottom.current) mark(true)
  }
  function requestSync() {
    if (syncing.current) return
    syncing.current = true
    enqueue(async () => {
      syncing.current = false
      const freshPage = await history({})
      if (!alive.current) return
      const next = await mergeTail(viewRef.current, freshPage)
      if (!alive.current) return
      commit(next, true)
    })
  }
  syncRef.current = requestSync
  function requestOlder() {
    if (older.current) return
    const check = viewRef.current
    if (!check || check.start === 0 || !check.lines.length) return
    older.current = true
    enqueue(async () => {
      try {
        const current = viewRef.current
        if (!current || current.start === 0 || !current.lines.length) return
        const first = current.lines[0].id
        const page = await history({ before: first })
        if (!alive.current) return
        const now = viewRef.current
        if (!now || now.lines[0]?.id !== first || now.start === 0) return
        if (page.end !== now.start) {
          requestSync()
          return
        }
        const known = new Set(now.lines.map((x) => x.id))
        const olderLines = page.lines.filter((x) => !known.has(x.id))
        if (!olderLines.length) return
        const lines = [...olderLines, ...now.lines]
        commit(
          { source: page.source, lines, start: page.start, total: page.start + lines.length },
          false,
        )
      } catch (e) {
        if (e instanceof Fault && e.message === 'stale_point') {
          requestSync()
          return
        }
        throw e
      } finally {
        older.current = false
      }
    })
  }
  function checkOlder() {
    const host = scroll.current
    const current = viewRef.current
    if (!host || !current || current.start === 0 || !current.lines.length || older.current) return
    if (host.scrollTop <= topLoad) requestOlder()
  }
  checkOlderRef.current = checkOlder
  function remember(inspecting = false) {
    const host = scroll.current
    const current = viewRef.current
    if (!host) return
    const bottom = !inspecting && host.scrollHeight - host.clientHeight - host.scrollTop < bottomFollow
    keepBottom.current = bottom
    if (bottom) mark(false)
    const visible = firstVisible(host)
    const id = visible?.dataset.record
    anchor.current =
      visible && id
        ? { id, top: visible.getBoundingClientRect().top - host.getBoundingClientRect().top }
        : undefined
    if (current)
      savePosition(b.id, {
        anchor: anchor.current?.id,
        top: anchor.current?.top ?? 0,
        bottom,
        view: current,
      })
    if (!inspecting) checkOlder()
  }
  useEffect(() => {
    if (s.version >= 0) syncRef.current()
  }, [s.version])
  useLayoutEffect(() => {
    const host = scroll.current
    if (!host || !view) return
    if (keepBottom.current) host.scrollTop = host.scrollHeight
    else if (anchor.current) {
      const node = host.querySelector<HTMLElement>(
        '[data-record="' + CSS.escape(anchor.current.id) + '"]',
      )
      if (node) {
        const delta =
          node.getBoundingClientRect().top - host.getBoundingClientRect().top - anchor.current.top
        if (Math.abs(delta) > 0.5) host.scrollTop += delta
      }
    }
    const visible = firstVisible(host)
    const id = visible?.dataset.record
    anchor.current =
      visible && id
        ? { id, top: visible.getBoundingClientRect().top - host.getBoundingClientRect().top }
        : undefined
    savePosition(b.id, {
      anchor: anchor.current?.id,
      top: anchor.current?.top ?? 0,
      bottom: keepBottom.current,
      view,
    })
    checkOlderRef.current()
  }, [view, b.id])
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
  const busy = b.state === 'running' && !view?.lines.at(-1)?.inProgress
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
            {!view ? (
              <Load error={error} />
            ) : (
              <>
                {!view.total && (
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
                {view.lines.map((line, n) => {
                  const start = line.segment !== view.lines[n - 1]?.segment
                  const next = view.lines[n + 1]
                  const end = line.segment !== next?.segment
                  return (
                    <div key={line.id}>
                      {start && n > 0 && <hr className="segment-boundary" />}
                      <RecordView
                        line={line}
                        chat
                        actions={end}
                        connected={adjacentReply(line, next)}
                        continued={adjacentReply(line, view.lines[n - 1])}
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
          </div>
        </div>
        {view && <SelectionActions lines={view.lines} />}
        {fresh && (
          <button
            className="to-bottom secondary"
            type="button"
            onClick={() => {
              const host = scroll.current
              keepBottom.current = true
              mark(false)
              if (host) host.scrollTop = host.scrollHeight
            }}
          >
            <ArrowDown />
            {tr('shell.history.viewNew')}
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
