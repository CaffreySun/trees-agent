import { requireThat } from '../../core/ledger.ts'
import type {
  PluginDescriptor,
  PluginDisplay,
  PluginTarget,
  PluginView,
} from '../../protocol/plugins.ts'
import type { ViewContext } from './api.ts'
import type { PluginServices } from './context.ts'
import { describeCommand, display, type Extension } from './registry.ts'

export function scopeOf(view: PluginView) {
  if (view.scope) return view.scope
  if (view.slot === 'sessionRow') return 'session'
  if (['project', 'panel', 'result'].includes(view.slot)) return 'project'
  return 'branch'
}
export function available(ext: Extension, view: PluginView) {
  return !view.command || (ext.instance.commands && ext.commands.has(view.command))
}
export async function describe(
  ext: Extension,
  target: PluginTarget,
  read: (target: PluginTarget) => Promise<ViewContext>,
  host: PluginServices,
  warn: () => void,
): Promise<PluginDescriptor> {
  const { id, name, version, instance, commands } = ext.instance
  const views: PluginDisplay[] = []
  const { session, branch } = target
  const contexts = new Map<string, Promise<ViewContext>>()
  function scoped(t: PluginTarget) {
    const key = JSON.stringify([t.session, t.branch])
    let found = contexts.get(key)
    if (!found) {
      found = read(t)
      contexts.set(key, found)
    }
    return found
  }
  const stateVersion = branch ? (await scoped(target)).state.version : undefined
  const rows = new Map<string, PluginTarget[]>()
  function targets(scope: string) {
    const previous = rows.get(scope)
    if (previous) return previous
    const targets: PluginTarget[] = []
    for (const entry of [...host.sessions(), ...host.sessions(true)]) {
      try {
        const session = entry.id
        if (scope === 'session') targets.push({ session })
        else for (const b of host.branches(session)) targets.push({ session, branch: b.id })
      } catch {
        warn()
      }
    }
    rows.set(scope, targets)
    return targets
  }
  for (const view of ext.views.values()) {
    if (!available(ext, view)) continue
    const scope = scopeOf(view)
    const row = view.slot === 'sessionRow' || view.slot === 'branchRow'
    const info = { ...display(view), scope }
    const match = scope === 'project' ? {} : scope === 'session' ? { session } : { session, branch }
    const skip = scope === 'session' ? !session : scope === 'branch' && !branch
    // Publish-only badges need only the rows with data. Clickable entries
    // carry the exact state version of each target, including collapsed rows.
    if (row && !view.render && !view.action && !view.command && !view.card) {
      for (const p of ext.published.values()) {
        if (p.id === view.id) {
          try {
            const ctx = await scoped(p)
            views.push({ ...structuredClone(p), scope, version: ctx.state.version })
          } catch {
            warn()
          }
        }
      }
      continue
    }
    if (!row && skip) continue
    for (const t of row ? targets(scope) : [match]) {
      const key = JSON.stringify([view.id, t.session, t.branch])
      if (ext.withdrawn.has(key) && view.slot !== 'panel') continue
      try {
        const ctx = await scoped(t)
        if (ctx.readOnly && !view.readOnly && (view.slot === 'message' || view.slot === 'selection'))
          continue
        const published = ext.published.get(key)
        const card =
          published?.card ??
          (view.render ? await view.render({ ...ctx, state: structuredClone(ctx.state) }) : view.card)
        if (!card && !view.command && !view.action && view.slot !== 'panel') continue
        views.push({
          ...info,
          session: t.session,
          branch: t.branch,
          version: ctx.state.version,
          card: structuredClone(card),
        })
      } catch {
        warn()
      }
    }
  }
  ext.check()
  return {
    id,
    name,
    version,
    instance,
    stateVersion,
    commands: commands ? [...ext.commands.values()].map(describeCommand) : [],
    views,
  }
}
export function checkTarget(view: PluginView, { session, branch }: PluginTarget) {
  const scope = scopeOf(view)
  requireThat(
    scope === 'branch'
      ? session && branch
      : scope === 'session'
        ? session && !branch
        : !session && !branch,
    'invalid_plugin_target',
  )
}
