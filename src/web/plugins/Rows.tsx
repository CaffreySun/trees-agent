import { Ellipsis } from 'lucide-react'
import { useState } from 'react'
import type { SessionInfo } from '../../sdk/index.ts'
import { useT } from '../i18n.tsx'
import type { Space } from '../types.ts'
import { lookup } from '../ui.tsx'
import { Action } from './Action.tsx'
import { ViewCard } from './Card.tsx'
import { usePlugins } from './context.ts'
import { Popup } from './Popup.tsx'
import { type Entry, entries, viewKey, viewLabel } from './state.ts'

function description(entry: Entry) {
  return [viewLabel(entry), entry.view.card?.title, entry.view.card?.text].filter(Boolean).join(' · ')
}

function RowDetails({ list, close }: { list: Entry[]; close: () => void }) {
  return list.map((entry) => (
    <div key={viewKey(entry)} className="plugin-row-details">
      <small>{viewLabel(entry)}</small>
      {entry.view.card && <ViewCard entry={entry} />}
      {(entry.view.action || entry.view.command) && <Action entry={entry} inline close={close} />}
    </div>
  ))
}

function BranchChoices({ space, item, close }: { space: Space; item: SessionInfo; close: () => void }) {
  const { projects } = usePlugins()
  const tr = useT()
  const [filter, search] = useState('')
  const branches = item.branches ?? []
  const rows = branches.flatMap(({ id }) => {
    const label = lookup({ branches }, id)
    if (!label.toLowerCase().includes(filter.trim().toLowerCase())) return []
    const list = entries(
      projects.get(space.id),
      'branchRow',
      { session: item.id, branch: id },
      item.archived,
    )
    return list.length ? [{ id, label, list }] : []
  })
  return (
    <>
      {branches.length > 1 && (
        <input
          type="search"
          value={filter}
          onChange={(e) => search(e.target.value)}
          aria-label={tr('plugins.searchRow')}
          placeholder={tr('plugins.searchRow')}
        />
      )}
      {!rows.length && <small>{tr('plugins.noRows')}</small>}
      {rows.map((row) => (
        <section key={row.id} className="plugin-row-group">
          <strong>{row.label}</strong>
          <RowDetails list={row.list} close={close} />
        </section>
      ))}
    </>
  )
}

export function RowPlugins({
  space,
  item,
  branch,
}: {
  space: Space
  item: SessionInfo
  branch?: string
}) {
  const { projects } = usePlugins()
  const tr = useT()
  const project = projects.get(space.id)
  if (!project) return null
  const list = entries(
    project,
    branch ? 'branchRow' : 'sessionRow',
    { session: item.id, branch },
    item.archived,
  )
  const branches = item.branches ?? []
  const children =
    !branch &&
    project.views.plugins.some((plugin) =>
      plugin.views.some(
        (view) => view.slot === 'branchRow' && (!view.session || view.session === item.id),
      ),
    )
  if (!list.length && !children) return null
  const label = tr('plugins.moreRow', { name: branch ? lookup({ branches }, branch) : item.name })
  const badge = list.filter((e) => !!(e.view.card?.title || e.view.card?.text))
  return (
    <div className="plugin-row">
      {badge.slice(0, 2).map((entry) => (
        <Popup
          key={viewKey(entry)}
          className="plugin-badge"
          label={description(entry)}
          icon={<span className="cut">{entry.view.card?.title ?? entry.view.card?.text}</span>}
        >
          {(close) => <RowDetails list={[entry]} close={close} />}
        </Popup>
      ))}
      <Popup label={label} className="icon plugin-more" icon={<Ellipsis />}>
        {(close) => (
          <>
            <RowDetails list={list} close={close} />
            {children && <BranchChoices space={space} item={item} close={close} />}
          </>
        )}
      </Popup>
    </div>
  )
}
