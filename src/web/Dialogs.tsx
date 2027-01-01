import { Check, ChevronRight, GitFork, Search, Send } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Delivery, Hit, Line, Place, ReadResult, Replacement } from '../core/index.ts'
import { AttachmentItems, messageSize } from './Attachments.tsx'
import { describe, request } from './client.ts'
import { useT } from './i18n.tsx'
import { useLoad } from './live.ts'
import { providerLabel } from './locale.ts'
import { RecordView } from './Record.tsx'
import { levelText } from './thinking.ts'
import type { Page, ReferenceProgress, TurnInput } from './types.ts'
import { CopyText, type Inspect, Load, lookup, Modal, receiptText, short, useTree } from './ui.tsx'

function Positions({ locations }: { locations: Place[] }) {
  const tr = useT()
  const { snapshot: s, inspect } = useTree()
  return (
    <div className="places">
      {locations.map((p) => (
        <button
          type="button"
          key={p.branch + '/' + p.source}
          onClick={() =>
            inspect({ kind: 'source', branch: p.branch, source: p.source, record: p.record })
          }
        >
          {tr('composer.dialogs.position', {
            branch: lookup(s, p.branch),
            place: tr(p.current ? 'composer.current' : 'composer.before'),
            source: short(p.source),
          })}
          <ChevronRight />
        </button>
      ))}
    </div>
  )
}
export function SearchRecords() {
  const tr = useT()
  const { snapshot: s, branch: b, read, inspect } = useTree()
  const [query, set] = useState(''),
    [scope, choose] = useState('session'),
    [references, include] = useState(false),
    [cursor, point] = useState<{ record: string; index: number }>()
  const term = query.trim()
  const key = term && JSON.stringify([term, scope, references])
  const { value, error } = useLoad<{ hits: Hit[] }>(
    key || undefined,
    (signal) =>
      read(
        {
          kind: 'search',
          branch: b.id,
          query: { term, scope: scope === 'session' ? scope : { current: scope }, references },
        },
        signal,
      ),
    // A running response can change in place. At rest, only a change in
    // history (including a fork or replacement) changes the search results.
    s.branches.some((x) => x.active) ? s.version : JSON.stringify(s.branches.map((x) => x.source)),
  )
  const rows = value?.hits ?? []
  const host = useRef<HTMLDivElement>(null)
  const found = cursor ? rows.findIndex((hit) => hit.record === cursor.record) : -1
  const index = found >= 0 ? found : Math.min(cursor?.index ?? 0, rows.length - 1)
  const focus = rows[index]
  // Remember the initial highlight as well as keyboard selections. Keep the
  // previous row number only as a fallback when that record disappears.
  if (focus && (cursor?.record !== focus.record || cursor.index !== index))
    point({ record: focus.record, index })
  useEffect(() => {
    if (index >= 0 && focus?.record)
      host.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [focus?.record, index])
  function select(hit: Hit) {
    if (hit.locations.length !== 1) return inspect({ kind: 'locations', record: hit.record })
    const p = hit.locations[0]
    inspect({ kind: 'source', source: p.source, branch: p.branch, record: p.record })
  }
  return (
    <Modal wide title={tr('composer.search.title', { name: s.info.name })}>
      <div className="row field-row">
        <label className="filter grow">
          <Search />
          <input
            data-focus
            aria-label={tr('composer.search.inputLabel')}
            type="search"
            placeholder={tr('composer.search.placeholder')}
            value={query}
            onChange={(e) => {
              set(e.target.value)
              point(undefined)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Enter') {
                e.preventDefault()
                if (focus) select(focus)
              } else if (['ArrowUp', 'ArrowDown'].includes(e.key) && rows.length) {
                e.preventDefault()
                const next = (index + rows.length + (e.key === 'ArrowDown' ? 1 : -1)) % rows.length
                point({ record: rows[next].record, index: next })
              }
            }}
          />
        </label>
        <select
          aria-label={tr('composer.search.scope')}
          value={scope}
          onChange={(e) => {
            choose(e.target.value)
            point(undefined)
          }}
        >
          <option value="session">{tr('composer.search.wholeSession')}</option>
          {s.branches.map((x) => (
            <option key={x.id} value={x.id}>
              {tr('composer.search.branchOption', { branch: lookup(s, x.id) })}
            </option>
          ))}
        </select>
      </div>
      {scope !== 'session' && (
        <label className="tick">
          <input type="checkbox" checked={references} onChange={(e) => include(e.target.checked)} />
          {tr('composer.search.references')}
        </label>
      )}
      <div className="hits" ref={host}>
        {!term ? (
          <p className="muted">{tr('composer.search.hint')}</p>
        ) : !value || error ? (
          <Load error={error} />
        ) : (
          <small>{tr('common.records.count', { count: rows.length })}</small>
        )}
        {rows.map((hit) => (
          <section key={hit.record} className="hit" data-active={hit === focus}>
            <button type="button" onClick={() => select(hit)} className="hit-text">
              <span className="raw">{hit.preview}</span>
            </button>
            <Positions locations={hit.locations} />
          </section>
        ))}
      </div>
    </Modal>
  )
}
type HistoryView = { source: string; lines: Line[]; start: number; total: number }
function fromPage(page: Page): HistoryView {
  return { source: page.source, lines: page.lines, start: page.start, total: page.total }
}
function sourceQuery(source: string, segment: string | undefined, around?: string) {
  return {
    kind: 'history',
    selection: segment ? { source } : { contextOf: source },
    ...(segment ? { segment } : {}),
    limit: 40,
    ...(around ? { around } : {}),
  }
}
function Source({ query: q }: { query: Extract<Inspect, { kind: 'source' }> }) {
  const tr = useT()
  const { read, snapshot: s, edit, writable, visit } = useTree()
  const readRef = useRef(read)
  readRef.current = read
  const [segment, limitTo] = useState(q.segment)
  const queryKey = q.source + '/' + (segment ?? '')
  const [loaded, setLoaded] = useState<{ key: string; view: HistoryView } | undefined>()
  const view = loaded?.key === queryKey ? loaded.view : undefined
  const viewRef = useRef(view)
  const [error, fail] = useState<string | undefined>()
  const [focus, select] = useState(q.record)
  const host = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const alive = useRef(true)
  const gen = useRef(0)
  const busy = useRef(false)
  const pending = useRef<{ id: string; top: number } | undefined>(undefined)
  const focusScroll = useRef(false)
  const check = useRef(() => {})
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    const current = ++gen.current
    const controller = new AbortController()
    let stopped = false
    busy.current = true
    viewRef.current = undefined
    setLoaded(undefined)
    fail(undefined)
    pending.current = undefined
    focusScroll.current = false
    if (q.record === null) {
      busy.current = false
      return () => {
        stopped = true
        controller.abort()
        if (gen.current === current) gen.current++
      }
    }
    readRef
      .current<Page>(sourceQuery(q.source, segment, q.record ?? undefined), controller.signal)
      .then((page) => {
        if (stopped || !alive.current || gen.current !== current) return
        const next = fromPage(page)
        viewRef.current = next
        focusScroll.current = true
        setLoaded({ key: queryKey, view: next })
      })
      .catch((e) => {
        if (stopped || !alive.current || gen.current !== current) return
        fail(describe(e))
      })
      .finally(() => {
        if (!stopped && gen.current === current) busy.current = false
      })
    return () => {
      stopped = true
      controller.abort()
      if (gen.current === current) gen.current++
    }
  }, [q.source, q.record, segment, queryKey])
  function anchorAt() {
    const scroller = content.current
    const body = host.current
    if (!scroller || !body) return
    const top = scroller.getBoundingClientRect().top
    const visible = Array.from(body.querySelectorAll<HTMLElement>('[data-record]')).find(
      (x) => x.getBoundingClientRect().bottom > top,
    )
    const id = visible?.dataset.record
    pending.current = visible && id ? { id, top: visible.getBoundingClientRect().top - top } : undefined
  }
  function loadEdge(side: 'older' | 'newer') {
    if (busy.current) return
    const current = viewRef.current
    if (!current?.lines.length) return
    if (side === 'older' ? current.start === 0 : current.start + current.lines.length >= current.total)
      return
    const first = current.lines[0].id
    const last = current.lines.at(-1)?.id
    if (!first || !last) return
    const generation = gen.current
    const query = {
      ...sourceQuery(q.source, segment),
      ...(side === 'older' ? { before: first } : { after: last }),
    }
    busy.current = true
    let applied = false
    if (side === 'older') anchorAt()
    read<Page>(query)
      .then((page) => {
        if (!alive.current || gen.current !== generation) return
        const now = viewRef.current
        if (!now || now.lines[0]?.id !== first || now.lines.at(-1)?.id !== last) return
        if (side === 'older') {
          if (page.end !== now.start) return
          const known = new Set(now.lines.map((x) => x.id))
          const older = page.lines.filter((x) => !known.has(x.id))
          if (!older.length) return
          const next = {
            source: page.source,
            lines: [...older, ...now.lines],
            start: page.start,
            total: page.total,
          }
          viewRef.current = next
          applied = true
          setLoaded({ key: queryKey, view: next })
        } else {
          if (page.start !== now.start + now.lines.length) return
          const known = new Set(now.lines.map((x) => x.id))
          const newer = page.lines.filter((x) => !known.has(x.id))
          if (!newer.length) return
          const next = {
            source: page.source,
            lines: [...now.lines, ...newer],
            start: now.start,
            total: page.total,
          }
          viewRef.current = next
          applied = true
          setLoaded({ key: queryKey, view: next })
        }
        fail(undefined)
      })
      .catch((e) => {
        if (!alive.current || gen.current !== generation) return
        fail(describe(e))
      })
      .finally(() => {
        if (side === 'older' && !applied) pending.current = undefined
        if (gen.current === generation) busy.current = false
      })
  }
  check.current = () => {
    const scroller = content.current
    const current = viewRef.current
    if (!scroller || !current || busy.current || !current.lines.length) return
    const olderAvailable = current.start > 0
    const newerAvailable = current.start + current.lines.length < current.total
    const nearTop = scroller.scrollTop <= 80
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 80
    if (nearTop && olderAvailable) loadEdge('older')
    else if (nearBottom && newerAvailable) loadEdge('newer')
  }
  useLayoutEffect(() => {
    const scroller = content.current
    const body = host.current
    if (!scroller || !body || !view) return
    if (pending.current) {
      const saved = pending.current
      pending.current = undefined
      const node = body.querySelector<HTMLElement>('[data-record="' + CSS.escape(saved.id) + '"]')
      if (node) {
        const delta = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - saved.top
        if (Math.abs(delta) > 0.5) scroller.scrollTop += delta
      }
    } else if (focusScroll.current) {
      focusScroll.current = false
      const row = body.querySelector('.found') ?? body
      row.scrollIntoView({ block: 'nearest' })
    }
    check.current()
  }, [view])
  const b = s.branches.find((x) => x.id === q.branch)
  const source = view?.source ?? q.source
  const current = b?.source === source
  const chosen = segment ? view?.lines[0] : view?.lines.find((x) => x.id === focus)
  const range = { source, first: chosen?.segment }
  return (
    <Modal
      title={q.title ?? tr('composer.source.title')}
      wide
      contentRef={content}
      onContentScroll={() => check.current()}
    >
      <div className="inspect-head">
        <div className="row wrap">
          <b>{lookup(s, q.branch)}</b>
          <small>
            {tr(current ? 'composer.source.current' : 'composer.source.history')}
            {segment
              ? view && ' · ' + tr('common.records.count', { count: view.total })
              : ' · ' + short(source)}
          </small>
          <span className="grow" />
          {segment && (
            <button type="button" onClick={() => limitTo(undefined)}>
              {tr('composer.source.viewContext')}
            </button>
          )}
          {b && (
            <button type="button" className="secondary" onClick={() => visit(q.branch)}>
              {tr('composer.source.openBranch')}
            </button>
          )}
        </div>
        {q.record === null && <p>{tr('composer.source.origin')}</p>}
        {chosen && b && writable && (
          <div className="row wrap">
            {!segment && (chosen.kind === 'message' || chosen.kind === 'response') && (
              <small>{tr('composer.source.groupHint')}</small>
            )}
            <button type="button" onClick={() => edit('fork', range, b)}>
              <GitFork />
              {tr('composer.source.forkHere')}
            </button>
            {s.branches.length > 1 && (
              <button type="button" onClick={() => edit('sendSummary', range, b)}>
                <Send />
                {tr('composer.sendSummary')}
              </button>
            )}
            {current && (
              <button type="button" onClick={() => edit('replace', range, b)}>
                {tr('composer.source.compact')}
              </button>
            )}
          </div>
        )}
      </div>
      <div ref={host} className="source-view">
        {q.record === null ? null : !view ? (
          <Load error={error} />
        ) : (
          view.lines.map((r, i) => (
            <div key={r.id}>
              {!segment && r.segment !== view.lines[i - 1]?.segment && (
                <button
                  type="button"
                  className="segment-link"
                  aria-pressed={r.segment === chosen?.segment}
                  onClick={() => select(r.id)}
                >
                  {r.segment === chosen?.segment ? (
                    <>
                      <Check />
                      {tr('composer.source.selected')}
                    </>
                  ) : (
                    tr('composer.source.chooseHere')
                  )}
                </button>
              )}
              <RecordView line={r} highlight={!segment && r.id === focus} expanded={r.id === focus} />
            </div>
          ))
        )}
        {error && view && <Load error={error} />}
      </div>
    </Modal>
  )
}
function ReadProgress({ message: m }: { message: Delivery }) {
  const tr = useT()
  const { snapshot: s, read, inspect } = useTree()
  const b = s.branches.find((x) => x.id === m.to)
  const { value, error } = useLoad<ReferenceProgress>(
    m.messageId,
    (signal) => read({ kind: 'referenceProgress', messageId: m.messageId }, signal),
    b?.source + '/' + b?.active,
  )
  if (!value) return <Load error={error} />
  return (
    <section className="notice">
      <div className="row wrap">
        <strong>
          {tr('composer.readProgress.returned', {
            returned: value.returned,
            total: value.total,
          })}
        </strong>
        <span>{tr('composer.readProgress.confirmed', { confirmed: value.confirmed })}</span>
      </div>
      <small>{tr('composer.readProgress.note')}</small>
      {!!value.pages.length && (
        <details>
          <summary>{tr('composer.readProgress.pages', { count: value.pages.length })}</summary>
          {value.pages.map((p) => (
            <button
              type="button"
              key={p.record + '/' + p.result}
              onClick={() =>
                inspect({
                  kind: 'result',
                  record: p.record,
                  result: p.result,
                  start: p.start,
                  end: p.end,
                })
              }
            >
              {tr('composer.readProgress.page', {
                start: p.start + 1,
                end: p.end,
                state: tr(
                  p.confirmed ? 'composer.readProgress.included' : 'composer.readProgress.pending',
                ),
              })}{' '}
              <ChevronRight />
            </button>
          ))}
        </details>
      )}
    </section>
  )
}
function DeliveryDialog({ id }: { id: string }) {
  const tr = useT()
  const { snapshot: s, space, base, inspect } = useTree()
  const { value: m, error } = useLoad<Delivery>(
    id,
    (signal) => request(space.id, base + '/deliveries/' + encodeURIComponent(id), undefined, signal),
    s.relations.find((x) => x.messageId === id)?.state,
  )
  return (
    <Modal title={tr('composer.delivery.title')} wide>
      {!m ? (
        <Load error={error} />
      ) : (
        <>
          <h3>
            {tr('composer.delivery.route', {
              from:
                (m.from ? lookup(s, m.from) + ' · ' : '') +
                tr(m.actor === 'agent' ? 'composer.queue.agent' : 'composer.delivery.user'),
              to: lookup(s, m.to),
            })}
          </h3>
          <p>
            {tr('composer.delivery.meta', {
              receipt: receiptText(m),
              id: short(m.messageId),
              chars: messageSize(m),
            })}
          </p>
          <div className="row wrap">
            {m.sentAt && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  m.sentAt &&
                  inspect({
                    kind: 'source',
                    ...m.sentAt,
                    title: tr('composer.delivery.sentAt'),
                  })
                }
              >
                {tr('composer.delivery.sentAt')}
              </button>
            )}
            {m.receivedAt && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  m.receivedAt &&
                  inspect({
                    kind: 'source',
                    ...m.receivedAt,
                    title: tr('composer.delivery.receivedAt'),
                  })
                }
              >
                {tr('composer.delivery.receivedAt')}
              </button>
            )}
            {m.reference && (
              <button
                type="button"
                className="secondary"
                onClick={() => m.reference && inspect({ kind: 'range', source: m.reference.source })}
              >
                {tr('composer.delivery.selection')}
              </button>
            )}
            {m.text && <CopyText text={m.text} />}
          </div>
          {m.receivedAs === 'reference' && <ReadProgress message={m} />}
          <AttachmentItems attachments={m.attachments} label={tr('shell.record.attachments')} />
          {m.text && <div className="reading raw">{m.text}</div>}
        </>
      )}
    </Modal>
  )
}

