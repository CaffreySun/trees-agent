import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { PluginBranch, PluginCard, PluginSlot } from '../../protocol/plugins.ts'
import { type Site, SiteContext } from '../ui.tsx'
import { draftAnchor, useActions } from './actions.tsx'
import { useCatalogs } from './catalog.tsx'
import { type Workbench, WorkbenchContext } from './context.ts'
import {
  type Catalog,
  currentBranch,
  type Entry,
  entries,
  match,
  type Navigation,
  type Surface,
  sameTarget,
  sitePosition,
  surface,
} from './state.ts'
import type { locateItem } from './target.ts'

function find(catalog: Catalog | undefined, slot: PluginSlot, item?: Surface, archived = false) {
  if (!item) return
  const entry = entries(catalog, slot, item, archived).find((view) => match(view, item))
  if (!entry || !item.card) return entry
  return { ...entry, view: { ...entry.view, card: item.card } }
}
const conversation: Navigation = { mode: 'chat' }

export function PluginWorkbench({ site, children }: { site: Site; children: ReactNode }) {
  const { projects, active, readers } = useCatalogs(site)
  const [navigation, set] = useState<Navigation>(conversation)
  const memory = useRef(new Map<string, { instance: string; value: Record<string, unknown> }>())
  const right = navigation.right === 'relations' ? undefined : navigation.right
  const catalog = (value?: Surface) =>
    value?.branch || value?.session ? active : projects.get(value?.workspace ?? '')
  const page = find(catalog(navigation.page), 'project', navigation.page)
  const archived = !!site.snapshot?.info.archived
  const panel = find(catalog(right), 'panel', right, !!right?.session && archived)
  const tab = find(active, 'session', navigation.tab, archived)
  const { session, branch } = currentBranch(site)
  const location = JSON.stringify([
    site.space.id,
    site.space.grant,
    session,
    branch,
    navigation.page?.instance,
    navigation.page?.id,
    navigation.tab?.id,
    navigation.mode,
  ])
  useEffect(() => {
    // Wait for the new target's first read before deciding a restored view
    // has gone away. A withdrawn view must not reopen on a later refresh.
    function missing(value: Surface | undefined, entry: Entry | undefined) {
      if (!value || entry) return false
      const space = site.directory.folders.find((f) => f.space.id === value.workspace)?.space
      return space?.pluginRevision === undefined || !!catalog(value)
    }
    const closePage = missing(navigation.page, page)
    const closePanel = missing(right, panel)
    const closeTab = missing(navigation.tab, tab)
    const choice = navigation.command
    const closeCommand =
      choice &&
      (!sameTarget(site, choice) ||
        site.space.pluginRevision === undefined ||
        (active &&
          !active.views.plugins.some(
            (p) =>
              p.instance === choice.plugin.instance &&
              p.commands.some((c) => c.name === choice.command.name),
          )))
    if (closePanel || closePage || closeTab || closeCommand)
      set((old) =>
        old !== navigation
          ? old
          : {
              ...old,
              page: closePage ? undefined : old.page,
              tab: closeTab ? undefined : old.tab,
              right: closePanel ? undefined : old.right,
              command: closeCommand ? undefined : old.command,
            },
      )
    if (memory.current.size) {
      const instances = new Set(
        [...projects.values()].flatMap((c) => c.views.plugins.map((p) => p.instance)),
      )
      for (const [key, item] of memory.current)
        if (!instances.has(item.instance)) memory.current.delete(key)
    }
  })
  const go: Site['go'] = (workspace, next, branch, compose) => {
    set((old) => ({
      ...conversation,
      right:
        !compose && old.right === 'relations' && next === session && window.innerWidth >= 1120
          ? 'relations'
          : undefined,
    }))
    site.go(workspace, next, branch, compose)
  }
  function navigate(dest: PluginBranch, located?: Awaited<ReturnType<typeof locateItem>>) {
    const { command: _, back, ...display } = navigation
    const restore = back ?? { position: sitePosition(site), display }
    set({
      ...conversation,
      back: restore,
      right: located ? surface(located.entry, located.card) : undefined,
    })
    site.go(dest.project, dest.session, dest.branch)
  }
  function back() {
    const origin = navigation.back
    if (!origin) return
    const { position, display } = origin
    const folder = site.directory.folders.find((f) => f.space.id === position.workspace)
    const valid =
      folder &&
      (!position.session || [...folder.active, ...folder.archive].some((s) => s.id === position.session))
    set(valid ? display : conversation)
    site.go(
      folder?.space.id ?? site.space.id,
      valid ? position.session : '',
      valid ? position.branch : '',
    )
  }
  function show(entry: Entry, card?: PluginCard) {
    const slot = entry.view.slot
    if (!['project', 'panel', 'session'].includes(slot)) return false
    if (slot === 'session' && !sameTarget(site, entry)) return false
    const value = surface(entry, card)
    if (window.innerWidth < 900) site.setLeft(false)
    if (slot === 'project') set((old) => ({ ...old, page: value, right: undefined, command: undefined }))
    else if (slot === 'session')
      set((old) => ({ ...old, page: undefined, tab: value, command: undefined }))
    else set((old) => ({ ...old, right: value }))
    return true
  }
  const { execute, dialogs } = useActions({
    site,
    active,
    projects,
    page,
    panel,
    location,
    navigate,
    show,
    enter: navigate,
  })
  const value: Workbench = {
    projects,
    active,
    navigation,
    page,
    tab,
    panel,
    show,
    execute,
    back,
    enter: navigate,
    mode: (mode) => set((old) => ({ ...old, mode, tab: undefined, command: undefined })),
    closePage: () => set((old) => ({ ...old, page: undefined, right: undefined })),
    right: (open) => set((old) => ({ ...old, right: open ? 'relations' : undefined })),
    selectCommand: (choice, anchor) =>
      set((old) => ({
        ...old,
        command: choice
          ? {
              ...choice,
              key: crypto.randomUUID(),
              anchor: anchor ?? draftAnchor(site),
            }
          : undefined,
      })),
    memory(key, instance) {
      if (!memory.current.has(key)) memory.current.set(key, { instance, value: {} })
      return memory.current.get(key)?.value ?? {}
    },
  }
  return (
    <SiteContext.Provider value={{ ...site, go }}>
      <WorkbenchContext.Provider value={value}>
        {readers}
        {children}
        {dialogs}
      </WorkbenchContext.Provider>
    </SiteContext.Provider>
  )
}
