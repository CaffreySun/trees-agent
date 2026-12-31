import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { fingerprint, id as newId, requireThat, TreesError } from '../core/ledger.ts'
import type { LanguagePreference, Locale } from '../i18n/types.ts'
import { type Access, permission } from '../policy/project-access.ts'
import type { App } from '../sdk/index.ts'
import { pluginRequest } from './plugins.ts'
import {
  checkProject,
  directoryName,
  locationSchema,
  type ProjectHost,
  type ProjectPath,
  projectSchema,
  restoredAccess,
  type Workbench,
} from './projects.ts'
import { router, settingsRequest } from './router.ts'
import { key, parse } from './validate.ts'

export type OpenWorkspace = (directory: string) => Promise<App>
type Project = NonNullable<ProjectHost['initial']>
type Entry = {
  id: string
  root: string
  app: App
  api: ReturnType<typeof router>
  off: () => void
  project?: Project
  changing: boolean
  writes: number
}
const confirmed = z.literal(true)
export async function manage(primary: App | undefined, open?: OpenWorkspace, host?: ProjectHost) {
  const listeners = new Set<() => void>()
  const entries = new Map<string, Entry>()
  let globalGrant = newId()
  const locked = new Set<string>()
  const failedRevocations = new Set<string>()
  const isLocked = (root: string) => locked.has(root)
  let closed = false,
    recentUnavailable = false,
    catalogChanged = false
  let tail = Promise.resolve()
  // Serialize only catalogue changes. Model calls in independent projects never wait for this queue.
  function exclusive<T>(action: () => Promise<T>) {
    const task = tail.then(() => {
      requireThat(!closed, 'closed')
      return action()
    })
    tail = task.then(
      () => {},
      () => {},
    )
    return task
  }
  function notify() {
    // A project or settings change ends first use, even if the user later removes it.
    catalogChanged = true
    for (const fn of listeners) fn()
  }
  function remember(project: Project, action: 'remember' | 'once' | 'touch') {
    try {
      host?.recent?.update(project.path.directory, action, project.path.identity)
      if (action !== 'touch') failedRevocations.delete(project.path.directory)
    } catch {
      if (action === 'once') failedRevocations.add(project.path.directory)
      recentUnavailable = true
    }
  }
  async function attach(app: App, project?: Project, record: 'remember' | 'once' | 'recorded' = 'once') {
    try {
      const { id, root } = project?.view ?? (await app.workspace())
      requireThat(!closed && !entries.has(id), 'closed')
      if (project) {
        project.listen(notify)
        if (project.access === 'locked') locked.add(root)
        if (record !== 'recorded') remember(project, record)
      }
      const item = {
        id,
        root,
        app,
        api: router(app),
        off: app.subscribe(notify),
        project,
        changing: false,
        writes: 0,
      }
      if (!entries.size) globalGrant = newId()
      entries.set(id, item)
      notify()
      return item
    } catch (error) {
      project?.approvals.close()
      await app.close()
      throw error
    }
  }
  const store = host?.workbench
  let location: Workbench['location']
  let workbenchUnavailable = host?.unavailable ?? false
  function persist() {
    if (!store) return
    if (location && !entries.has(location.workspace)) location = undefined
    const projects: Workbench['projects'] = []
    for (const { project } of entries.values()) {
      if (project) projects.push({ ...project.path, access: restoredAccess(project.access) })
    }
    try {
      store.save({ projects, location })
      workbenchUnavailable = false
    } catch {
      workbenchUnavailable = true
    }
  }
  function saveWorkbench() {
    const previous = workbenchUnavailable
    persist()
    if (previous !== workbenchUnavailable) notify()
    requireThat(!workbenchUnavailable, 'invalid_workbench')
  }

  // Restore once, before publishing the directory. Attaching a restored project
  // must neither reorder recent history nor renew an expired trust decision.
  if (!primary) requireThat(host && !host.single && !host.initial, 'missing_workspace')
  const initial = host?.initial
  let attached = false
  if (host) {
    for (const item of host.saved.projects) {
      const { directory, identity } = item
      if (initial && directory === initial.path.directory) {
        if (!attached) {
          await attach(initial.app, initial, host.restoredInitial ? 'recorded' : 'once')
          attached = true
        }
        continue
      }
      if ([...entries.values()].some((entry) => entry.root === directory)) continue
      try {
        const project = await host.create({ directory, identity }, host.restoreMode(item))
        await attach(project.app, project, 'recorded')
      } catch {
        // Missing, replaced or otherwise unavailable directories stay closed.
      }
    }
  }
  if (primary && !attached) await attach(primary, initial)
  location = host?.saved.location
  if (primary || host?.saved.projects.length) persist()
  const home =
    host && !host.single ? await host.openSettings(notify) : await primary?.openSettings?.(notify)
  function get(name?: string) {
    const item = name ? entries.get(name) : entries.values().next().value
    requireThat(item && !closed, 'missing_workspace')
    requireThat(!item.changing, 'stale_grant')
    return item
  }
  function checked(name: string | undefined, grant: unknown) {
    const entry = get(name)
    if (host || grant !== undefined)
      requireThat(name && typeof grant === 'string' && entry.project?.grant === grant, 'stale_grant')
    return entry
  }
  function pendingApprovals(entry: Entry) {
    return [...(entry.project?.approvals.list() ?? []), ...entry.app.mcp.approvals.list()]
  }
  async function describe(entry: Entry) {
    const { project } = entry
    if (project) checkProject(project.path)
    const pending = pendingApprovals(entry)
    return {
      ...(await entry.app.workspace()),
      canOpen: host ? !host.single : !!open,
      access: project?.access,
      grant: project?.grant,
      approvals: project || pending.length ? pending.map(({ id }) => fingerprint(id)) : undefined,
    }
  }
  async function detach(entry: Entry) {
    entry.changing = true
    entry.off()
    // Invalidate every tool before settling an approval or awaiting channel shutdown.
    const closing = entry.app.close()
    entry.project?.approvals.close()
    entries.delete(entry.id)
    if (!entries.size) globalGrant = newId()
    try {
      await entry.api.close()
    } finally {
      await closing
    }
  }
  async function activate(path: ProjectPath, source: 'web' | 'terminal', requested?: Access) {
    requireThat(host, 'invalid_workspace')
    checkProject(path)
    const root = path.directory
    const entry = [...entries.values()].find((x) => x.root === root)
    if (entry?.project) checkProject(entry.project.path)
    const protectedRoot = isLocked(root)
    const current = entry?.project?.access
    const mode = permission(source, current ?? (protectedRoot ? 'locked' : undefined), requested)
    const writable = mode === 'write' || mode === 'shell' || mode === 'trusted'
    if (writable && protectedRoot) requireThat(source === 'terminal', 'terminal_required')
    if (entry && mode === current) {
      const result = await describe(entry)
      if (requested === 'locked') locked.add(root)
      if (entry.project) remember(entry.project, 'touch')
      return result
    }
    try {
      if (entry) {
        entry.changing = true
        const upgrade =
          mode === 'trusted' ||
          (mode === 'shell' && current !== 'trusted') ||
          (mode === 'write' && (current === 'read' || current === 'locked'))
        if (upgrade && entry.project) {
          // Raising access only adds capabilities. Update the live project so a
          // running turn keeps its current round and uses the new tools, limits
          // and instructions from the next round; it does not need to be idle.
          const project = entry.project
          project.access = mode
          project.grant = newId()
          entry.app.setAccess({
            readOnly: false,
            allowShell: mode !== 'write',
            approveCommand: mode === 'shell' ? project.approvals.ask : undefined,
          })
          const saveTrust = source === 'web' && requested === 'trusted'
          remember(project, saveTrust ? 'remember' : 'once')
          if (requested === 'locked') locked.add(root)
          if (writable) locked.delete(root)
          return await describe(entry)
        }
        if (current === 'trusted') {
          // Persist revocation before rebuilding the tool set, even if reopening fails.
          try {
            host.recent?.update(root, 'once')
          } catch {
            failedRevocations.add(root)
            recentUnavailable = true
            await detach(entry)
            throw new TreesError('trust_not_revoked')
          }
        }
        await detach(entry)
      }
      // Rebuild the tool set after a downgrade. No in-flight turn keeps the old capabilities.
      const project = await host.create(path, mode)
      const saveTrust = source === 'web' && requested === 'trusted'
      const added = await attach(
        project.app,
        project,
        current === 'trusted' ? 'recorded' : saveTrust ? 'remember' : 'once',
      )
      if (requested === 'locked') locked.add(root)
      if (writable) locked.delete(root)
      return await describe(added)
    } finally {
      if (entry) entry.changing = false
      persist()
      notify()
    }
  }
  async function add(input: unknown, name?: string, grant?: unknown) {
    if (host) {
      requireThat(!host.single, 'invalid_workspace')
      const { directory, identity, trust, reuse } = parse(
        projectSchema.extend({
          confirmed,
          trust: z.literal('remember').optional(),
          reuse: z.string().length(64).optional(),
        }),
        input,
      )
      return exclusive(() => {
        // A saved decision must still match when this request reaches the queue head.
        const current = [...entries.values()].find((item) => item.root === directory)
        const target = { directory, identity }
        if (current) {
          requireThat(
            !trust && !reuse && current.id === name && current.project?.grant === grant,
            'stale_project_preview',
          )
          return activate(target, 'web')
        }
        requireThat(!name && !grant, 'stale_project_preview')
        if (reuse) {
          requireThat(
            !trust && !failedRevocations.has(directory) && host.recent?.reuse(target) === reuse,
            'stale_project_preview',
          )
        } else requireThat(trust, 'stale_project_preview')
        return activate(target, 'web', 'trusted')
      })
    }
    const { directory } = parse(
      z.strictObject({ directory: z.string().min(1).max(4096), confirmed }),
      input,
    )
    requireThat(open && isAbsolute(directory), 'invalid_workspace')
    return exclusive(async () => {
      const root = await realpath(directory).catch(() => {
        throw new TreesError('missing_workspace')
      })
      for (const item of entries.values()) if (item.root === root) return describe(item)
      return describe(await attach(await open(root)))
    })
  }
  async function desktop() {
    await tail
    const spaces: Awaited<ReturnType<typeof describe>>[] = []
    const unavailable: { id: string; directory: string; grant: string }[] = []
    for (const item of [...entries.values()]) {
      try {
        spaces.push(await describe(item))
      } catch (error) {
        if (!item.project) throw error
        unavailable.push({ id: item.id, directory: item.root, grant: item.project.grant })
      }
    }
    let recent: string[] = []
    try {
      recent =
        host?.recent?.list().filter((path) => ![...entries.values()].some((x) => x.root === path)) ?? []
    } catch {
      recentUnavailable = true
    }
    const global =
      home && !closed
        ? {
            ...home.view(),
            grant: globalGrant,
            appearance: await home.settings.appearance(),
            language: await home.settings.language(),
          }
        : undefined
    return {
      spaces,
      workbench: store ? { location, unavailable: workbenchUnavailable } : undefined,
      firstRun:
        !!home?.newCatalog &&
        !catalogChanged &&
        !!global &&
        !global.connections.length &&
        !global.explicitGlobal &&
        !global.appearance.revision &&
        !recent.length &&
        !recentUnavailable &&
        !workbenchUnavailable,
      unavailable,
      recent,
      recentUnavailable,
      managed: !!host,
      single: !!host?.single,
      global,
    }
  }
  return {
    add,
    get,
    checked,
    desktop,
    list: async () => (await desktop()).spaces,
    // The saved interface language, read through the open settings database.
    async language(): Promise<LanguagePreference> {
      try {
        const settings = home && !closed ? home.settings : entries.values().next().value?.app.settings
        return settings ? (await settings.language()).value : 'auto'
      } catch {
        return 'auto'
      }
    },
    locate(name: string | undefined, grant: unknown, input: unknown) {
      requireThat(store, 'invalid_workspace')
      const { session, branch } = parse(locationSchema, input)
      return exclusive(async () => {
        const { id: workspace } = checked(name, grant)
        if (
          location?.workspace !== workspace ||
          location.session !== session ||
          location.branch !== branch ||
          workbenchUnavailable
        ) {
          location = { workspace, session, branch }
          saveWorkbench()
        }
        return { ok: true }
      })
    },
    async prepareUpgrade() {
      // Include projects that cannot currently be described in the desktop view.
      for (const item of entries.values()) {
        requireThat(
          !item.changing &&
            !item.writes &&
            !pendingApprovals(item).length &&
            !(await item.app.busy({ includeStorage: true })),
          'workspace_busy',
        )
      }
      // Project changes are frozen. Only this process owns the full list and
      // selected location. Never replace an unreadable startup file with an
      // empty workbench just because the installer requested a restart.
      requireThat(!host?.unavailable || !workbenchUnavailable, 'invalid_workbench')
      saveWorkbench()
    },
    inspect(input: unknown): ProjectPath & { reuse?: string } {
      requireThat(host && !host.single, 'invalid_workspace')
      const { directory } = parse(z.strictObject({ directory: z.string().min(1).max(4096) }), input)
      const preview = host.inspect(directory)
      const current = [...entries.values()].find((item) => item.root === preview.directory)
      if (!current) {
        requireThat(!isLocked(preview.directory), 'terminal_required')
        try {
          const reuse = host.recent?.reuse(preview, directory)
          if (reuse && !failedRevocations.has(preview.directory)) return { ...preview, reuse }
        } catch {
          recentUnavailable = true
        }
      }
      return preview
    },
    terminal(path: ProjectPath, mode?: Access) {
      return exclusive(() => activate(path, 'terminal', mode))
    },
    async uploadAttachment(name: string | undefined, grant: unknown, input: unknown, locale?: Locale) {
      const item = checked(name, grant)
      if (item.project) checkProject(item.project.path)
      item.writes++
      try {
        return item.app.attachments.create(input, locale)
      } finally {
        item.writes--
      }
    },
    async attachment(name: string | undefined, _grant: unknown, id: string) {
      const item = get(name)
      if (item.project) checkProject(item.project.path)
      return item.app.attachments.content(id)
    },
    change(name: string | undefined, grant: unknown, input: unknown) {
      return exclusive(async () => {
        const item = checked(name, grant)
        requireThat(item.project, 'invalid_workspace')
        const { access } = parse(z.strictObject({ access: z.enum(['read', 'write']), confirmed }), input)
        return activate(item.project.path, 'web', access)
      })
    },
    remove(name: string | undefined, grant: unknown, input: unknown) {
      return exclusive(async () => {
        const item = checked(name, grant)
        requireThat(host && !host.single, 'invalid_workspace')
        parse(z.strictObject({ confirmed }), input)
        try {
          await detach(item)
        } finally {
          persist()
          notify()
        }
        return { ok: true }
      })
    },
    forget(input: unknown) {
      const { directory } = parse(z.strictObject({ confirmed, directory: directoryName }), input)
      return exclusive(async () => {
        requireThat(host?.recent, 'invalid_workspace')
        requireThat(
          ![...entries.values()].some((item) => item.root === directory),
          'stale_project_preview',
        )
        host.recent.update(directory, 'forget')
        failedRevocations.delete(directory)
        notify()
        return { ok: true }
      })
    },
    async request(
      name: string | undefined,
      grant: unknown,
      method: string,
      url: URL,
      input: unknown,
      locale?: Locale,
    ) {
      if (url.pathname.startsWith('/v1/global/')) {
        requireThat(home && !closed && name === undefined && grant === globalGrant, 'stale_grant')
        const path = url.pathname.replace('/v1/global/', '/v1/')
        if (path === '/v1/plugins' && method === 'GET') return home.plugins.view()
        if (path === '/v1/plugins' && method === 'POST') return home.plugins.change(input)
        if (path === '/v1/mcp' && method === 'GET') return home.mcp.view()
        if (path === '/v1/mcp' && method === 'POST') return home.mcp.change(input)
        if (path === '/v1/mcp/preview' && method === 'POST') return home.mcp.preview(input)
        if (path === '/v1/mcp/export' && method === 'POST') return home.mcp.export(input)
        return settingsRequest(home.settings, method, path, input)
      }
      const write = method !== 'GET'
      const review = /^\/v1\/approvals\/([0-9a-f]{64})$/.exec(url.pathname)?.[1]
      const mcp = url.pathname === '/v1/mcp'
      const plugins = url.pathname === '/v1/plugins' || url.pathname.startsWith('/v1/plugins/')
      const item =
        write || review || mcp || plugins || grant !== undefined ? checked(name, grant) : get(name)
      if (item.project) checkProject(item.project.path)
      if (write) item.writes++
      try {
        if (plugins) return await pluginRequest(item.app.plugins, method, url.pathname, input)
        if (mcp && method === 'GET') return item.app.mcp.view()
        if (mcp && method === 'POST') return await item.app.mcp.change(input)
        if (method === 'POST' && url.pathname === '/v1/mcp/preview') return item.app.mcp.preview(input)
        if (method === 'POST' && url.pathname === '/v1/mcp/export') return item.app.mcp.export(input)
        if (method === 'POST' && url.pathname === '/v1/mcp/oauth') return await item.app.mcp.oauth(input)
        if (method === 'POST' && url.pathname === '/v1/mcp/content')
          return await item.app.mcp.content(input)
        if (method === 'POST' && url.pathname === '/v1/mcp/cancel') return item.app.mcp.cancel(input)
        if (method === 'GET' && review) {
          const pending = pendingApprovals(item).find(({ id }) => fingerprint(id) === review)
          requireThat(pending, 'stale_approval')
          return pending
        }
        if (method === 'POST' && url.pathname === '/v1/approvals') {
          const { id, allow } = parse(z.strictObject({ confirmed, id: key, allow: z.boolean() }), input)
          if (item.app.mcp.approvals.list().some((pending) => pending.id === id))
            item.app.mcp.approvals.decide(id, allow)
          else {
            requireThat(item.project, 'stale_approval')
            item.project.approvals.decide(id, allow)
          }
          return { ok: true }
        }
        return await item.api.handle(method, url, input, locale)
      } finally {
        if (write) item.writes--
      }
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    async close() {
      closed = true
      listeners.clear()
      await tail
      const done = await Promise.allSettled([...entries.values()].map(detach))
      home?.close()
      const failed = done.find((x) => x.status === 'rejected')
      if (failed) throw failed.reason
    },
  }
}