type ResultPart = { start: number; end: number; text: string }
type ResultPage = { start: number; end: number; total: number; text: string; truncated?: boolean }
function ResultDialog({ query: q }: { query: Extract<Inspect, { kind: 'result' }> }) {
  const tr = useT()
  const { read } = useTree()
  const readRef = useRef(read)
  readRef.current = read
  const initialOffset = q.start ?? 0
  const [parts, setParts] = useState<ResultPart[]>([])
  const [total, setTotal] = useState<number | undefined>()
  const [truncated, setTruncated] = useState(false)
  const [error, fail] = useState<string | undefined>()
  const partsRef = useRef(parts)
  const range = useRef({ start: initialOffset, end: initialOffset, total: initialOffset, loaded: false })
  const pre = useRef<HTMLPreElement>(null)
  const alive = useRef(true)
  const gen = useRef(0)
  const busy = useRef(false)
  const pendingPrepend = useRef(false)
  const previousHeight = useRef(0)
  const check = useRef(() => {})
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    const current = ++gen.current
    const controller = new AbortController()
    let stopped = false
    const offset = q.start ?? 0
    const length = q.end !== undefined && q.start !== undefined ? Math.min(65536, q.end - q.start) : 8192
    busy.current = true
    partsRef.current = []
    setParts([])
    range.current = { start: offset, end: offset, total: offset, loaded: false }
    setTotal(undefined)
    setTruncated(false)
    fail(undefined)
    pendingPrepend.current = false
    readRef
      .current<ResultPage>(
        {
          kind: 'result',
          record: q.record,
          result: q.result,
          offset,
          length,
        },
        controller.signal,
      )
      .then((page) => {
        if (stopped || !alive.current || gen.current !== current) return
        const part = { start: page.start, end: page.end, text: page.text }
        partsRef.current = [part]
        range.current = { start: page.start, end: page.end, total: page.total, loaded: true }
        setParts([part])
        setTotal(page.total)
        setTruncated(!!page.truncated)
      })
      .catch((e) => {
        if (stopped || !alive.current || gen.current !== current) return
        fail(describe(e))
      })
      .finally(() => {
        if (!stopped && gen.current === current) busy.current = false
      })
    return () => {
      stopped = true
      controller.abort()
      if (gen.current === current) gen.current++
    }
  }, [q.record, q.result, q.start, q.end])
  function loadEdge(side: 'older' | 'newer') {
    if (busy.current) return
    const now = range.current
    if (!now.loaded) return
    if (side === 'older' ? now.start <= 0 : now.end >= now.total) return
    const current = gen.current
    const offset = side === 'older' ? Math.max(0, now.start - 8192) : now.end
    const length = side === 'older' ? now.start - offset : Math.min(8192, now.total - now.end)
    if (length <= 0) return
    busy.current = true
    const prevStart = now.start
    const prevEnd = now.end
    let applied = false
    if (side === 'older' && pre.current) {
      pendingPrepend.current = true
      previousHeight.current = pre.current.scrollHeight
    }
    read<ResultPage>({
      kind: 'result',
      record: q.record,
      result: q.result,
      offset,
      length,
    })
      .then((page) => {
        if (!alive.current || gen.current !== current) return
        const latest = range.current
        if (latest.start !== prevStart || latest.end !== prevEnd) return
        if (side === 'older') {
          if (page.end !== latest.start || page.start >= latest.start) return
          const part = { start: page.start, end: page.end, text: page.text }
          const next = [part, ...partsRef.current]
          partsRef.current = next
          range.current = { ...latest, start: page.start, total: page.total }
          setParts(next)
          setTotal(page.total)
          if (page.truncated) setTruncated(true)
        } else {
          if (page.start !== latest.end || page.end <= latest.end) return
          const part = { start: page.start, end: page.end, text: page.text }
          const next = [...partsRef.current, part]
          partsRef.current = next
          range.current = { ...latest, end: page.end, total: page.total }
          setParts(next)
          setTotal(page.total)
          if (page.truncated) setTruncated(true)
        }
        applied = true
        fail(undefined)
      })
      .catch((e) => {
        if (!alive.current || gen.current !== current) return
        fail(describe(e))
      })
      .finally(() => {
        if (side === 'older' && !applied) pendingPrepend.current = false
        if (gen.current === current) busy.current = false
      })
  }
  check.current = () => {
    const scroller = pre.current
    const now = range.current
    if (!scroller || !now.loaded || busy.current) return
    const nearTop = scroller.scrollTop <= 80
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 80
    if (nearTop && now.start > 0) loadEdge('older')
    else if (nearBottom && now.end < now.total) loadEdge('newer')
  }
  useLayoutEffect(() => {
    const scroller = pre.current
    if (!scroller || !parts.length) return
    if (pendingPrepend.current) {
      pendingPrepend.current = false
      scroller.scrollTop += scroller.scrollHeight - previousHeight.current
    }
  }, [parts])
  const start = parts[0]?.start ?? initialOffset
  const end = parts.at(-1)?.end ?? initialOffset
  const text = parts.map((part) => part.text).join('')
  return (
    <Modal title={tr('composer.result.title')} wide>
      {!parts.length ? (
        <Load error={error} />
      ) : (
        <>
          <p>
            {tr('composer.result.meta', {
              record: short(q.record),
              result: q.result,
              total: total ?? 0,
            })}
          </p>
          <div className="row wrap">
            <small>
              {total ? start + 1 : 0} – {end}
            </small>
            <span className="grow" />
            <CopyText text={text} />
          </div>
          {q.end !== undefined && q.start !== undefined && (
            <p className="muted">{tr('composer.result.range', { start: q.start + 1, end: q.end })}</p>
          )}
          {truncated && <p className="negative">{tr('composer.result.truncated')}</p>}
          <pre
            ref={pre}
            className="raw result-text"
            onScroll={() => check.current()}
            onWheel={(e) => {
              const scroller = pre.current
              const now = range.current
              if (!scroller || !now.loaded || busy.current) return
              const nearTop = scroller.scrollTop <= 80
              const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 80
              if (e.deltaY < 0 && nearTop && now.start > 0) loadEdge('older')
              else if (e.deltaY > 0 && nearBottom && now.end < now.total) loadEdge('newer')
            }}
          >
            {text || tr('composer.result.empty')}
          </pre>
          {error && <Load error={error} />}
        </>
      )}
    </Modal>
  )
}
function InputDialog({ id }: { id: string }) {
  const tr = useT()
  const { read, space, snapshot: s } = useTree()
  const { value, error } = useLoad<TurnInput>(id, (signal) => read({ kind: 'turn', record: id }, signal))
  const c = value?.capacity
  const current = space.connections.find((x) => x.id === value?.model)
  const model = value?.modelInfo
  return (
    <Modal title={tr('composer.inputDialog.title')} wide>
      {!value ? (
        <Load error={error} />
      ) : (
        <>
          <h3>
            {lookup(s, value.owner)} ·{' '}
            {model
              ? providerLabel(model.provider) + ' / ' + model.model
              : tr('composer.inputDialog.historyModel', { model: value.model })}
          </h3>
          {model?.target && current && current.modelTarget !== model.target && (
            <p className="notice">{tr('composer.inputDialog.targetChanged')}</p>
          )}
          {value.thinking && (
            <p className="muted">
              {tr('composer.inputDialog.thinking', { level: levelText[value.thinking] })}
            </p>
          )}
          <p>{tr('composer.inputDialog.hint')}</p>
          <p className="muted">
            {tr('composer.inputDialog.capacity', {
              input: c?.input ?? tr('common.unknown'),
              reserve: c?.reserve ?? tr('common.unknown'),
              window: c?.window ?? tr('common.unknown'),
            })}
          </p>
          {value.lines.map((r) => (
            <RecordView key={r.id} line={r} />
          ))}
        </>
      )}
    </Modal>
  )
}
function Changes({ id }: { id: string }) {
  const tr = useT()
  const { snapshot: s, read, inspect } = useTree()
  const { value, error } = useLoad<{ items: Replacement[] }>(
    id,
    (signal) => read({ kind: 'replacements', branch: id }, signal),
    s.version,
  )
  return (
    <Modal title={tr('composer.changes.title')}>
      <p>{tr('composer.changes.subtitle', { branch: lookup(s, id) })}</p>
      {!value ? (
        <Load error={error} />
      ) : value.items.length === 0 ? (
        <small>{tr('composer.changes.empty')}</small>
      ) : (
        value.items.map((r, i) => (
          <section key={r.id} className="setting">
            <strong>
              {tr('composer.changes.entry', {
                index: i + 1,
                kind: tr(
                  r.automatic
                    ? 'composer.compression.automatic'
                    : r.mode === 'summary'
                      ? 'composer.compression.summary'
                      : 'composer.compression.omit',
                ),
              })}
            </strong>
            <div className="row wrap">
              <button type="button" onClick={() => inspect({ kind: 'original', record: r.record })}>
                {tr('composer.changes.original')}
              </button>
              <button
                type="button"
                onClick={() =>
                  inspect({
                    kind: 'source',
                    branch: id,
                    source: r.before,
                    title: tr('composer.changes.beforeTitle'),
                  })
                }
              >
                {tr('composer.before')}
              </button>
              <button
                type="button"
                onClick={() =>
                  inspect({
                    kind: 'source',
                    branch: id,
                    source: r.after,
                    record: r.record,
                    title: tr('composer.changes.afterTitle'),
                  })
                }
              >
                {tr('composer.after')}
              </button>
            </div>
          </section>
        ))
      )}
    </Modal>
  )
}
function Related({ query }: { query: Extract<Inspect, { kind: 'range' | 'locations' | 'original' }> }) {
  const tr = useT()
  const { snapshot: s, read, inspect } = useTree()
  const original = query.kind !== 'locations'
  const record = query.kind === 'range' ? query.source : query.record
  const target =
    query.kind === 'range'
      ? { range: { source: query.source } }
      : original
        ? { range: { originalOf: record } }
        : { locations: record }
  const { value, error } = useLoad<ReadResult>(query.kind + record, (signal) =>
    read({ kind: 'read', target }, signal),
  )
  return (
    <Modal title={tr(original ? 'composer.related.original' : 'composer.related.locations')} wide>
      {!value ? (
        <Load error={error} />
      ) : (
        <>
          {value.locations && (
            <>
              <p className="row muted">
                {tr('composer.related.record', { record })}
                <CopyText text={record} />
              </p>
              <Positions locations={value.locations} />
            </>
          )}
          {value.lines && value.source && value.branch && (
            <>
              <div className="row wrap">
                <h3>
                  {lookup(s, value.branch)} · {tr('common.records.count', { count: value.lines.length })}
                </h3>
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    value.branch &&
                    value.source &&
                    inspect({
                      kind: 'source',
                      branch: value.branch,
                      source: value.source,
                      record: value.lines?.[0].id,
                      title: tr('composer.related.contextTitle'),
                    })
                  }
                >
                  {tr('composer.source.viewContext')}
                </button>
              </div>
              {value.lines.map((r) => (
                <RecordView key={r.id} line={r} />
              ))}
            </>
          )}
        </>
      )}
    </Modal>
  )
}
export function Inspector({ query: q }: { query: Inspect }) {
  switch (q.kind) {
    case 'source':
      return <Source query={q} />
    case 'delivery':
      return <DeliveryDialog id={q.messageId} />
    case 'result':
      return <ResultDialog query={q} />
    case 'turn':
      return <InputDialog id={q.record} />
    case 'replacements':
      return <Changes id={q.branch} />
    default:
      return <Related query={q} />
  }
}
