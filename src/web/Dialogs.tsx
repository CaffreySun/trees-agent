import { Check, ChevronRight, GitFork, Search, Send } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Delivery, Hit, Place, ReadResult, Replacement } from '../core/index.ts'
import { request } from './client.ts'
import { PageActions } from './History.tsx'
import { useLoad } from './live.ts'
import { RecordView } from './Record.tsx'
import { levelText } from './thinking.ts'
import type { Page, ReferenceProgress, TurnInput } from './types.ts'
import { CopyText, type Inspect, Load, lookup, Modal, receiptText, short, useTree } from './ui.tsx'

function Positions({ locations }: { locations: Place[] }) {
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
          {lookup(s, p.branch)} · {p.current ? '当前' : '替换前'} {short(p.source)}
          <ChevronRight />
        </button>
      ))}
    </div>
  )
}
export function SearchRecords() {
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
    <Modal wide title={'搜索记录 · ' + s.info.name}>
      <div className="row field-row">
        <label className="filter grow">
          <Search />
          <input
            data-focus
            aria-label="关键词或记录编号"
            type="search"
            placeholder="搜索消息、工具结果或记录编号"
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
          aria-label="搜索范围"
          value={scope}
          onChange={(e) => {
            choose(e.target.value)
            point(undefined)
          }}
        >
          <option value="session">整个会话</option>
          {s.branches.map((x) => (
            <option key={x.id} value={x.id}>
              {lookup(s, x.id)} · 当前
            </option>
          ))}
        </select>
      </div>
      {scope !== 'session' && (
        <label className="tick">
          <input type="checkbox" checked={references} onChange={(e) => include(e.target.checked)} />
          包括历史引用中的原文
        </label>
      )}
      <div className="hits" ref={host}>
        {!term ? (
          <p className="muted">输入关键词后，选择记录所在的分支与上下文版本。</p>
        ) : !value || error ? (
          <Load error={error} />
        ) : (
          <small>{rows.length} 条记录</small>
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
    <Modal title={q.title ?? '记录出处'} wide>
      <div className="inspect-head">
        <div className="row wrap">
          <b>{lookup(s, q.branch)}</b>
          <small>
            {current ? '当前上下文' : '历史版本'}
            {segment ? page && ' · ' + page.total + ' 条记录' : ' · ' + short(source)}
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
              查看所在上下文
            </button>
          )}
          <button type="button" className="secondary" onClick={() => visit(q.branch)}>
            打开当前分支
          </button>
        </div>
        {q.record === null && <p>该位置为会话起点，没有继承对话。</p>}
        {chosen && b && writable && (
          <div className="row wrap">
            {!segment && (chosen.kind === 'message' || chosen.kind === 'response') && (
              <small>相关的消息、回复和工具结果会一起选中</small>
            )}
            <button type="button" onClick={() => edit('fork', range, b)}>
              <GitFork />
              从这里分叉
            </button>
            {s.branches.length > 1 && (
              <button type="button" onClick={() => edit('sendSummary', range, b)}>
                <Send />
                发送摘要
              </button>
            )}
            {current && (
              <button type="button" onClick={() => edit('replace', range, b)}>
                压缩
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
                      已选中
                    </>
                  ) : (
                    '选择这里'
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
          工具已返回 {value.returned} / {value.total} 字
        </strong>
        <span>后续成功请求中已包含 {value.confirmed} 字</span>
      </div>
      <small>只统计接收分支按引用调取的正文，重复部分只计一次。不能据此判断任务已完成。</small>
      {!!value.pages.length && (
        <details>
          <summary>核对 {value.pages.length} 次返回</summary>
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
              第 {p.start + 1}–{p.end} 字 · {p.confirmed ? '已包含' : '待核对'} <ChevronRight />
            </button>
          ))}
        </details>
      )}
    </section>
  )
}
function DeliveryDialog({ id }: { id: string }) {
  const { snapshot: s, space, base, inspect } = useTree()
  const { value: m, error } = useLoad<Delivery>(
    id,
    (signal) => request(space.id, base + '/deliveries/' + encodeURIComponent(id), undefined, signal),
    s.relations.find((x) => x.messageId === id)?.state,
  )
  return (
    <Modal title="消息投递" wide>
      {!m ? (
        <Load error={error} />
      ) : (
        <>
          <h3>
            {m.from ? lookup(s, m.from) + ' · ' : ''}
            {m.actor === 'agent' ? 'Agent' : '用户'} → {lookup(s, m.to)}
          </h3>
          <p>
            {receiptText(m)} · {short(m.messageId)} · {Array.from(m.text).length} 字
          </p>
          <div className="row wrap">
            {m.sentAt && (
              <button
                type="button"
                className="secondary"
                onClick={() => m.sentAt && inspect({ kind: 'source', ...m.sentAt, title: '发送位置' })}
              >
                发送位置
              </button>
            )}
            {m.receivedAt && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  m.receivedAt && inspect({ kind: 'source', ...m.receivedAt, title: '首次接收位置' })
                }
              >
                首次接收位置
              </button>
            )}
            {m.reference && (
              <button
                type="button"
                className="secondary"
                onClick={() => m.reference && inspect({ kind: 'range', source: m.reference.source })}
              >
                摘要选区原文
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
    <Modal title="已保存的工具结果" wide>
      {!value ? (
        <Load error={error} />
      ) : (
        <>
          <p>
            记录 {short(q.record)} · 调用 {q.result} · 已保存 {value.total} 字
          </p>
          <div className="row wrap">
            <button type="button" disabled={!offset} onClick={() => move(0)}>
              开头
            </button>
            <button type="button" disabled={!offset} onClick={() => move(Math.max(0, offset - length))}>
              上一页
            </button>
            <small>
              {value.total ? offset + 1 : 0} – {value.end}
            </small>
            <button type="button" disabled={value.end >= value.total} onClick={() => move(value.end)}>
              下一页
            </button>
            <span className="grow" />
            <CopyText text={value.text} />
          </div>
          {q.end !== undefined && q.start !== undefined && (
            <p className="muted">
              本次工具实际返回第 {q.start + 1}–{q.end} 字。翻页可查阅保存的其他内容。
            </p>
          )}
          {value.truncated && <p className="negative">还有内容未能取得，不能继续回查。</p>}
          <pre key={offset} className="raw">
            {value.text || '（无正文）'}
          </pre>
        </>
      )}
    </Modal>
  )
}
function InputDialog({ id }: { id: string }) {
  const { read, space, snapshot: s } = useTree()
  const { value, error } = useLoad<TurnInput>(id, (signal) => read({ kind: 'turn', record: id }, signal))
  const c = value?.capacity
  const current = space.connections.find((x) => x.id === value?.model)
  const model = value?.modelInfo
  return (
    <Modal title="本轮输入" wide>
      {!value ? (
        <Load error={error} />
      ) : (
        <>
          <h3>
            {lookup(s, value.owner)} ·{' '}
            {model ? model.provider + ' / ' + model.model : '历史连接 ' + value.model}
          </h3>
          {model?.target && current && current.modelTarget !== model.target && (
            <p className="notice">当前同名连接与当时的发送目标不同。</p>
          )}
          {value.thinking && <p className="muted">思考等级 · {levelText[value.thinking]}</p>}
          <p>以下为当时交给模型的对话内容，保留当轮的省略提示。系统指令和工具定义未展开。</p>
          <p className="muted">
            估计输入 {c?.input ?? '未知'} · 输出预留 {c?.reserve ?? '未知'} · 窗口 {c?.window ?? '未知'}{' '}
            token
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
  const { snapshot: s, read, inspect } = useTree()
  const { value, error } = useLoad<{ items: Replacement[] }>(
    id,
    (signal) => read({ kind: 'replacements', branch: id }, signal),
    s.version,
  )
  return (
    <Modal title="替换历史">
      <p>{lookup(s, id)} · 按发生时间排列</p>
      {!value ? (
        <Load error={error} />
      ) : value.items.length === 0 ? (
        <small>还没有压缩或主动省略记录</small>
      ) : (
        value.items.map((r, i) => (
          <section key={r.id} className="setting">
            <strong>
              {i + 1} · {r.automatic ? '自动压缩' : r.mode === 'summary' ? '摘要压缩' : '主动省略'}
            </strong>
            <div className="row wrap">
              <button type="button" onClick={() => inspect({ kind: 'original', record: r.record })}>
                查看原文
              </button>
              <button
                type="button"
                onClick={() =>
                  inspect({ kind: 'source', branch: id, source: r.before, title: '替换前的上下文' })
                }
              >
                替换前
              </button>
              <button
                type="button"
                onClick={() =>
                  inspect({
                    kind: 'source',
                    branch: id,
                    source: r.after,
                    record: r.record,
                    title: '替换后的上下文',
                  })
                }
              >
                替换后
              </button>
            </div>
          </section>
        ))
      )}
    </Modal>
  )
}
function Related({ query }: { query: Extract<Inspect, { kind: 'range' | 'locations' | 'original' }> }) {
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
    <Modal title={original ? '选区原文' : '记录位置'} wide>
      {!value ? (
        <Load error={error} />
      ) : (
        <>
          {value.locations && (
            <>
              <p className="row muted">
                记录 {record}
                <CopyText text={record} />
              </p>
              <Positions locations={value.locations} />
            </>
          )}
          {value.lines && value.source && value.branch && (
            <>
              <div className="row wrap">
                <h3>
                  {lookup(s, value.branch)} · {value.lines.length} 条记录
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
                      title: '原文所在上下文',
                    })
                  }
                >
                  查看所在上下文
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
