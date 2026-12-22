import { isUtf8 } from 'node:buffer'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { createCodingTools, createLocalBashOperations } from '@earendil-works/pi-coding-agent'
import { requireThat } from '../core/ledger.ts'
import { checkRevision, maxFileBytes, permitsPath, uniqueEdits } from '../policy/files.ts'
import type { ApproveCommand } from '../policy/project-access.ts'
import { digest, readRegular, writeRegular } from './regular-file.ts'

const locks = new Map<string, Promise<void>>()
async function serialized<T>(path: string, work: () => Promise<T>) {
  const previous = locks.get(path) ?? Promise.resolve()
  const next = previous.then(work)
  const tail = next.then(
    () => {},
    () => {},
  )
  locks.set(path, tail)
  try {
    return await next
  } finally {
    if (locks.get(path) === tail) locks.delete(path)
  }
}
export function inside(root: string, target: string) {
  const diff = relative(root, target)
  return diff !== '..' && !diff.startsWith('..' + sep) && !isAbsolute(diff)
}
export function checkedPath(root: string, path: string) {
  requireThat(typeof path === 'string' && !path.includes('\0'), 'invalid_path')
  const target = resolve(root, path)
  requireThat(inside(root, target), 'outside_workspace')
  let current = root
  for (const part of relative(root, target).split(sep).filter(Boolean)) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (!stat) break
    if (stat.isSymbolicLink()) {
      const actual = realpathSync(current)
      requireThat(inside(root, actual), 'outside_workspace')
      current = actual
    }
  }
  if (existsSync(target)) {
    const canonical = realpathSync(target)
    requireThat(inside(root, canonical), 'outside_workspace')
    return canonical
  }
  let parent = dirname(target)
  while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent)
  const actual = resolve(realpathSync(parent), relative(parent, target))
  requireThat(inside(root, actual), 'outside_workspace')
  return actual
}
function version(path: string) {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file) return null
  requireThat(file.nlink === 1, 'linked_file')
  requireThat(file.isFile() && file.size <= maxFileBytes, 'unsupported_file')
  return digest(readRegular(path))
}
export type WorkspaceEffect =
  | { branch: string; kind: 'bash'; command: string }
  | { branch: string; kind: 'write' | 'edit'; path: string; content: string }
