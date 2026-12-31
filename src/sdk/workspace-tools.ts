import { isUtf8 } from 'node:buffer'
import {
  type BigIntStats,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Turn } from '../core/index.ts'
import { fingerprint, requireThat } from '../core/ledger.ts'
import type { RuntimeTool, ToolDeclaration } from '../core/runtime-tool.ts'
import { checkRevision, maxFileBytes } from '../policy/files.ts'
import type { ApproveCommand } from '../policy/project-access.ts'
import { digest, digestRegular, readRegular, readRegularStream, writeRegular } from './regular-file.ts'
import { runBash } from './workspace-bash.ts'
import { applyEdits, pageReader, readPage } from './workspace-text.ts'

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
export function canonicalPath(target: string, depth = 0) {
  // Match the workspace root even when Windows returns an 8.3 name for a parent.
  if (existsSync(target)) return realpathSync.native(target)
  if (depth < 40) {
    const file = lstatSync(target, { throwIfNoEntry: false })
    if (file?.isSymbolicLink()) {
      try {
        return canonicalPath(resolve(dirname(target), readlinkSync(target)), depth + 1)
      } catch {
        // Fall through to the nearest existing ancestor for an unreadable link.
      }
    }
  }
  let parent = dirname(target)
  while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent)
  return resolve(realpathSync.native(parent), relative(parent, target))
}
function version(path: string, limit = maxFileBytes) {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file) return null
  requireThat(file.isFile() && file.size <= limit, 'unsupported_file')
  return digestRegular(path, limit, undefined, true)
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
  function reportedPath(path: string) {
    return inside(root, path) ? relative(root, path) : path
  }
  function allowedPath(requested: string) {
    checkRoot()
    requireThat(typeof requested === 'string' && !requested.includes('\0'), 'invalid_path')
    return canonicalPath(resolve(root, requested))
  }
  function browse(parent = '.') {
    checkRoot()
    const folder = allowedPath(parent)
    const entries: { name: string; path: string; directory: boolean }[] = []
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      let info: ReturnType<typeof statSync> | undefined
      try {
        info = statSync(full, { throwIfNoEntry: false })
      } catch {
        // A broken or looping link is not listed.
      }
      if (!info || (!info.isDirectory() && !info.isFile())) continue
      entries.push({
        name: entry.name,
        path: reportedPath(full),
        directory: info.isDirectory(),
      })
    }
    return entries.sort(
      (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh'),
    )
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
        'Create or overwrite a project file, making parent directories as needed. Read an existing file on this branch before overwriting it. For a file too long for one response, write only the first part and add the rest with append: true; each call has its own output budget. Use the requested language for the content.',
      parameters: {
        type: 'object',
        required: ['path', 'content'],
        properties: {
          path: filePath,
          content: { type: 'string', description: 'Text to write.' },
          append: {
            type: 'boolean',
            description:
              'Add content to the end of an existing UTF-8 text file that was read on this branch instead of replacing it.',
          },
        },
      },
    },
  ]
  const enabled = (tool: { name: string }) =>
    tool.name === 'read' ||
    (!readOnly && (tool.name === 'bash' ? allowShell : ['write', 'edit'].includes(tool.name)))
  const toolSchemas = definitions.filter(enabled)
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
            if (options.approveCommand) {
              const approved = await options.approveCommand({ sessionId, branch, command }, signal)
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

          const path = allowedPath(requested)
          return serialized(path, async () => {
            function checkPath() {
              signal?.throwIfAborted()
              requireThat(allowedPath(requested) === path, 'file_changed')
            }
            checkPath()
            const before = version(path, name === 'read' ? Infinity : maxFileBytes)
            function currentFile() {
              const contents = readRegular(path, maxFileBytes, undefined, true)
              requireThat(digest(contents) === before, 'file_changed')
              return contents
            }
            if (name === 'read') {
              await inspect()
              checkPath()
              // Only a fresh read can acknowledge an external deletion.
              let file = lstatSync(path, { throwIfNoEntry: false })
              if (!file) {
                seen.delete(path)
                file = lstatSync(path)
              }
              requireThat(file.isFile(), 'unsupported_file')
              let page: ReturnType<typeof readPage>
              if (file.size > maxFileBytes) {
                const reader = pageReader(offset, limit)
                const current = readRegularStream(
                  path,
                  Infinity,
                  (text) => reader.push(text),
                  undefined,
                  true,
                )
                requireThat(current === before, 'file_changed')
                page = reader.end()
              } else {
                page = readPage(currentFile().toString('utf8'), offset, limit)
              }
              if (before !== null) seen.set(path, before)
              return page
            }

            function checkWrite() {
              checkPath()
              const current = version(path)
              checkRevision({
                source: seen.get(path),
                before,
                current,
                path: requested,
              })
            }
            checkWrite()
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
            checkWrite()
            if (before === null) {
              mkdirSync(dirname(path), { recursive: true })
              checkWrite()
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
    forBranch,
    enabled,
    toolSchemas,
  }
}
