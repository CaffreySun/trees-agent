import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  GitBranch,
  GitFork,
  Maximize2,
  Minus,
  Network,
  Plus,
  Search,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useT } from './i18n.tsx'
import { type Coordinate, directions, geometry } from './state/graph.ts'
import {
  Icon,
  lookup,
  Modal,
  receiptText,
  Status,
  short,
  useDialogs,
  useDrawer,
  useTree,
} from './ui.tsx'

function line(a: Coordinate, b: Coordinate) {
  const x = a.x + 164,
    y = a.y + 27,
    u = b.x,
    v = b.y + 27,
    m = (x + u) / 2
  return 'M' + x + ' ' + y + ' C' + m + ' ' + y + ' ' + m + ' ' + v + ' ' + u + ' ' + v
}
function arrow(a: Coordinate, b: Coordinate) {
  const forward = a.y < b.y || (a.y === b.y && a.x < b.x)
  if (a.x === b.x) {
    const x = a.x + (forward ? 166 : -2),
      y = a.y + 27,
      v = b.y + 27,
      left = forward ? 42 : -42
    return (
      'M' + x + ' ' + y + ' C' + (x + left) + ' ' + y + ' ' + (x + left) + ' ' + v + ' ' + x + ' ' + v
    )
  }
  const x = a.x + 82,
    u = b.x + 82,
    offset = forward ? 57 : -3,
    y = a.y + offset,
    v = b.y + offset,
    top = forward ? Math.max(y, v) + 50 : Math.min(y, v) - 50
  return 'M' + x + ' ' + y + ' C' + x + ' ' + top + ' ' + u + ' ' + top + ' ' + u + ' ' + v
}
type View = { scale: number; x: number; y: number }
function Topology() {
  const { snapshot: s, branch, visit } = useTree()
  const tr = useT()
  const graph = geometry(s.branches, branch.id)
  const links = directions(s.relations)
  const [filter, choose] = useState('all')
  const [view, set] = useState<View>({ x: 0, y: 0, scale: 1 })
  const container = useRef<HTMLDivElement>(null)
  const grab = useRef<{ x: number; y: number; id: number } | null>(null)
  const focus = graph.index.get(branch.id) ?? graph.root
  const graphRef = useRef({ focus, graph })
  graphRef.current = { focus, graph }
  const position = useCallback((fit = false) => {
    const area = container.current
    if (!area) return
    const { focus, graph } = graphRef.current
    const scale = fit ? Math.min(1, area.clientWidth / graph.width, area.clientHeight / graph.height) : 1
    const cx = fit ? graph.width / 2 : focus.x + 82,
      cy = fit ? graph.height / 2 : focus.y + 27
    set({ scale, x: area.clientWidth / 2 - scale * cx, y: area.clientHeight / 2 - scale * cy })
  }, [])
  useLayoutEffect(() => {
    const el = container.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return
      const g = graphRef.current.graph
      position(el.clientWidth >= g.width && el.clientHeight >= g.height)
      observer.disconnect()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [position])
  function zoom(ratio: number, px?: number, py?: number) {
    const area = container.current
    if (!area) return
    const ax = px ?? area.clientWidth / 2,
      ay = py ?? area.clientHeight / 2
    set((old) => {
      const scale = Math.min(2.5, Math.max(0.12, old.scale * ratio))
      return {
        scale,
        x: ax - ((ax - old.x) * scale) / old.scale,
        y: ay - ((ay - old.y) * scale) / old.scale,
      }
    })
  }
  const { width, height } = graph
  return (
    <Modal wide title={tr('shell.topology.title')}>
      <div className="row wrap graph-actions">
        <select
          aria-label={tr('shell.topology.links')}
          value={filter}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="all">{tr('shell.topology.allLinks')}</option>
          <option value="none">{tr('shell.topology.noLinks')}</option>
          {links.map((l) => (
            <option key={l.key} value={l.key}>
              {lookup(s, l.from)} → {lookup(s, l.to)} · {l.links.length}
            </option>
          ))}
        </select>
        <span className="grow" />
        <Icon label={tr('shell.topology.zoomOut')} onClick={() => zoom(0.8)}>
          <Minus />
        </Icon>
        <small>{Math.round(view.scale * 100)}%</small>
        <Icon label={tr('shell.topology.zoomIn')} onClick={() => zoom(1.25)}>
          <Plus />
        </Icon>
        <Icon label={tr('shell.topology.fit')} onClick={() => position(true)}>
          <Maximize2 />
        </Icon>
        <Icon label={tr('shell.topology.focus')} onClick={() => position()}>
          <Crosshair />
        </Icon>
      </div>
      <div
        className="canvas"
        ref={container}
        onWheel={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          zoom(e.deltaY > 0 ? 0.9 : 1.1, e.clientX - rect.x, e.clientY - rect.y)
        }}
        onPointerDown={(e) => {
          if ((e.target as Element).closest('button') || e.button !== 0) return
          grab.current = { id: e.pointerId, x: e.clientX - view.x, y: e.clientY - view.y }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const p = grab.current
          if (p?.id === e.pointerId) set({ ...view, x: e.clientX - p.x, y: e.clientY - p.y })
        }}
        onLostPointerCapture={() => {
          grab.current = null
        }}
      >
        <div
          className="plane"
          style={{
            width,
            height,
            transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')',
          }}
        >
          <svg width={width} height={height} aria-hidden="true" fill="none">
            <defs>
              <marker id="tip" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                <path d="M0,0 L7,3.5 L0,7Z" fill="var(--blue)" />
              </marker>
            </defs>
            {graph.nodes.map((n) => (
              <path
                key={n.id}
                d={line(graph.index.get(n.parent) ?? graph.root, n)}
                stroke={n.active ? 'var(--green)' : 'var(--line-strong)'}
                strokeWidth={n.active ? 2.5 : 1.6}
              />
            ))}
            {links
              .filter((l) => filter === 'all' || filter === l.key)
              .map((l) => {
                const a = graph.index.get(l.from),
                  b = graph.index.get(l.to)
                return a && b ? (
                  <path
                    key={l.key}
                    d={arrow(a, b)}
                    stroke="var(--blue)"
                    strokeWidth="1.7"
                    strokeDasharray="5 4"
                    markerEnd="url(#tip)"
                  >
                    <title>
                      {lookup(s, l.from)} → {lookup(s, l.to)} · {l.links.length}
                    </title>
                  </path>
                ) : null
              })}
          </svg>
          <span className="graph-node graph-root" style={{ left: graph.root.x, top: graph.root.y }}>
            <span className="cut">{s.info.name}</span>
            <small>{tr('common.branch.origin')}</small>
          </span>
          {graph.nodes.map((n) => {
            const b = s.branches.find((x) => x.id === n.id)
            return (
              b && (
                <button
                  key={n.id}
                  type="button"
                  className={'graph-node' + (branch.id === b.id ? ' selected' : '')}
                  style={{ left: n.x, top: n.y }}
                  title={lookup(s, b.id)}
                  onClick={() => visit(b.id)}
                >
                  <strong className="cut">{lookup(s, b.id)}</strong>
                  <Status branch={b} />
                </button>
              )
            )
          })}
        </div>
      </div>
      <small>{tr('shell.topology.note')}</small>
    </Modal>
  )
}

