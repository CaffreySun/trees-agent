import { useSite } from '../ui.tsx'
import { Action } from './Action.tsx'
import { ViewCard } from './Card.tsx'
import { usePlugins } from './context.ts'
import { currentBranch, entries, viewKey } from './state.ts'

export function InputFeedback({ slot }: { slot: 'above' | 'status' }) {
  const site = useSite()
  const { active } = usePlugins()
  const list = entries(active, slot, currentBranch(site)).filter(
    (entry) => entry.view.card || entry.view.action || entry.view.command,
  )
  if (!list.length) return null
  return (
    <div className={'plugin-feedback plugin-' + slot}>
      {list.map((entry) => (
        <div key={viewKey(entry)} title={entry.plugin.name}>
          {entry.view.card && <ViewCard entry={entry} />}
          {(entry.view.action || entry.view.command) && <Action entry={entry} />}
        </div>
      ))}
    </div>
  )
}
