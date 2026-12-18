import { lstatSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { fingerprint, id, requireThat, TreesError } from '../core/ledger.ts'
import { permitsPath } from '../policy/files.ts'
import { type Access, approvalQueue } from '../policy/project-access.ts'
import { checkDataSeparation } from '../sdk/configuration.ts'
import type { createWorkspaceOpener } from '../sdk/index.ts'
import { readRegular } from '../sdk/regular-file.ts'

export const directoryName = z
  .string()
  .min(1)
  .max(4096)
  .refine((path) => isAbsolute(path) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path))
export const projectSchema = z.strictObject({
  directory: directoryName,
  identity: z.string().length(64),
})
export type ProjectPath = z.infer<typeof projectSchema>

// Resolve the path the user will confirm. A later open must still name that directory.
export function projectPath(path: string): ProjectPath {
  requireThat(directoryName.safeParse(path).success, 'invalid_workspace')
  try {
    const directory = realpathSync.native(path)
    requireThat(directoryName.safeParse(directory).success, 'invalid_workspace')
    requireThat(permitsPath(path) && permitsPath(directory), 'protected_path')
    const file = statSync(directory, { bigint: true })
    requireThat(file.isDirectory(), 'invalid_workspace')
    return {
      directory,
      identity: fingerprint([directory, String(file.dev), String(file.ino), String(file.birthtimeNs)]),
    }
  } catch (error) {
    if (error instanceof TreesError) throw error
    throw new TreesError('missing_workspace')
  }
}
export function checkProject(target: ProjectPath) {
  const now = projectPath(target.directory)
  requireThat(
    now.directory === target.directory && now.identity === target.identity,
    'workspace_changed',
  )
}

const savedTrust = projectSchema.extend({ decision: z.uuidv4() })
const recentEntries = z.array(z.union([directoryName, savedTrust])).max(20)
type Recent = z.infer<typeof recentEntries>[number]
const rootOf = (item: Recent) => (typeof item === 'string' ? item : item.directory)

