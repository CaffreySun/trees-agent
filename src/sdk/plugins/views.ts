import { requireThat } from '../../core/ledger.ts'
import type {
  PluginDescriptor,
  PluginDisplay,
  PluginTarget,
  PluginView,
} from '../../protocol/plugins.ts'
import type { ViewContext } from './api.ts'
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
  for (const view of ext.views.values()) {
    if (!available(ext, view)) continue
    const scope = scopeOf(view)
    const scopedTarget =
      scope === 'project' ? {} : scope === 'session' ? { session } : { session, branch }
    const row = view.slot === 'sessionRow' || view.slot === 'branchRow'
    const published = Array.from(ext.published.values()).filter((v) => v.id === view.id)
    if (row) for (const entry of published) views.push(structuredClone({ ...entry, scope }))
    const skip = scope === 'session' ? !session : scope === 'branch' && !branch
    const info = { ...display(view), scope }
    if (skip) {
      if (row && (!published.length || view.action || view.command)) views.push(info)
      continue
    }
    try {
      const ctx = await scoped(scopedTarget)
      if (ctx.readOnly && !view.readOnly && (view.slot === 'message' || view.slot === 'selection'))
        continue
      const current = published.find(
        (p) => p.session === scopedTarget.session && p.branch === scopedTarget.branch,
      )
      if (row && current) continue
      const card =
        current?.card ??
        (view.render ? await view.render({ ...ctx, state: structuredClone(ctx.state) }) : view.card)
      if (view.render && !card && !view.command && !view.action) continue
      if (row && !card && !view.render) {
        views.push(info)
        continue
      }
      views.push({ ...info, ...scopedTarget, version: ctx.state.version, card: structuredClone(card) })
    } catch {
      warn()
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
