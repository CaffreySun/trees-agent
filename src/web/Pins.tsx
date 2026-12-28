import { Pin, PinOff } from 'lucide-react'
import { useState } from 'react'
import type { SessionInfo } from '../sdk/index.ts'
import { describe, request, sessionPath } from './client.ts'
import { useT } from './i18n.tsx'
import type { Space } from './types.ts'
import { useSite } from './ui.tsx'

// Sort a copy: neither project recovery nor the default branch follows pins.
export function pinnedFirst<T>(items: readonly T[], pinned: (item: T) => boolean) {
  return items.toSorted((a, b) => Number(pinned(b)) - Number(pinned(a)))
}

export function PinButton({
  space,
  item,
  branch,
  menu = false,
}: {
  space: Space
  item: SessionInfo
  branch?: { id: string; name: string }
  menu?: boolean
}) {
  const { online, refresh, notify } = useSite()
  const [pending, setPending] = useState(false)
  const tr = useT()
  const pinned = branch ? !!item.pinnedBranches?.includes(branch.id) : !!item.pinned
  const action = branch
    ? pinned
      ? 'shell.nav.unpinBranch'
      : 'shell.nav.pinBranch'
    : pinned
      ? 'shell.nav.unpinSession'
      : 'shell.nav.pinSession'
  const label = tr(action, { name: branch?.name ?? item.name })
  async function change() {
    if (pending) return
    setPending(true)
    try {
      await request(space, sessionPath(item.id) + '/lifecycle', {
        kind: 'pin',
        id: item.id,
        revision: item.revision,
        operationId: crypto.randomUUID(),
        branch: branch?.id,
        pinned: !pinned,
      })
    } catch (error) {
      notify(describe(error))
    } finally {
      refresh()
      setPending(false)
    }
  }
  return (
    <button
      type="button"
      className={menu ? undefined : 'icon nav-pin'}
      title={label}
      aria-label={label}
      aria-pressed={pinned}
      disabled={!online}
      aria-disabled={pending}
      onClick={change}
    >
      {pinned && menu ? <PinOff /> : <Pin fill={pinned ? 'currentColor' : 'none'} />}
      {menu && <span className="cut">{label}</span>}
    </button>
  )
}
