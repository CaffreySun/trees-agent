import { existsSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { fingerprint, id, requireThat, TreesError } from '../core/ledger.ts'
import { permitsPath } from '../policy/files.ts'
import { type Access, approvalQueue } from '../policy/project-access.ts'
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

export function recentProjects(data: string, check: () => void) {
  const path = join(data, 'recent.json')
  function list() {
    check()
    if (!existsSync(path)) return []
    const content = readRegular(path, 512 * 1024)
    const result = z
      .array(directoryName)
      .max(20)
      .safeParse(JSON.parse(content.toString('utf8')))
    requireThat(result.success, 'invalid_recent')
    return result.data
  }
  function update(root: string, remember: boolean) {
    const next = list().filter((item) => item !== root)
    if (remember) next.unshift(root)
    const temp = path + '.' + id()
    writeFileSync(temp, JSON.stringify(next.slice(0, 20)) + '\n', {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    })
    try {
      check()
      renameSync(temp, path)
    } catch (error) {
      unlinkSync(temp)
      throw error
    }
  }
  return { list, update }
}
export async function managedProjects(
  open: ReturnType<typeof createWorkspaceOpener>,
  target: ProjectPath,
  access: Access,
  options: {
    single?: boolean
    recent?: ReturnType<typeof recentProjects>
  } = {},
) {
  async function create(path: ProjectPath, mode: Access) {
    checkProject(path)
    let notify = () => {}
    const approvals = approvalQueue(() => notify())
    const app = await open(path.directory, {
      readOnly: mode === 'read' || mode === 'locked',
      allowShell: mode === 'shell',
      approveCommand: approvals.ask,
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
  return { ...options, create, initial: await create(target, access) }
}
export type ProjectHost = Awaited<ReturnType<typeof managedProjects>>
