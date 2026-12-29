import type {
  PluginAction,
  PluginCard,
  PluginCommand,
  PluginDescriptor,
  PluginDisplay,
  PluginInvocation,
  PluginSlot,
  PluginStep,
  PluginTarget,
  PluginViews,
} from '../../protocol/plugins.ts'
import type { Draft } from '../state/input.ts'
import type { Position, Space } from '../types.ts'
import type { Site } from '../ui.tsx'

export function pluginRevision(space: Space) {
  return space.pluginRevision
}

export type Catalog = { space: Space; views: PluginViews }
export type Owner = {
  space: Space
  plugin: PluginDescriptor
  target: PluginTarget
  version?: string | null
  archived?: boolean
}
export type Entry = Owner & { view: PluginDisplay }
export type Surface = {
  workspace: string
  instance: string
  id: string
  card?: PluginCard
} & PluginTarget
export type CommandChoice = Owner & { command: PluginCommand }
export type DraftAnchor = { element: HTMLTextAreaElement; draft?: Draft; at: number; branch: string }
export type SelectedCommand = CommandChoice & { key: string; anchor?: DraftAnchor }
export type Display = {
  page?: Surface
  tab?: Surface
  right?: Surface | 'relations'
  mode: 'chat' | 'context'
}
export type Navigation = Display & {
  back?: { position: Position; display: Display }
  command?: SelectedCommand
}
type Intent<T> = T extends unknown ? Omit<T, keyof PluginInvocation> : never
export type PluginIntent = Intent<Exclude<PluginAction, { kind: 'cancel' | 'reply' }>>
export type Output = Extract<PluginStep, { kind: 'done' }>
export type LineClick = Extract<PluginAction, { kind: 'action' }>['message']

export function byTarget(view: PluginDisplay, target: PluginTarget): PluginTarget {
  const scope =
    view.scope ??
    (view.slot === 'sessionRow'
      ? 'session'
      : ['project', 'panel', 'result'].includes(view.slot)
        ? 'project'
        : 'branch')
  if (scope === 'project') return {}
  const session = view.session ?? target.session
  return scope === 'session' ? { session } : { session, branch: view.branch ?? target.branch }
}

export function entries(
  catalog: Catalog | undefined,
  slot: PluginSlot,
  target: PluginTarget = {},
  archived = false,
): Entry[] {
  if (!catalog) return []
  const result: Entry[] = []
  const { space, views } = catalog
  for (const plugin of views.plugins) {
    const matches = new Map<string, PluginDisplay>()
    for (const view of plugin.views) {
      if (
        view.slot !== slot ||
        (view.session && view.session !== target.session) ||
        (view.branch && view.branch !== target.branch)
      )
        continue
      if (view.command && !plugin.commands.some((c) => c.name === view.command)) continue
      if (archived && !view.readOnly && ['message', 'selection', 'toolbar', 'header'].includes(slot))
        continue
      if (!matches.has(view.id) || view.session || view.branch) matches.set(view.id, view)
    }
    for (const view of matches.values()) {
      const adjusted = byTarget(view, target)
      result.push({
        space,
        plugin,
        view,
        target: adjusted,
        archived,
        version: adjusted.branch
          ? view.version === undefined
            ? plugin.stateVersion
            : view.version
          : undefined,
      })
    }
  }
  return result
}

export function commands(catalog: Catalog | undefined, target: PluginTarget): CommandChoice[] {
  if (!catalog || !target.branch) return []
  return catalog.views.plugins.flatMap((plugin) =>
    plugin.commands.map((command) => ({
      plugin,
      command,
      space: catalog.space,
      target,
      version: plugin.stateVersion ?? null,
    })),
  )
}

export function viewKey(entry: Entry) {
  return JSON.stringify([
    entry.space.id,
    entry.plugin.instance,
    entry.view.id,
    entry.target.session,
    entry.target.branch,
  ])
}
export function surface({ space, plugin, view, target }: Entry, card?: PluginCard): Surface {
  return { workspace: space.id, instance: plugin.instance, id: view.id, ...target, card }
}
export function match(entry: Entry, value?: Surface) {
  return (
    !!value &&
    entry.plugin.instance === value.instance &&
    entry.space.id === value.workspace &&
    entry.view.id === value.id &&
    entry.target.session === value.session &&
    entry.target.branch === value.branch
  )
}
export function currentBranch(site: Site) {
  return { session: site.session, branch: site.branch?.id }
}
export function sitePosition(site: Site): Position {
  return { workspace: site.space.id, session: site.session, branch: site.branch?.id ?? '' }
}
export function viewLabel(entry: Entry) {
  return [entry.view.icon, entry.view.title, entry.plugin.name].filter(Boolean).join(' · ')
}
export function sourceName(name: string, id: string, plugins: PluginDescriptor[]) {
  return plugins.some((p) => p.name === name && p.id !== id) ? name + ' · ' + id.slice(0, 8) : name
}
export function commandKey(choice: CommandChoice) {
  return JSON.stringify([choice.plugin.instance, choice.command.name])
}
export function viewOf(owner: Owner, id: string) {
  const view = owner.plugin.views.find(
    (v) =>
      v.id === id &&
      (!v.session || owner.target.session === v.session) &&
      (!v.branch || owner.target.branch === v.branch),
  )
  return view && { ...owner, view, target: byTarget(view, owner.target) }
}
export function sameTarget(site: Site, owner: Owner) {
  return (
    site.space.id === owner.space.id &&
    (!owner.target.session || site.session === owner.target.session) &&
    (!owner.target.branch || site.branch?.id === owner.target.branch)
  )
}
export function invocation(owner: Owner): PluginInvocation {
  return {
    ...owner.target,
    requestId: crypto.randomUUID(),
    pluginId: owner.plugin.id,
    instance: owner.plugin.instance,
    version: owner.target.branch ? (owner.version ?? null) : undefined,
  }
}
