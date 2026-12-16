import {
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  GitFork,
  History,
  LoaderCircle,
  Minimize2,
  Send,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Line } from '../core/index.ts'
import { Composer } from './Composer.tsx'
import { useLoad } from './live.ts'
import { RecordView } from './Record.tsx'
import { levelText } from './thinking.ts'
import type { Page, Segment } from './types.ts'
import { Load, lookup, modelTitle, useTree } from './ui.tsx'

export function PageActions({
  page,
  load,
}: {
  page: Page
  load: (p: { before?: string; after?: string }) => void
}) {
  if (!page.lines.length || (!page.start && page.total === page.end)) return null
  return (
    <div className="paging">
      <button
        type="button"
        disabled={page.start === 0}
        onClick={() => load({ before: page.lines[0].id })}
      >
        <ChevronLeft />
        较早
      </button>
      <small>
        {page.start + 1} – {page.end} / {page.total}
      </small>
      <button
        type="button"
        disabled={page.end === page.total}
        onClick={() => load({ after: page.lines.at(-1)?.id })}
      >
        较新
        <ChevronRight />
      </button>
      <button type="button" disabled={page.end === page.total} onClick={() => load({})}>
        最新
      </button>
    </div>
  )
}
function Context() {
  const { branch: b, snapshot: s, writable, read, edit, inspect } = useTree()
  const { value, error } = useLoad<{ segments: Segment[] }>(
    b.id,
    (signal) => read({ kind: 'segments', source: b.source }, signal),
    b.source,
  )
  const rows = value?.segments ?? []
  const [from, start] = useState(''),
    [to, end] = useState('')
  const i = rows.findIndex((x) => x.id === from),
    j = rows.findIndex((x) => x.id === to)
  const selected = i < 0 || j < 0 ? [] : rows.slice(Math.min(i, j), Math.max(i, j) + 1)
  const range = { source: b.source, first: selected[0]?.id, last: selected.at(-1)?.id }
  function toggle(id: string) {
    if (from && from === to && from !== id && i >= 0) end(id)
    else if (selected.some((x) => x.id === id)) {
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
            <h2>当前上下文</h2>
            <small>{rows.length} 段</small>
            <span className="grow" />
            <button type="button" onClick={() => inspect({ kind: 'replacements', branch: b.id })}>
              <History />
              替换历史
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
                全选
              </button>
              <button
                type="button"
                disabled={!selected.length}
                onClick={() => {
                  start('')
                  end('')
                }}
              >
                清除
              </button>
              <small>{selected.length ? '已选 ' + selected.length + ' 段' : '选择起止段'}</small>
              <span className="grow" />
              <button
                type="button"
                className="secondary"
                disabled={!selected.length || !writable || s.branches.length === 1}
                onClick={() => edit('sendSummary', range)}
              >
                <Send />
                发摘要
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!selected.length || !writable}
                onClick={() => edit('replace', range)}
              >
                <Minimize2 />
                压缩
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
            <p className="muted">当前上下文为空</p>
          ) : (
            rows.map((r, n) => (
              <section
                key={r.id}
                className={'segment-row' + (selected.some((x) => x.id === r.id) ? ' chosen' : '')}
              >
                <div className="row">
                  {!s.info.archived && (
                    <input
                      type="checkbox"
                      aria-label={'选择第 ' + (n + 1) + ' 段'}
                      checked={selected.some((x) => x.id === r.id)}
                      onChange={() => toggle(r.id)}
                    />
                  )}
                  <strong>第 {n + 1} 段</strong>
                  <small>
                    {r.count} 条记录 {r.running ? ' · 响应中' : ''}
                  </small>
                </div>
                <p className="reading">{r.preview}</p>
                <div className="row">
                  <button
                    type="button"
                    onClick={() =>
                      inspect({
                        kind: 'source',
                        branch: b.id,
                        source: b.source,
                        record: r.first,
                        title: '第 ' + (n + 1) + ' 段',
                      })
                    }
                  >
                    查看记录
                  </button>
                  {writable && (
                    <button
                      type="button"
                      onClick={() => edit('fork', { source: b.source, first: r.id })}
                    >
                      <GitFork />
                      从此段分叉
                    </button>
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
type Offset = { before?: string; after?: string; around?: string }
const positions = new Map<string, { cursor: Offset; anchor?: string; top: number; bottom: boolean }>()
function Chat() {
  const { snapshot: s, branch: b, space, read, inspect } = useTree()
  const scroll = useRef<HTMLDivElement>(null)
  const [cursor, load] = useState<Offset>(() => positions.get(b.id)?.cursor ?? {})
  const fixed = !!(cursor.before || cursor.after || cursor.around)
  const [fresh, mark] = useState(false)
  const keepBottom = useRef(positions.get(b.id)?.bottom ?? true)
  const last = useRef<Line | undefined>(undefined)
  const { value: page, error } = useLoad<Page>(
    b.id + JSON.stringify(cursor),
    (signal) => read({ kind: 'history', selection: { current: b.id }, limit: 80, ...cursor }, signal),
    s.version,
  )
  const show = (p: Offset) => {
    positions.delete(b.id)
    load(p)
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
        if (anchor)
          host.scrollTop +=
            anchor.getBoundingClientRect().top - host.getBoundingClientRect().top - old.top
      }
      if (end && last.current && end.id !== last.current.id) mark(true)
    }
    last.current = end
  }, [page, b.id])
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
  function remember() {
    const host = scroll.current
    if (!host || !page) return
    keepBottom.current = host.scrollHeight - host.clientHeight - host.scrollTop < 35
    const top = host.getBoundingClientRect().top
    const first = Array.from(host.querySelectorAll<HTMLElement>('[data-record]')).find(
      (x) => x.getBoundingClientRect().bottom > top,
    )
    if (keepBottom.current && !fixed) mark(false)
    positions.set(b.id, {
      cursor,
      anchor: first?.dataset.record,
      top: first ? first.getBoundingClientRect().top - top : 0,
      bottom: keepBottom.current,
    })
  }
  const busy = b.state === 'running' && page?.end === page?.total && !page?.lines.at(-1)?.inProgress
  return (
    <>
      <div className="chat-wrap">
        <div ref={scroll} className="chat-scroll" onScroll={remember}>
          <div className="content-width timeline">
            {b.origin && (
              <button
                className="origin"
                type="button"
                onClick={() => b.origin && inspect({ kind: 'source', ...b.origin, title: '分叉出处' })}
              >
                <GitBranch />
                从「{lookup(s, b.origin.branch)}」{b.origin.record ? '分叉' : '的会话起点创建'}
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
                        ? '没有已写入的消息。'
                        : '在这里交代任务。输入 / 选择命令或技能，用 @ 指明文件和分支。'}
                    </p>
                  </div>
                )}
                {page.lines.map((line, n) => {
                  const start = line.segment !== page.lines[n - 1]?.segment
                  const end = line.segment !== page.lines[n + 1]?.segment
                  return (
                    <div key={line.id}>
                      {start && n > 0 && <hr className="segment-boundary" aria-label="段落分界" />}
                      <RecordView
                        line={line}
                        actions={end}
                        continued={
                          !start &&
                          line.kind === 'response' &&
                          page.lines[n - 1]?.kind === 'response' &&
                          page.lines[n - 1]?.branch === line.branch
                        }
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
                {busy ? '等待模型响应' : '本轮使用'} · {modelTitle(space, b.executionModel)}
                {b.executionThinking && ' · 思考 ' + levelText[b.executionThinking]}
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
            {fresh ? '查看新消息' : '回到最新'}
          </button>
        )}
      </div>
      {s.info.archived ? (
        <div className="archive-tip">归档会话只读，取消归档后可继续工作。</div>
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
