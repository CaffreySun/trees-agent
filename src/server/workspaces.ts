import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { fingerprint, requireThat, TreesError } from '../core/ledger.ts'
import { type Access, permission } from '../policy/project-access.ts'
import type { App } from '../sdk/index.ts'
import { inside } from '../sdk/workspace-tools.ts'
import {
  checkProject,
  directoryName,
  type ProjectHost,
  type ProjectPath,
  projectPath,
  projectSchema,
} from './projects.ts'
import { router } from './router.ts'
import { key, parse } from './validate.ts'

export type OpenWorkspace = (directory: string) => Promise<App>
type Project = ProjectHost['initial']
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
const overlap = (a: string, b: string) => inside(a, b) || inside(b, a)
export async function manage(primary: App, open?: OpenWorkspace, host?: ProjectHost) {
  const listeners = new Set<() => void>()
  const entries = new Map<string, Entry>()
  const locked = new Set<string>()
  let closed = false,
    recentUnavailable = false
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
    for (const fn of listeners) fn()
  }
  function remember(root: string) {
    try {
      host?.recent?.update(root, true)
    } catch {
      recentUnavailable = true
    }
  }
  async function attach(app: App, project?: Project) {
    try {
      const { id, root } = project?.view ?? (await app.workspace())
      requireThat(!closed && !entries.has(id), 'closed')
      if (project) {
        project.listen(notify)
        if (project === host?.initial && project.access === 'locked') locked.add(root)
        remember(root)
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
      entries.set(id, item)
      notify()
      return item
    } catch (error) {
      project?.approvals.close()
      await app.close()
      throw error
    }
  }
  await attach(primary, host?.initial)
  function get(name?: string) {
    const item = name ? entries.get(name) : entries.values().next().value
    requireThat(item && !closed, 'missing_workspace')
    requireThat(!item.changing, 'stale_grant')
    return item
  }
  function checked(name: string | undefined, grant: unknown) {
    const entry = get(name)
    if (host)
      requireThat(name && typeof grant === 'string' && entry.project?.grant === grant, 'stale_grant')
    return entry
  }
  async function describe(entry: Entry) {
    const { project } = entry
    if (project) checkProject(project.path)
    return {
      ...(await entry.app.workspace()),
      canOpen: host ? !host.single : !!open,
      access: project?.access,
      grant: project?.grant,
      approvals: project?.approvals.list().map(({ id }) => fingerprint(id)),
    }
  }
  async function detach(entry: Entry) {
    entry.changing = true
    entry.off()
    // Invalidate every tool before settling an approval or awaiting channel shutdown.
    const closing = entry.app.close()
    entry.project?.approvals.close()
    entries.delete(entry.id)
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
    for (const item of entries.values()) {
      if (item !== entry) requireThat(!overlap(root, item.root), 'overlapping_workspace')
    }
    if (entry?.project) checkProject(entry.project.path)
    const protectedRoot = [...locked].some((item) => overlap(item, root))
    const current = entry?.project?.access
    const mode = permission(source, current ?? (protectedRoot ? 'locked' : undefined), requested)
    if ((mode === 'write' || mode === 'shell') && protectedRoot) {
      requireThat(
        source === 'terminal' && ![...locked].some((item) => item !== root && overlap(item, root)),
        'terminal_required',
      )
    }
    if (entry && mode === current) {
      const result = await describe(entry)
      if (requested === 'locked') locked.add(root)
      remember(root)
      return result
    }
    try {
      if (entry) {
        entry.changing = true
        const upgrade = mode === 'shell' || (mode === 'write' && current !== 'shell')
        if (upgrade) {
          requireThat(!entry.writes && !(await entry.app.busy()), 'workspace_busy')
        }
        await detach(entry)
      }
      // Rebuild the tool set. No in-flight turn can gain a new capability.
      const project = await host.create(path, mode)
      const added = await attach(project.app, project)
      if (requested === 'locked') locked.add(root)
      if (mode === 'write' || mode === 'shell') locked.delete(root)
      return await describe(added)
    } finally {
      if (entry) entry.changing = false
      notify()
    }
  }
  async function add(input: unknown) {
    if (host) {
      requireThat(!host.single, 'invalid_workspace')
      const { directory, identity } = parse(projectSchema.extend({ confirmed }), input)
      return exclusive(() => activate({ directory, identity }, 'web'))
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
    return { spaces, unavailable, recent, recentUnavailable, managed: !!host, single: !!host?.single }
  }
  return {
    add,
    get,
    desktop,
    list: async () => (await desktop()).spaces,
    inspect(input: unknown) {
      requireThat(host && !host.single, 'invalid_workspace')
      return projectPath(parse(z.strictObject({ directory: directoryName }), input).directory)
    },
    terminal(path: ProjectPath, mode?: Access) {
      return exclusive(() => activate(path, 'terminal', mode))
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
          notify()
        }
        return { ok: true }
      })
    },
    forget(input: unknown) {
      requireThat(host?.recent, 'invalid_workspace')
      const { directory } = parse(z.strictObject({ confirmed, directory: directoryName }), input)
      host.recent.update(directory, false)
      notify()
      return { ok: true }
    },
    async request(name: string | undefined, grant: unknown, method: string, url: URL, input: unknown) {
      const write = method !== 'GET'
      const review = /^\/v1\/approvals\/([0-9a-f]{64})$/.exec(url.pathname)?.[1]
      const item = write || review ? checked(name, grant) : get(name)
      if (item.project) checkProject(item.project.path)
      if (write) item.writes++
      try {
        if (method === 'GET' && review) {
          const pending = item.project?.approvals.list().find(({ id }) => fingerprint(id) === review)
          requireThat(pending, 'stale_approval')
          return pending
        }
        if (method === 'POST' && url.pathname === '/v1/approvals') {
          requireThat(item.project, 'invalid_workspace')
          const { id, allow } = parse(z.strictObject({ confirmed, id: key, allow: z.boolean() }), input)
          item.project.approvals.decide(id, allow)
          return { ok: true }
        }
        return await item.api.handle(method, url, input)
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
      const failed = done.find((x) => x.status === 'rejected')
      if (failed) throw failed.reason
    },
  }
}
