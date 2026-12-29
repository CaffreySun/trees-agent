import { useCallback, useEffect, useRef, useState } from 'react'
import type { PluginTarget, PluginViews } from '../../protocol/plugins.ts'
import { request } from '../client.ts'
import { useLoad } from '../live.ts'
import { describeCode, t } from '../locale.ts'
import type { Space } from '../types.ts'
import type { Site } from '../ui.tsx'
import { type Catalog, currentBranch, sourceName } from './state.ts'

export async function readViews(space: Space, target: PluginTarget, signal?: AbortSignal) {
  const data = await request<PluginViews>(space, '/plugins/views', target, signal)
  // An incompatible plugin can have a warning but no visible entry.
  const sources = [
    ...data.plugins,
    ...data.warnings.map(({ name, pluginId }) => ({ name, id: pluginId })),
  ]
  const plugins = data.plugins.map((plugin) => ({
    ...plugin,
    name: sourceName(plugin.name, plugin.id, sources),
  }))
  const warnings = data.warnings.map((warning) => ({
    ...warning,
    name: sourceName(warning.name, warning.pluginId, sources),
  }))
  return { ...data, plugins, warnings }
}
type Saved = { root: string; grant?: string; views: PluginViews }
type Publish = (space: Space, views?: PluginViews) => void

function ProjectReader({
  space,
  publish,
  notify,
  online,
}: {
  space: Space
  publish: Publish
  notify: Site['notify']
  online: boolean
}) {
  const { id, grant } = space
  const { value, error } = useLoad(
    id + '/' + (grant ?? ''),
    (signal) => readViews(space, {}, signal),
    String(space.pluginRevision) + '/' + online,
  )
  useEffect(() => {
    if (value) publish(space, value)
  }, [space, value, publish])
  useEffect(() => {
    if (error) notify(t('plugins.viewFailed', { reason: error }))
  }, [error, notify])
  return null
}

// Project-level reads also include published badges for collapsed rows. The
// selected branch gets a separate snapshot. Never reuse an old branch read
// during navigation, even if the two projects have the same directory name.
export function useCatalogs(site: Site) {
  const [saved, set] = useState<Map<string, Saved>>(() => new Map())
  const publish = useCallback<Publish>((space, views) => {
    set((old) => {
      if (views && old.get(space.id)?.views === views) return old
      const next = new Map(old)
      if (views) next.set(space.id, { grant: space.grant, root: space.root, views })
      else next.delete(space.id)
      return next
    })
  }, [])
  const { directory, space, online, notify, snapshot } = site
  const target = currentBranch(site)
  const revision = space.pluginRevision
  const key =
    revision !== undefined && target.branch ? JSON.stringify([space.id, space.grant, target]) : undefined
  const branch = useLoad(
    key,
    (signal) => readViews(space, target, signal),
    [revision, online, snapshot?.info.archived].join('/'),
  )
  useEffect(() => {
    if (branch.error) notify(t('plugins.viewFailed', { reason: branch.error }))
  }, [branch.error, notify])
  const projects = new Map<string, Catalog>()
  const readers = directory.folders.flatMap(({ space }) => {
    if (space.pluginRevision === undefined) return []
    const current = saved.get(space.id)
    if (current && current.grant === space.grant && current.root === space.root)
      projects.set(space.id, { space, views: current.views })
    return [
      <ProjectReader
        key={JSON.stringify([space.id, space.grant, space.root])}
        space={space}
        publish={publish}
        online={online}
        notify={notify}
      />,
    ]
  })
  const active = branch.value && key ? { space, views: branch.value } : undefined
  const warnings = JSON.stringify(
    [...(projects.get(space.id)?.views.warnings ?? []), ...(active?.views.warnings ?? [])].map(
      ({ name, code }) => (code ? name + ' · ' + describeCode(code) : name),
    ),
  )
  const shown = useRef(new Set<string>())
  useEffect(() => {
    const next = new Set<string>(JSON.parse(warnings))
    for (const reason of next) if (!shown.current.has(reason)) notify(t('plugins.warning', { reason }))
    shown.current = next
  }, [warnings, notify])
  useEffect(() => {
    for (const [id, old] of saved) {
      const current = directory.folders.find((f) => f.space.id === id)?.space
      if (
        !current ||
        old.grant !== current.grant ||
        old.root !== current.root ||
        current.pluginRevision === undefined
      ) {
        set((previous) => {
          if (previous.get(id) !== old) return previous
          const next = new Map(previous)
          next.delete(id)
          return next
        })
      }
    }
  }, [saved, directory.folders])
  return { active, projects, readers }
}
