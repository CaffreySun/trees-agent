import { isUtf8 } from 'node:buffer'
import {
  type BigIntStats,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Turn } from '../core/index.ts'
import { fingerprint, requireThat } from '../core/ledger.ts'
import type { RuntimeTool, ToolDeclaration } from '../core/runtime-tool.ts'
import { checkRevision, maxFileBytes, permitsPath } from '../policy/files.ts'
import type { ApproveCommand } from '../policy/project-access.ts'
import { digest, readRegular, writeRegular } from './regular-file.ts'
import { runBash } from './workspace-bash.ts'
import { applyEdits, readPage } from './workspace-text.ts'

export function projectIdentity(root: string, file: BigIntStats) {
  return fingerprint([root, String(file.dev), String(file.ino), String(file.birthtimeNs)])
}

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
export function canonicalPath(target: string) {
  // Match the workspace root even when Windows returns an 8.3 name for a parent.
  if (existsSync(target)) return realpathSync.native(target)
  let parent = dirname(target)
  while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent)
  return resolve(realpathSync.native(parent), relative(parent, target))
}
// A git worktree of the same repository is part of the authorized repository:
// agents create worktrees for separate branches, and the shell already reaches
// them. `.git` there is a file pointing at the shared common git directory.
function gitCommonDirectory(entry: string) {
  try {
    const stat = lstatSync(entry, { throwIfNoEntry: false })
    if (!stat) return undefined
    let dir: string
    if (stat.isDirectory()) dir = entry
    else if (stat.isFile()) {
      const match = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(entry, 'utf8'))
      if (!match) return undefined
      dir = resolve(dirname(entry), match[1])
    } else return undefined
    const common = join(dir, 'commondir')
    if (lstatSync(common, { throwIfNoEntry: false })?.isFile()) {
      const target = readFileSync(common, 'utf8').trim()
      if (target) dir = resolve(dir, target)
    }
    return realpathSync.native(dir)
  } catch {
    return undefined
  }
}
export function checkedPath(root: string, path: string) {
  requireThat(typeof path === 'string' && !path.includes('\0'), 'invalid_path')
  const target = resolve(root, path)
  requireThat(inside(root, target), 'outside_workspace')
  const canonical = canonicalPath(target)
  requireThat(inside(root, canonical), 'outside_workspace')
  return canonical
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
  let readOnly = !!options.readOnly
  let allowShell = !readOnly && options.allowShell
  let approveCommand = options.approveCommand
  function setAccess(next: { readOnly: boolean; allowShell: boolean; approveCommand?: ApproveCommand }) {
    readOnly = next.readOnly
    allowShell = !readOnly && next.allowShell
    approveCommand = next.approveCommand
  }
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
  function worktreeRoot(path: string) {
    const repository = gitCommonDirectory(join(root, '.git'))
    if (!repository) return undefined
    let entry: ReturnType<typeof lstatSync> | undefined
    try {
      entry = lstatSync(path, { throwIfNoEntry: false })
    } catch {
      // The path crosses a file component; it cannot name a directory itself.
    }
    let current = entry?.isDirectory() ? path : dirname(path)
    while (true) {
      if (gitCommonDirectory(join(current, '.git')) === repository) return realpathSync.native(current)
      const parent = dirname(current)
      if (parent === current) return undefined
      current = parent
    }
  }
  function reportedPath(path: string) {
    return inside(root, path) ? relative(root, path) : path
  }
  function allowedPath(requested: string, write = false, worktrees = true) {
    checkRoot()
    requireThat(typeof requested === 'string' && !requested.includes('\0'), 'invalid_path')
    const target = resolve(root, requested)
    const path = canonicalPath(target)
    if (!inside(root, path)) {
      // File tools accept sibling git worktrees of the same repository. The
      // workspace stays the project root; the shell already reaches them.
      const worktree = worktrees ? worktreeRoot(path) : undefined
      requireThat(worktree && inside(worktree, path), 'outside_workspace')
    }
    for (const checked of [target, path]) requireThat(permitsPath(checked, write), 'protected_path')
    const file = lstatSync(path, { throwIfNoEntry: false })
    requireThat(!file || file.isDirectory() || file.nlink === 1, 'linked_file')
    return path
  }
  function browse(parent = '.') {
    checkRoot()
    const folder = allowedPath(parent, false, false)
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
  // The model, capacity estimate and actual bindings share these declarations.
  type ToolName = 'read' | 'bash' | 'edit' | 'write'
  const filePath = { type: 'string', description: 'Path to the project file.' }
  const definitions: (ToolDeclaration & { name: ToolName })[] = [
    {
      name: 'read',
      description:
        'Read a project text file. For long files, use offset (first line is 1) and limit in lines. Use a listed skill:// URI to read a skill.',
      parameters: {
        type: 'object',
        required: ['path'],
        properties: {
          path: { type: 'string', description: 'Project file path or listed skill:// URI.' },
          offset: { type: 'integer', minimum: 1, description: 'First line to read.' },
          limit: { type: 'integer', minimum: 1, description: 'Number of lines to read.' },
        },
      },
    },
    {
      name: 'bash',
      description:
        'Run an authorized command in a fresh shell in the project directory. Specify timeout in seconds. Returns the exit code and combined output up to the storage limit. The rest is not saved. Ask the user to clarify ambiguous branch requests before running any command.',
      parameters: {
        type: 'object',
        required: ['command'],
        properties: {
          command: { type: 'string', description: 'Complete Bash command to run.' },
          timeout: {
            type: 'number',
            description: 'Seconds before cancellation (default 120, maximum 1800).',
          },
        },
      },
    },
    {
      name: 'edit',
      description:
        'Edit a file after reading it on this branch. Each edits[].oldText must match exactly once in the original file. Replacements must not overlap. Read again if the file has changed or a match fails.',
      parameters: {
        type: 'object',
        required: ['path', 'edits'],
        properties: {
          path: filePath,
          edits: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['oldText', 'newText'],
              properties: {
                oldText: { type: 'string', description: 'Exact, unique text to replace.' },
                newText: { type: 'string', description: 'Replacement text.' },
              },
            },
          },
        },
      },
    },
    {
      name: 'write',
      description:
        'Create or overwrite a project file, making parent directories as needed. Overwriting a file reads no prior version; if you read it earlier on this branch, the version must still match. For a file too long for one response, write only the first part and add the rest with append: true after reading an existing file on this branch; each call has its own output budget. Use the requested language for the content.',
      parameters: {
        type: 'object',
        required: ['path', 'content'],
        properties: {
          path: filePath,
          content: { type: 'string', description: 'Text to write.' },
          append: {
            type: 'boolean',
            description:
              'Add content to the end of an existing UTF-8 text file that was read on this branch instead of replacing it. The file version must still match that read.',
          },
        },
      },
    },
  ]
  const enabled = (tool: { name: string }) =>
    tool.name === 'read' ||
    (!readOnly && (tool.name === 'bash' ? allowShell : ['write', 'edit'].includes(tool.name)))
  function forBranch(branch: string, sessionId?: string, checkTool?: Turn['checkTool']) {
    const scope = JSON.stringify([sessionId, branch])
    const seen = versions.get(scope) ?? new Map<string, string>()
    versions.set(scope, seen)
    const bindings = definitions.map(
      (template): RuntimeTool => ({
        ...template,
        deferredCheck: true,
        label: template.name,
        async execute(id, input, signal, progress) {
          signal?.throwIfAborted()
          checkRoot()
          const { name } = template
          const args = structuredClone(input)
          const inspect = async () => {
            signal?.throwIfAborted()
            checkRoot()
            if (checkTool) await checkTool(id, args)
            signal?.throwIfAborted()
            checkRoot()
          }
          if (name === 'bash') {
            requireThat(allowShell, 'shell_disabled')
            const { command, timeout } = args
            requireThat(
              typeof command === 'string' && command.trim() && !command.includes('\0'),
              'invalid_command',
            )
            requireThat(
              timeout === undefined ||
                (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0),
              'invalid_timeout',
            )
            authorize({ kind: 'bash', branch, command })
            const approve = approveCommand
            if (approve) {
              const approved = await approve({ sessionId, branch, command }, signal)
              requireThat(approved === true, 'effect_denied')
            }
            await inspect()
            return runBash(root, command, {
              timeout,
              signal,
              progress,
              commandSearchPath: options.commandSearchPath,
              maxOutputBytes: options.maxOutputBytes,
            })
          }

          requireThat(name === 'read' || !readOnly, 'read_only')
          requireThat(typeof args.path === 'string' && args.path.trim(), 'invalid_path')
          const { path: requested, offset, limit, append, edits } = args
          requireThat(append === undefined || typeof append === 'boolean', 'invalid_request')
          if (name === 'read' && requested.startsWith('skill://') && options.readSkill) {
            await inspect()
            return readPage(options.readSkill(requested.slice(8)), offset, limit)
          }

          const path = allowedPath(requested, name !== 'read')
          return serialized(path, async () => {
            function checkPath() {
              signal?.throwIfAborted()
              requireThat(allowedPath(requested, name !== 'read') === path, 'outside_workspace')
            }
            checkPath()
            const before = version(path)
            function currentFile() {
              const contents = readRegular(path)
              requireThat(digest(contents) === before, 'file_changed')
              return contents
            }
            if (name === 'read') {
              await inspect()
              checkPath()
              // Only a fresh read can acknowledge an external deletion.
              if (before === null) seen.delete(path)
              const page = readPage(currentFile().toString('utf8'), offset, limit)
              if (before !== null) seen.set(path, before)
              return page
            }

            function checkWrite(needsRead: boolean) {
              checkPath()
              const current = version(path)
              const source = seen.get(path)
              if (needsRead) requireThat(source !== undefined, 'read_before_edit', requested)
              checkRevision({
                // Overwriting a file that was not read on this branch is allowed;
                // the content seen when the call starts is still protected. A file
                // that was read on this branch must keep that exact version.
                source: source ?? before ?? undefined,
                before,
                current,
                links: current ? lstatSync(path).nlink : 0,
                path: requested,
              })
            }
            const needsRead = name === 'edit' || (name === 'write' && append === true)
            checkWrite(needsRead)
            function readExisting() {
              requireThat(before, 'read_before_edit')
              const contents = currentFile()
              requireThat(isUtf8(contents), 'unsupported_file', 'edit and append require UTF-8 text')
              return contents.toString('utf8')
            }
            let content: string
            if (name === 'edit') content = applyEdits(readExisting(), edits)
            else {
              requireThat(typeof args.content === 'string', 'invalid_request')
              content = append ? readExisting() + args.content : args.content
            }
            requireThat(Buffer.byteLength(content, 'utf8') <= maxFileBytes, 'unsupported_file')
            authorize({ kind: name, path: reportedPath(path), content, branch })
            await inspect()
            // Defer directory creation until the host approves the complete file.
            checkWrite(needsRead)
            if (before === null) {
              mkdirSync(dirname(path), { recursive: true })
              checkWrite(needsRead)
            }
            writeRegular(path, content, before)
            const after = version(path)
            requireThat(after && after === digest(content), 'file_changed')
            seen.set(path, after)
            return {
              content: [
                {
                  type: 'text' as const,
                  text: (name === 'write' ? '已写入 ' : '已编辑 ') + reportedPath(path),
                },
              ],
              details: {},
            }
          })
        },
      }),
    )
    return Object.fromEntries(bindings.map((tool) => [tool.name, tool])) as Record<ToolName, RuntimeTool>
  }
  return {
    root,
    identity: projectIdentity(root, identity),
    checkRoot,
    browse,
    allowedPath,
    setAccess,
    forBranch,
    enabled,
    get toolSchemas() {
      return definitions.filter(enabled)
    },
  }
}
