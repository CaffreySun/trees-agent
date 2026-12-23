import { Check, ChevronRight, GitFork, Search, Send } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Delivery, Hit, Place, ReadResult, Replacement } from '../core/index.ts'
import { request } from './client.ts'
import { PageActions } from './History.tsx'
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
function Source({ query: q }: { query: Extract<Inspect, { kind: 'source' }> }) {
  const tr = useT()
  const { read, snapshot: s, edit, writable, visit } = useTree()
  const [segment, limitTo] = useState(q.segment)
  const [position, set] = useState<{ before?: string; after?: string; around?: string }>({
    around: q.record ?? undefined,
  })
  const { value: page, error } = useLoad<Page>(JSON.stringify([q.source, segment, position]), (signal) =>
    read(
      {
        kind: 'history',
        selection: segment ? { source: q.source } : { contextOf: q.source },
        segment,
        limit: 40,
        ...position,
      },
      signal,
    ),
  )
  const b = s.branches.find((x) => x.id === q.branch)
  const source = page?.source ?? q.source
  const current = b?.source === source
  const [focus, select] = useState(q.record)
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!page) return
    const row = host.current?.querySelector('.found') ?? host.current
    if (row) row.scrollIntoView({ block: 'nearest' })
  }, [page])
  const chosen = segment ? page?.lines[0] : page?.lines.find((x) => x.id === focus)
  const range = { source, first: chosen?.segment }
  return (
    <Modal title={q.title ?? tr('composer.source.title')} wide>
      <div className="inspect-head">
        <div className="row wrap">
          <b>{lookup(s, q.branch)}</b>
          <small>
            {tr(current ? 'composer.source.current' : 'composer.source.history')}
            {segment
              ? page && ' · ' + tr('common.records.count', { count: page.total })
              : ' · ' + short(source)}
          </small>
          <span className="grow" />
          {segment && (
            <button
              type="button"
              onClick={() => {
                set({ around: q.record ?? undefined })
                limitTo(undefined)
              }}
            >
              {tr('composer.source.viewContext')}
            </button>
          )}
          <button type="button" className="secondary" onClick={() => visit(q.branch)}>
            {tr('composer.source.openBranch')}
          </button>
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
        {page && q.record !== null && <PageActions page={page} load={set} />}
      </div>
      <div ref={host} className="source-view">
        {q.record === null ? null : !page ? (
          <Load error={error} />
        ) : (
          page.lines.map((r, i) => (
            <div key={r.id}>
              {!segment && r.segment !== page.lines[i - 1]?.segment && (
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
              chars: tr('composer.chars', { count: Array.from(m.text).length }),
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
            <CopyText text={m.text} />
          </div>
          {m.receivedAs === 'reference' && <ReadProgress message={m} />}
          <div className="reading raw">{m.text}</div>
        </>
      )}
    </Modal>
  )
}

function ResultDialog({ query: q }: { query: Extract<Inspect, { kind: 'result' }> }) {
  const tr = useT()
  const { read } = useTree()
  const [offset, move] = useState(q.start ?? 0)
  const length = q.end !== undefined && q.start !== undefined ? Math.min(65536, q.end - q.start) : 8192
  const { value, error } = useLoad<{
    start: number
    end: number
    total: number
    text: string
    truncated?: boolean
  }>(q.record + '/' + q.result + '/' + offset, (signal) =>
    read({ kind: 'result', record: q.record, result: q.result, offset, length }, signal),
  )
  return (
    <Modal title={tr('composer.result.title')} wide>
      {!value ? (
        <Load error={error} />
      ) : (
        <>
          <p>
            {tr('composer.result.meta', {
              record: short(q.record),
              result: q.result,
              total: value.total,
            })}
          </p>
          <div className="row wrap">
            <button type="button" disabled={!offset} onClick={() => move(0)}>
              {tr('composer.result.first')}
            </button>
            <button type="button" disabled={!offset} onClick={() => move(Math.max(0, offset - length))}>
              {tr('composer.result.previous')}
            </button>
            <small>
              {value.total ? offset + 1 : 0} – {value.end}
            </small>
            <button type="button" disabled={value.end >= value.total} onClick={() => move(value.end)}>
              {tr('composer.result.next')}
            </button>
            <span className="grow" />
            <CopyText text={value.text} />
          </div>
          {q.end !== undefined && q.start !== undefined && (
            <p className="muted">{tr('composer.result.range', { start: q.start + 1, end: q.end })}</p>
          )}
          {value.truncated && <p className="negative">{tr('composer.result.truncated')}</p>}
          <pre key={offset} className="raw">
            {value.text || tr('composer.result.empty')}
          </pre>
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