function replaceFile(path: string, content: string, check: () => void) {
  const temp = path + '.' + id()
  writeFileSync(temp, content + '\n', { mode: 0o600, flag: 'wx', flush: true })
  try {
    check()
    renameSync(temp, path)
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}

export function recentProjects(data: string, check: () => void) {
  const path = join(data, 'recent.json')
  const epoch = id()
  function read() {
    check()
    const file = lstatSync(path, { throwIfNoEntry: false })
    if (!file) return []
    try {
      const content = readRegular(path, 512 * 1024)
      const entries = recentEntries.parse(JSON.parse(content.toString('utf8')))
      if (entries.some((item) => typeof item !== 'string'))
        requireThat(file.uid === process.getuid?.() && !(file.mode & 0o077), 'invalid_recent')
      return entries
    } catch {
      throw new TreesError('invalid_recent')
    }
  }
  function reuse(target: ProjectPath, requested = target.directory) {
    const entries = read()
    // A recent path that now redirects to a different project needs fresh review.
    if (requested !== target.directory && entries.some((item) => rootOf(item) === requested)) return
    const saved = entries.find((item) => rootOf(item) === target.directory)
    if (saved && typeof saved !== 'string' && saved.identity === target.identity)
      return fingerprint([epoch, saved])
  }
  function update(root: string, action: 'remember' | 'once' | 'touch' | 'forget', identity?: string) {
    const entries = read()
    const next = entries.filter((item) => rootOf(item) !== root)
    if (action === 'remember') {
      requireThat(identity, 'invalid_workspace')
      next.unshift({ directory: root, identity, decision: id() })
    } else if (action === 'touch') {
      next.unshift(entries.find((item) => rootOf(item) === root) ?? root)
    } else if (action === 'once') next.unshift(root)
    replaceFile(path, JSON.stringify(next.slice(0, 20)), check)
  }
  return { list: () => read().map(rootOf), update, reuse }
}
// The workbench describes membership, never authorization. Even a saved
// 'trusted' entry needs a separate, still valid decision in recent.json.
const savedProject = projectSchema.extend({ access: z.enum(['read', 'locked', 'trusted']) })
const locationId = z.union([z.uuidv4(), z.literal('')])
export const locationSchema = z.strictObject({ session: locationId, branch: locationId })
const workbenchSchema = z.strictObject({
  projects: z.array(savedProject),
  location: locationSchema.extend({ workspace: z.string().regex(/^[0-9a-f]{32}$/) }).optional(),
})
export type Workbench = z.infer<typeof workbenchSchema>
export function workbenchState(data: string, check: () => void, previous?: Workbench) {
  const path = join(data, 'workbench.json')
  const limit = 4 * 1024 * 1024
  function verify() {
    check()
    const file = lstatSync(path, { throwIfNoEntry: false })
    if (file)
      requireThat(
        file.isFile() && file.nlink === 1 && file.uid === process.getuid?.() && !(file.mode & 0o077),
        'invalid_workbench',
      )
    return file
  }
  return {
    read(): Workbench {
      if (!verify()) return previous ?? { projects: [] }
      return workbenchSchema.parse(JSON.parse(readRegular(path, limit).toString('utf8')))
    },
    save(state: Workbench) {
      verify()
      const content = JSON.stringify(workbenchSchema.parse(state))
      requireThat(Buffer.byteLength(content) < limit, 'storage_full')
      replaceFile(path, content, verify)
    },
  }
}
export function restoredAccess(access: Access) {
  return access === 'trusted' || access === 'locked' ? access : 'read'
}

export async function managedProjects(
  open: ReturnType<typeof createWorkspaceOpener>,
  target: ProjectPath | undefined,
  access: Access | undefined,
  options: {
    single?: boolean
    recent?: ReturnType<typeof recentProjects>
    workbench?: ReturnType<typeof workbenchState>
    locations?: { home: string; data: string; verify: () => void }
  } = {},
) {
  const { locations } = options
  const workbench = options.single ? undefined : options.workbench
  let saved: Workbench = { projects: [] }
  let unavailable = false
  if (workbench) {
    try {
      saved = workbench.read()
    } catch {
      unavailable = true
    }
  }
  function restoreMode(entry: Workbench['projects'][number]): Access {
    if (entry.access !== 'trusted') return entry.access
    try {
      if (options.recent?.reuse(entry)) return 'trusted'
    } catch {
      // The desktop separately reports unreadable recent records.
    }
    return 'read'
  }
  // A plain CLI path selects an existing project. An explicit access flag
  // overrides that project's remembered mode before any tools are created.
  const matching =
    target &&
    !access &&
    saved.projects.find(
      (item) => item.directory === target.directory && item.identity === target.identity,
    )
  function inspect(input: string) {
    locations?.verify()
    const path =
      locations && (input === '~' || input.startsWith('~/'))
        ? join(locations.home, input.slice(2))
        : input
    const preview = projectPath(path)
    if (locations) checkDataSeparation(preview.directory, locations.data)
    return preview
  }
  async function create(path: ProjectPath, mode: Access) {
    locations?.verify()
    checkProject(path)
    let notify = () => {}
    const approvals = approvalQueue(() => notify())
    const app = await open(path.directory, {
      readOnly: mode === 'read' || mode === 'locked',
      allowShell: mode === 'trusted' || mode === 'shell',
      approveCommand: mode === 'shell' ? approvals.ask : undefined,
    })
    try {
      checkProject(path)
      const view = await app.workspace()
      requireThat(view.root === path.directory, 'workspace_changed')
      return {
        app,
        approvals,
        path,
        access: mode,
        grant: id(),
        view,
        listen(fn: () => void) {
          notify = fn
        },
      }
    } catch (error) {
      approvals.close()
      await app.close()
      throw error
    }
  }
  return {
    ...options,
    workbench,
    saved,
    unavailable,
    restoreMode,
    restoredInitial: !!matching,
    inspect,
    create,
    openSettings: open.settings,
    initial: target
      ? await create(target, matching ? restoreMode(matching) : (access ?? 'read'))
      : undefined,
  }
}
export type ProjectHost = Awaited<ReturnType<typeof managedProjects>>