interface Permissions {
  lifetime?: AbortSignal
  commandSearchPath?: string
  approveCommand?: ApproveCommand
  allowEffect?: (effect: WorkspaceEffect) => boolean
  allowShell: boolean
  readOnly?: boolean
  maxOutputBytes?: number
  readSkill?: (key: string) => string
}
export function workspaceTools(directory: string, options: Permissions) {
  const root = realpathSync.native(directory)
  const readOnly = !!options.readOnly
  const allowShell = !readOnly && options.allowShell
  function authorize(effect: WorkspaceEffect) {
    requireThat(!options.allowEffect || options.allowEffect(effect) === true, 'effect_denied')
  }
  const identity = statSync(root, { bigint: true })
  const versions = new Map<string, Map<string, string>>()
  function checkRoot() {
    requireThat(!options.lifetime?.aborted, 'closed')
    const actual = statSync(root, { bigint: true, throwIfNoEntry: false })
    requireThat(
      actual &&
        identity.ino === actual.ino &&
        identity.dev === actual.dev &&
        identity.birthtimeNs === actual.birthtimeNs &&
        realpathSync.native(directory) === root,
      'workspace_changed',
    )
  }
  function allowedPath(requested: string, write = false) {
    checkRoot()
    const path = checkedPath(root, requested)
    for (const target of [resolve(root, requested), path]) {
      requireThat(permitsPath(target, write), 'protected_path')
    }
    const file = lstatSync(path, { throwIfNoEntry: false })
    requireThat(!file || file.isDirectory() || file.nlink === 1, 'linked_file')
    return path
  }
  function browse(parent = '.') {
    checkRoot()
    const folder = allowedPath(parent)
    return readdirSync(folder, { withFileTypes: true })
      .filter(
        (x) =>
          permitsPath(join(folder, x.name)) &&
          (x.isDirectory() ||
            (x.isFile() && lstatSync(join(folder, x.name), { throwIfNoEntry: false })?.nlink === 1)),
      )
      .map((x) => ({
        name: x.name,
        path: relative(root, join(folder, x.name)),
        directory: x.isDirectory(),
      }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh'))
  }
  // Use the same descriptions for budgeting and execution. Trees controls
  // which results survive a tool call and which file revisions can be edited.
  const descriptions = new Map([
    [
      'read',
      'Read a project text file. For long files, use offset (first line is 1) and limit in lines. Use a listed skill:// URI to read a skill.',
    ],
    [
      'write',
      'Create or overwrite a project file, making parent directories as needed. Read an existing file on this branch before overwriting it. Use the requested language for the content.',
    ],
    [
      'edit',
      'Edit a file after reading it on this branch. Each edits[].oldText must match exactly once in the original file. Replacements must not overlap.',
    ],
    [
      'bash',
      'Run an authorized command in a fresh shell in the project directory. Specify timeout in seconds. Returns the exit code and combined output up to the storage limit. The rest is not saved. Ask the user to clarify ambiguous branch requests before running any command.',
    ],
  ])
  const definitions = createCodingTools(root).map((tool) => ({
    ...tool,
    description: descriptions.get(tool.name) ?? tool.description,
  }))
  const enabled = (tool: { name: string }) =>
    tool.name === 'read' ||
    (!readOnly && (tool.name === 'bash' ? allowShell : ['write', 'edit'].includes(tool.name)))
  const toolSchemas = definitions.filter(enabled).map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }))
  function forBranch(branch: string, sessionId?: string) {
    const scope = JSON.stringify([sessionId, branch])
    const seen = versions.get(scope) ?? new Map<string, string>()
    versions.set(scope, seen)
    const bindings = definitions.map(
      (template): AgentTool => ({
        name: template.name,
        label: template.label,
        description: template.description,
        parameters: template.parameters,
        async execute(id, input, signal, progress) {
          signal?.throwIfAborted()
          checkRoot()
          const name = template.name
          if (name === 'bash') {
            requireThat(allowShell, 'shell_disabled')
            const { command, timeout } = input as { command: string; timeout?: number }
            requireThat(typeof command === 'string' && command.trim(), 'invalid_command')
            requireThat(
              timeout === undefined || (Number.isFinite(timeout) && timeout > 0),
              'invalid_timeout',
            )
            authorize({ kind: 'bash', branch, command })
            if (options.approveCommand) {
              const approved = await options.approveCommand({ sessionId, branch, command }, signal)
              requireThat(approved === true, 'effect_denied')
            }
            signal?.throwIfAborted()
            checkRoot()
            const shell = createLocalBashOperations({ shellPath: '/bin/bash' })
            const max = options.maxOutputBytes ?? 2 * 1024 * 1024
            const chunks: Buffer[] = []
            let size = 0,
              truncated = false,
              last = 0
            const { exitCode } = await shell.exec(command, root, {
              signal,
              timeout: Math.min(timeout ?? 120, 1800),
              env: {
                PATH: options.commandSearchPath ?? process.env.PATH,
                LANG: process.env.LANG ?? 'en_US.UTF-8',
                HOME: process.env.HOME,
                TMPDIR: process.env.TMPDIR,
              },
              onData(data) {
                const piece = data.subarray(0, Math.max(0, max - size))
                if (piece.length) {
                  chunks.push(piece)
                  size += piece.length
                }
                if (data.length > piece.length) truncated = true
                if (progress && Date.now() - last > 200) {
                  last = Date.now()
                  progress({
                    content: [{ type: 'text', text: piece.subarray(-512).toString() }],
                    details: { bytes: size },
                  })
                }
              },
            })
            const body = Buffer.concat(chunks).toString()
            const status =
              (truncated ? '\n[超出保存上限，剩余输出未保存]' : '') + '\n[退出码 ' + exitCode + ']'
            return {
              content: [{ type: 'text' as const, text: body + status }],
              details: { truncated, exitCode },
              isError: exitCode !== 0,
            }
          }
          requireThat(name === 'read' || !readOnly, 'read_only')
          const args = input as { path: string; edits?: { oldText: string; newText: string }[] }
          requireThat(typeof args.path === 'string' && args.path.trim(), 'invalid_path')
          if (name === 'read' && args.path.startsWith('skill://') && options.readSkill)
            return {
              content: [{ type: 'text' as const, text: options.readSkill(args.path.slice(8)) }],
              details: {},
            }
          const path = allowedPath(args.path, name !== 'read')
          return serialized(path, async () => {
            signal?.throwIfAborted()
            checkRoot()
            requireThat(allowedPath(args.path, name !== 'read') === path, 'outside_workspace')
            const before = version(path)
            // Only a fresh read can acknowledge an external deletion. A later
            // create must still find the path empty and open it exclusively.
            if (name === 'read' && before === null) seen.delete(path)
            function checkWrite() {
              signal?.throwIfAborted()
              checkRoot()
              requireThat(allowedPath(args.path, true) === path, 'outside_workspace')
              const current = version(path)
              checkRevision({
                source: seen.get(path),
                before,
                current,
                links: current ? lstatSync(path).nlink : 0,
                path: args.path,
              })
            }
            if (name !== 'read') {
              checkWrite()
              if (name === 'edit') {
                requireThat(before, 'read_before_edit')
                const contents = readRegular(path)
                requireThat(isUtf8(contents), 'unsupported_file', 'edit requires UTF-8 text')
                uniqueEdits(contents.toString('utf8'), args.edits)
              }
            }
            let expected = before
            const writeFile = async (target: string, content: string) => {
              checkWrite()
              requireThat(target === path, 'outside_workspace')
              requireThat(Buffer.byteLength(content, 'utf8') <= maxFileBytes, 'unsupported_file')
              requireThat(name === 'edit' || name === 'write', 'unknown_tool')
              authorize({ kind: name, path: relative(root, path), content, branch })
              // Defer directory creation until the host approves the complete file.
              checkWrite()
              if (name === 'write' && !before) {
                mkdirSync(dirname(path), { recursive: true })
                checkWrite()
              }
              expected = digest(content)
              writeRegular(path, content, before)
            }
            const access = async (target: string) => {
              checkRoot()
              requireThat(target === path && allowedPath(args.path) === path, 'outside_workspace')
            }
            const readFile = async (target: string) => {
              await access(target)
              const contents = readRegular(path)
              requireThat(digest(contents) === before, 'file_changed')
              return contents
            }
            const tools = createCodingTools(root, {
              read: { operations: { access, readFile } },
              edit: { operations: { access, readFile, writeFile } },
              write: {
                operations: {
                  writeFile,
                  async mkdir(dir) {
                    checkWrite()
                    requireThat(dir === dirname(path), 'outside_workspace')
                  },
                },
              },
            })
            const tool = tools.find((t) => t.name === name) as AgentTool | undefined
            requireThat(tool, 'unknown_tool')
            const result = await tool.execute(id, { ...args, path }, signal, progress)
            const after = version(path)
            requireThat(after && after === expected, 'file_changed')
            seen.set(path, after)
            if (name === 'write' || name === 'edit')
              return {
                ...result,
                content: [
                  {
                    type: 'text' as const,
                    text: (name === 'write' ? '已写入 ' : '已编辑 ') + relative(root, path),
                  },
                ],
              }
            return result
          })
        },
      }),
    )
    return Object.fromEntries(bindings.map((t) => [t.name, t])) as Record<
      'read' | 'edit' | 'write' | 'bash',
      AgentTool
    >
  }
  return { root, checkRoot, browse, allowedPath, forBranch, enabled, toolSchemas }
}