export function Relations({ close }: { close: () => void }) {
  const drawer = useDrawer(1119)
  const tr = useT()
  const { snapshot: s, branch: b, visit, inspect, writable, edit } = useTree(),
    { open } = useDialogs()
  const [name, set] = useState(''),
    [state, filter] = useState('')
  const [hidden, fold] = useState<string[]>([])
  const links = directions(s.relations),
    tree = geometry(s.branches, b.id)
  const skip = new Set<string>()
  const searching = !!name.trim() || !!state
  const rows = tree.nodes.flatMap((n) => {
    if (hidden.includes(n.parent) || skip.has(n.parent)) skip.add(n.id)
    const branch = s.branches.find((x) => x.id === n.id)
    if (!branch || (!searching && skip.has(n.id))) return []
    if (state && branch.state !== state) return []
    if (!branch.name.toLowerCase().includes(name.trim().toLowerCase())) return []
    return [{ n, branch }]
  })
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) close()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [close])
  return (
    <>
      <button
        type="button"
        tabIndex={-1}
        className="veil graph-veil"
        aria-label={tr('shell.relations.hide')}
        onClick={close}
      />
      <aside ref={drawer} tabIndex={-1} className="relations" aria-label={tr('shell.relations.aside')}>
        <header className="row">
          <h2>{tr('shell.relations.title')}</h2>
          <small>{s.branches.length}</small>
          <span className="grow" />
          <Icon label={tr('shell.relations.openTopology')} onClick={() => open(<Topology />)}>
            <Network />
          </Icon>
          <Icon label={tr('shell.relations.close')} onClick={close}>
            <X />
          </Icon>
        </header>
        <div className="row">
          <label className="filter grow">
            <Search />
            <input
              aria-label={tr('shell.relations.search')}
              type="search"
              placeholder={tr('shell.relations.search')}
              value={name}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <select
            aria-label={tr('shell.relations.status')}
            value={state}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">{tr('shell.relations.allStates')}</option>
            <option value="running">{tr('common.status.running')}</option>
            <option value="waiting">{tr('common.status.waiting')}</option>
            <option value="stopped">{tr('common.status.stopped')}</option>
            <option value="idle">{tr('common.status.idle')}</option>
          </select>
        </div>
        <div className="relation-scroll">
          <div className="root row">
            <GitFork />
            {s.info.name}
            <span className="grow" />
            {writable && (
              <Icon label={tr('shell.action.newBranch')} onClick={() => edit('blank')}>
                <Plus />
              </Icon>
            )}
          </div>
          {rows.length === 0 && <p className="muted">{tr('shell.relations.empty')}</p>}
          {rows.map(({ n, branch: x }) => (
            <div
              key={n.id}
              className="tree-row"
              style={{ marginLeft: searching ? 0 : Math.min(4, n.depth - 1) * 14 }}
            >
              <div className={'row' + (x.id === b.id ? ' selected' : '')}>
                {!searching && n.children.length ? (
                  <Icon
                    label={tr('shell.relations.toggle', { name: x.name })}
                    onClick={() =>
                      fold((old) =>
                        old.includes(x.id) ? old.filter((id) => id !== x.id) : [...old, x.id],
                      )
                    }
                  >
                    {hidden.includes(x.id) ? <ChevronRight /> : <ChevronDown />}
                  </Icon>
                ) : (
                  <span className="tree-pad" />
                )}
                <button type="button" className="grow" onClick={() => visit(x.id)}>
                  <GitBranch />
                  <span className="cut">{lookup(s, x.id)}</span>
                  <span className="grow" />
                  <Status branch={x} />
                </button>
              </div>
              {(searching || n.depth > 4) && (
                <small>
                  {tr('shell.relations.parent', {
                    branch: n.parent ? lookup(s, n.parent) : tr('common.branch.origin'),
                  })}
                </small>
              )}
            </div>
          ))}
          {b.origin && (
            <button
              type="button"
              className="source-link"
              onClick={() =>
                b.origin &&
                inspect({ kind: 'source', ...b.origin, title: tr('shell.relations.originTitle') })
              }
            >
              {tr('shell.relations.origin', { branch: lookup(s, b.origin.branch) })}
            </button>
          )}
          <div className="row section-heading">
            <h3>{tr('shell.relations.messages')}</h3>
            <span className="grow" />
            <button type="button" onClick={() => open(<Topology />)}>
              <Network />
              {tr('shell.relations.viewTopology')}
            </button>
          </div>
          {!links.length && <p className="muted">{tr('shell.relations.noMessages')}</p>}
          {links.map((l) => (
            <details key={l.key} className="way">
              <summary>
                <ChevronRight />
                <span>
                  {lookup(s, l.from)} → {lookup(s, l.to)}
                  <small>
                    {tr('shell.relations.linkCounts', { written: l.written, queued: l.queued })}
                  </small>
                </span>
              </summary>
              {l.links.map((x) => (
                <button
                  type="button"
                  key={x.messageId}
                  onClick={() => inspect({ kind: 'delivery', messageId: x.messageId })}
                >
                  {short(x.messageId)} · {x.summary ? tr('shell.relations.summaryPrefix') : ''}
                  {receiptText(x)}
                </button>
              ))}
            </details>
          ))}
        </div>
      </aside>
    </>
  )
}
