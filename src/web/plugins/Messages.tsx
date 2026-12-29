import { Ellipsis } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Call, Line } from '../../core/index.ts'
import type { PluginMessageKind, PluginSnapshot } from '../../protocol/plugins.ts'
import { useT } from '../i18n.tsx'
import { useSite } from '../ui.tsx'
import { Action } from './Action.tsx'
import { SnapshotCard } from './Card.tsx'
import { usePlugins } from './context.ts'
import { Floating, Popup } from './Popup.tsx'
import { currentBranch, type Entry, entries, viewKey } from './state.ts'

function messageType(line: Line): PluginMessageKind | undefined {
  if (line.kind === 'omit') return
  if (line.kind === 'message') return line.from ? 'branch' : 'user'
  return line.kind
}
function supports(entry: Entry, kind: PluginMessageKind) {
  return !entry.view.messages || entry.view.messages.includes(kind)
}
export function MessageActions({ line }: { line: Line }) {
  const kind = messageType(line)
  const { active } = usePlugins()
  const site = useSite()
  const tr = useT()
  if (!kind) return null
  const list = entries(active, 'message', currentBranch(site), site.snapshot?.info.archived).filter(
    (e) => supports(e, kind),
  )
  if (!list.length) return null
  const message = { record: line.id, source: line.source }
  const disabled =
    !line.text ||
    line.inProgress ||
    line.interrupted ||
    line.truncated ||
    !!line.attachment ||
    line.calls?.some((c) => c.state === 'running' || c.state === 'pending')
  const reason = disabled ? tr('plugins.incomplete') : undefined
  return (
    <>
      <div className="plugin-wide">
        {list.slice(0, 2).map((e) => (
          <Action key={viewKey(e)} entry={e} message={message} reason={reason} />
        ))}
      </div>
      <div className={list.length > 2 || reason ? '' : 'plugin-narrow'}>
        <Popup label={tr('plugins.messages')} icon={<Ellipsis />}>
          {(close) => (
            <>
              {reason && <p className="muted">{reason}</p>}
              {list.map((e) => (
                <Action
                  key={viewKey(e)}
                  entry={e}
                  message={message}
                  reason={reason}
                  inline
                  close={close}
                />
              ))}
            </>
          )}
        </Popup>
      </div>
    </>
  )
}

type Excerpt = {
  record: string
  source: string
  kind: PluginMessageKind
  selection: string
  rect: DOMRect
}
function excerpt(lines: Line[]): Excerpt | undefined {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed || !selection.toString().trim()) return
  const range = selection.getRangeAt(0)
  const node = range.commonAncestorContainer
  const root = (node instanceof Element ? node : node.parentElement)?.closest(
    '.chat-scroll .reading > :is(.raw, .markdown)',
  )
  if (!root?.contains(range.startContainer) || !root.contains(range.endContainer)) return
  const record = root.closest<HTMLElement>('[data-record]')?.dataset.record
  const line = lines.find((l) => l.id === record)
  if (!line) return
  const kind = messageType(line)
  if (!kind) return
  return {
    kind,
    record: line.id,
    source: line.source,
    selection: selection.toString(),
    rect: range.getBoundingClientRect(),
  }
}

export function SelectionActions({ lines }: { lines: Line[] }) {
  const site = useSite()
  const { active } = usePlugins()
  const tr = useT()
  const items = entries(active, 'selection', currentBranch(site), site.snapshot?.info.archived)
  const [value, set] = useState<Excerpt>()
  const available = items.length > 0
  useEffect(() => {
    if (!available) return
    function changed() {
      if (document.activeElement?.closest('.plugin-popup,dialog')) return
      set(excerpt(lines))
    }
    document.addEventListener('selectionchange', changed)
    return () => document.removeEventListener('selectionchange', changed)
  }, [available, lines])
  if (!value || !available) return null
  const list = items.filter((e) => supports(e, value.kind))
  if (!list.length) return null
  const { record, source, selection } = value
  const close = () => set(undefined)
  return (
    <Floating label={tr('plugins.excerpt')} anchor={value.rect} close={close} focus={false}>
      <div className="plugin-popup-body">
        {list.map((e) => (
          <Action
            key={viewKey(e)}
            entry={e}
            message={{ record, source, selection }}
            inline
            close={close}
          />
        ))}
      </div>
    </Floating>
  )
}

function snapshotOf(call: Call) {
  const snapshot = call.snapshot as PluginSnapshot | undefined
  return snapshot?.pluginId && snapshot.pluginId === call.pluginId && snapshot.card
    ? snapshot
    : undefined
}
export function ToolSnapshot({ call, record }: { call: Call; record: string }) {
  const snapshot = snapshotOf(call)
  return snapshot ? <SnapshotCard snapshot={snapshot} identity={record + '/' + call.id} /> : null
}
export function TurnSnapshots({ line }: { line: Line }) {
  if (line.inProgress || line.calls?.some((c) => c.state === 'pending' || c.state === 'running'))
    return null
  const latest = new Map<string, PluginSnapshot>()
  for (const call of line.calls ?? []) {
    const snapshot = snapshotOf(call)
    if (snapshot?.turn) latest.set(snapshot.pluginId, snapshot)
  }
  return [...latest.values()].map((snapshot) => (
    <SnapshotCard key={snapshot.pluginId} snapshot={snapshot} identity={line.id} turn />
  ))
}
