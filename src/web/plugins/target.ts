import type { Snapshot } from '../../protocol/index.ts'
import type { PluginBranch, PluginDisplay, PluginSource, PluginStep } from '../../protocol/plugins.ts'
import { Fault, request, sessionPath } from '../client.ts'
import type { Page, Space } from '../types.ts'
import { readViews } from './catalog.tsx'
import { byTarget, type Entry, invocation } from './state.ts'

export function branchSnapshot(space: Space, destination: PluginBranch, signal?: AbortSignal) {
  return request<Snapshot>(space, sessionPath(destination.session) + '/snapshot', undefined, signal)
}

export async function verifyDestination(
  space: Space,
  destination: PluginBranch,
  origin?: PluginSource,
  signal?: AbortSignal,
) {
  const { session, branch, project } = destination
  if (space.id !== project) throw new Fault('stale_action', 409)
  const snapshot = await branchSnapshot(space, destination, signal)
  if (snapshot.sessionId !== session || !snapshot.branches.some((b) => b.id === branch))
    throw new Fault('stale_action', 409)
  if (origin) {
    if (origin.project !== project || origin.session !== session || origin.branch !== branch)
      throw new Fault('stale_point', 409)
    const page = await request<Page>(
      space,
      sessionPath(session) + '/read',
      {
        kind: 'history',
        selection: { source: origin.source },
        around: origin.record,
        limit: 1,
      },
      signal,
    )
    if (!page.lines.some((line) => line.id === origin.record && line.branch === origin.writer))
      throw new Fault('stale_point', 409)
  }
  return snapshot
}

export async function locateItem(
  space: Space,
  destination: PluginBranch,
  pluginId: string,
  item: string | undefined,
  signal?: AbortSignal,
) {
  const target = { session: destination.session, branch: destination.branch }
  const views = await readViews(space, target, signal)
  const plugin = views.plugins.find((p) => p.id === pluginId)
  if (!plugin) throw new Fault('plugin_not_allowed', 403)
  if (item === undefined) return
  const owner = { space, plugin, target, version: plugin.stateVersion }
  const result = await request<PluginStep>(
    space,
    '/plugins/action',
    { ...invocation(owner), kind: 'locate', item },
    signal,
  )
  const view =
    result.kind === 'done' &&
    plugin.views.find((v: PluginDisplay) => v.id === result.view && v.slot === 'panel')
  if (!view || result.kind !== 'done' || !result.card) throw new Fault('stale_action', 409)
  const entry: Entry = { ...owner, view, target: byTarget(view, target) }
  return { entry, card: result.card }
}
