import { type ChildProcessByStdio, spawn } from 'node:child_process'
import { once } from 'node:events'
import { accessSync, constants, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { JSONRPCMessage } from '@modelcontextprotocol/client'
import { requireThat, TreesError } from '../core/ledger.ts'
import { mcpCwd, mcpEnvKey, mcpNpx, mcpRecord } from '../policy/mcp.ts'
import type { McpStdioOptions } from './mcp-runtime.ts'
import {
  clipDetail,
  decode,
  encode,
  failureDetail,
  invalid,
  joinDetail,
  McpTransport,
  maxMessageBytes,
} from './mcp-transport.ts'

const windows = process.platform === 'win32'
const failed = 'mcp_connection_failed'
const windowsExecutableExtensions = ['.com', '.exe', '.bat', '.cmd']

export const isMcpNpx = mcpNpx

function outside(root: string, path: string) {
  const part = relative(root, path)
  return isAbsolute(part) || /^\.\.([\\/]|$)/.test(part)
}

function envValue(env: NodeJS.ProcessEnv, name: string) {
  if (windows) {
    for (const [key, value] of Object.entries(env)) {
      if (key.toUpperCase() === name.toUpperCase()) return value
    }
    return undefined
  }
  return env[name]
}

function isDirectory(path: string) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

// Package preparation for trusted plugin installation. MCP stdio servers run
// the user's configured command directly and no longer use this installer.
function environment(temp: string, cwd: string) {
  // npm prepends the project's node_modules/.bin. Skip aliases into either
  // working directory too. A configured cwd never becomes a search path.
  const roots = [realpathSync(process.cwd()), realpathSync(cwd)]
  const paths = new Set([dirname(process.execPath)])
  for (const path of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(path) || /(^|[\\/])node_modules([\\/]|$)/i.test(path)) continue
    try {
      const dir = realpathSync(path)
      if (/(^|[\\/])node_modules([\\/]|$)/i.test(dir) || dir.includes(delimiter)) continue
      if (roots.every((root) => outside(root, dir))) paths.add(dir)
    } catch {
      // Missing directories are not command candidates.
    }
  }
  const env: NodeJS.ProcessEnv = {
    PATH: [...paths].join(delimiter),
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
  }
  for (const key of ['SystemRoot', 'LANG']) if (process.env[key]) env[key] = process.env[key]
  if (windows) {
    // libuv fills absent profile and logon variables from the parent. Edge
    // also needs real, distinct local and roaming data folders to start.
    env.USERPROFILE = temp
    env.LOCALAPPDATA = join(temp, 'AppData', 'Local')
    env.APPDATA = join(temp, 'AppData', 'Roaming')
    mkdirSync(env.LOCALAPPDATA, { recursive: true })
    mkdirSync(env.APPDATA, { recursive: true })
    for (const key of ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'USERDOMAIN', 'USERNAME']) env[key] = ''
  }
  return env
}

function windowsExtensions(env: NodeJS.ProcessEnv) {
  const raw = envValue(env, 'PATHEXT') ?? ''
  const configured = raw
    .split(';')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => windowsExecutableExtensions.includes(item))
  return [...new Set([...configured, ...windowsExecutableExtensions])]
}

function resolveExecutable(command: string, env: NodeJS.ProcessEnv, cwd: string) {
  if (command === 'node' || (windows && /^node(?:\.exe)?$/i.test(command)))
    return { file: process.execPath, batch: false }
  const hasSeparator = /[\\/]/.test(command)
  const base = hasSeparator ? (isAbsolute(command) ? command : resolve(cwd, command)) : undefined
  function available(file: string) {
    try {
      const info = statSync(file)
      if (!info.isFile()) return false
      accessSync(file, windows ? constants.F_OK : constants.X_OK)
      return true
    } catch {
      return false
    }
  }
  function found(file: string) {
    if (!available(file)) return undefined
    return { file, batch: windows && /\.(?:cmd|bat)$/i.test(file) }
  }
  if (!windows) {
    if (base !== undefined) {
      const result = found(base)
      requireThat(result, failed, `Command not found or not executable: ${command}`)
      return result
    }
    const search = envValue(env, 'PATH')
    requireThat(search !== undefined, failed, `PATH is not set; cannot find command: ${command}`)
    for (const entry of search.split(delimiter)) {
      const dir = entry ? resolve(cwd, entry) : cwd
      const result = found(join(dir, command))
      if (result) return result
    }
    throw new TreesError(failed, `Command not found: ${command}`)
  }
  const extensions = windowsExtensions(env)
  function names(value: string) {
    if (/\.(?:ps1|vbs|js|mjs|cjs|ts|sh|bash|py)$/i.test(value))
      throw new TreesError(failed, `Unsupported command type: ${value}`)
    if (/\.(?:exe|com|cmd|bat)$/i.test(value)) return [value]
    return extensions.map((extension) => value + extension)
  }
  if (base !== undefined) {
    for (const name of names(base)) {
      const result = found(name)
      if (result) return result
    }
    throw new TreesError(failed, `Command not found: ${command}`)
  }
  const search = envValue(env, 'PATH')
  requireThat(search !== undefined, failed, `PATH is not set; cannot find command: ${command}`)
  for (const entry of search.split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1') || cwd
    for (const name of names(command)) {
      const result = found(join(dir, name))
      if (result) return result
    }
  }
  throw new TreesError(failed, `Command not found: ${command}`)
}

function escapeBatchPercent(value: string) {
  return value.replaceAll('%', '%%cd:~,%')
}

// Quote an argument for cmd.exe and batch files. Double quotes are doubled so
// both cmd parsing passes keep the value intact; line breaks are rejected.
function quoteBatchArgument(value: string) {
  let out = '"'
  let backslashes = 0
  for (const char of value) {
    if (char === '\\') {
      backslashes++
      continue
    }
    if (char === '"') out += '\\'.repeat(backslashes * 2) + '""'
    else out += '\\'.repeat(backslashes) + char
    backslashes = 0
  }
  return out + '\\'.repeat(backslashes * 2) + '"'
}

function batchLine(file: string, args: string[]) {
  requireThat(
    !/[\r\n]/.test(file) && args.every((arg) => !/[\r\n]/.test(arg)),
    failed,
    'Line breaks cannot be passed to Windows batch commands',
  )
  const command = '"' + escapeBatchPercent(file) + '"'
  const parts = args.map((arg) => escapeBatchPercent(quoteBatchArgument(arg)))
  return [command, ...parts].join(' ')
}

function commandLaunch(command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) {
  const resolved = resolveExecutable(command, env, cwd)
  const file = windows ? normalize(resolved.file) : resolved.file
  if (!resolved.batch) return { file, args, verbatim: false }
  const shell = envValue(env, 'ComSpec') || 'cmd.exe'
  return {
    file: shell,
    args: ['/d', '/e:on', '/v:off', '/s', '/c', `"${batchLine(file, args)}"`],
    verbatim: true,
  }
}

// Commands inherit the user's full environment. Definition variables are
// layered on top; Windows names are replaced case-insensitively.
function inheritedEnvironment(overrides: Record<string, string> | undefined) {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
  if (!overrides) return env
  for (const [key, value] of Object.entries(overrides)) {
    if (windows) {
      for (const existing of Object.keys(env)) {
        if (existing.toUpperCase() === key.toUpperCase()) delete env[existing]
      }
    }
    env[key] = value
  }
  return env
}

function processDetail(base: string, stderr?: string) {
  return joinDetail(base, stderr ? 'stderr: ' + stderr : undefined)
}

class StderrTail {
  private chunks: Buffer[] = []
  private size = 0
  push(chunk: Buffer) {
    if (!chunk.length) return
    this.chunks.push(chunk)
    this.size += chunk.length
    const limit = 8192
    while (this.size > limit && this.chunks.length) {
      const first = this.chunks[0]
      const excess = this.size - limit
      if (first.length <= excess) {
        this.chunks.shift()
        this.size -= first.length
      } else {
        this.chunks[0] = first.subarray(excess)
        this.size -= excess
      }
    }
  }
  text() {
    if (!this.size) return ''
    return clipDetail(new TextDecoder('utf-8').decode(Buffer.concat(this.chunks, this.size)), 1800)
  }
}

// Resolve npm relative to this Node installation, never via a project shim,
// npm_execpath or a .cmd script. Support Windows, npm's Unix layout and Debian.
function npmCli(command: string) {
  const bin = dirname(realpathSync(process.execPath))
  if (isAbsolute(command)) {
    const expected = join(bin, windows ? 'npx.cmd' : 'npx')
    requireThat(realpathSync(command) === realpathSync(expected), failed)
  } else requireThat(/^npx(?:\.cmd)?$/i.test(command), failed)
  const locations = windows
    ? ['node_modules']
    : ['../lib/node_modules', '../share/nodejs', '../libexec/lib/node_modules']
  for (const path of locations) {
    const npm = join(bin, path, 'npm', 'bin', 'npm-cli.js')
    if (statSync(npm, { throwIfNoEntry: false })?.isFile()) return npm
  }
  throw new TreesError(failed)
}

// The SDK alone supplies this private child of its verified data directory.
// Never reuse node_modules, executable files or npm configuration from it.
async function downloadCache(path: string, cwd: string | undefined, signal: AbortSignal) {
  requireThat(
    isAbsolute(path) && dirname(path) !== path && realpathSync(dirname(path)) === dirname(path),
    failed,
  )
  if (cwd) {
    const root = realpathSync(cwd)
    requireThat(outside(root, path) && outside(path, root), failed)
  }
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const root = lstatSync(path)
  requireThat(root.isDirectory() && !root.isSymbolicLink() && realpathSync(path) === path, failed)
  if (!windows) requireThat(root.uid === process.getuid?.() && (root.mode & 0o022) === 0, failed)
  // Reject links below the root as well. Keep cancellation responsive when
  // npm has cached a large number of packages.
  const pending = [path]
  for (const dir of pending) {
    signal.throwIfAborted()
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      requireThat(!entry.isSymbolicLink(), failed)
      if (entry.isDirectory()) pending.push(join(dir, entry.name))
    }
  }
  const current = lstatSync(path)
  requireThat(
    current.dev === root.dev && current.ino === root.ino && realpathSync(path) === path,
    failed,
  )
  return path
}

export async function preparePackage(
  command: string,
  spec: string,
  dir: string,
  signal: AbortSignal,
  options: Pick<McpStdioOptions, 'cwd' | 'verify'> & { npmCache?: string },
) {
  // npx-cli delegates to npm exec, which constructs a shell command and tries
  // local bins first. Use npm only to install; pass server arguments to Node.
  const env = environment(dir, dir)
  env.PATH = dirname(process.execPath)
  env.HOME = dir
  const args = [
    npmCli(command),
    'install',
    '--prefix',
    dir,
    '--cache',
    options.npmCache === undefined
      ? join(dir, 'cache')
      : await downloadCache(options.npmCache, options.cwd, signal),
    '--logs-dir',
    join(dir, 'logs'),
    ...(/@\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(spec) ? ['--prefer-offline'] : []),
    '--userconfig',
    join(dir, 'user.npmrc'),
    '--globalconfig',
    join(dir, 'global.npmrc'),
    '--registry=https://registry.npmjs.org/',
    '--ignore-scripts',
    '--no-bin-links',
    '--no-audit',
    '--no-fund',
    '--no-update-notifier',
    '--no-save',
    '--',
    spec,
  ]
  signal.throwIfAborted()
  options.verify?.()
  signal.throwIfAborted()
  const child = spawn(process.execPath, args, {
    cwd: dir,
    env,
    windowsHide: true,
    shell: false,
    stdio: 'ignore',
  })
  const stop = () => {
    child.kill('SIGKILL')
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const [code] = await once(child, 'close')
    signal.throwIfAborted()
    requireThat(code === 0, failed)
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

function runtime(options: McpStdioOptions) {
  const { env, cwd } = options
  requireThat(
    cwd === undefined || (mcpCwd(cwd) && isDirectory(cwd)),
    failed,
    cwd === undefined ? undefined : `Invalid working directory: ${cwd}`,
  )
  requireThat(
    options.root === undefined || (isAbsolute(options.root) && isDirectory(options.root)),
    failed,
    options.root === undefined ? undefined : `Invalid project directory: ${options.root}`,
  )
  if (env !== undefined) {
    requireThat(mcpRecord(env), failed, 'Invalid environment variables')
    const keys = Object.keys(env)
    requireThat(
      keys.length <= 32 && new Set(keys.map((k) => k.toLowerCase())).size === keys.length,
      failed,
      'Invalid environment variables',
    )
    for (const key of keys) {
      const value = env[key]
      requireThat(
        mcpEnvKey(key) &&
          typeof value === 'string' &&
          value.length <= 8192 &&
          !value.includes('\0') &&
          value.isWellFormed(),
        failed,
        `Invalid environment variable: ${key}`,
      )
    }
  }
  return { env, cwd, root: options.root }
}

export class StdioTransport extends McpTransport {
  private command: string
  private args: string[]
  private options: McpStdioOptions
  private child?: ChildProcessByStdio<Writable, Readable, Readable>
  private pending = new Map<string | number, string>()
  private chunks: Buffer[] = []
  private length = 0
  private decoder = new TextDecoder('utf-8', { fatal: true })
  private stderrTail?: StderrTail
  private ending = false
  private exitDetail?: string

  constructor(command: string, args: string[], options: McpStdioOptions = {}) {
    super()
    this.command = command
    this.args = [...args]
    this.options = { ...options, ...(options.env && { env: { ...options.env } }) }
  }

  // The SDK distinguishes stdio from HTTP for silent legacy probe timeouts.
  get pid() {
    return this.child?.pid
  }
  get stderr() {
    return this.child?.stderr
  }

  private finishLoss(base: string) {
    if (this.ending) return
    this.ending = true
    // Let already-buffered stderr chunks and the exit code arrive before fixing the failure detail.
    setTimeout(() => {
      this.lost('mcp_disconnected', processDetail(this.exitDetail ?? base, this.stderrTail?.text()))
    }, 20)
  }

  async start() {
    requireThat(!this.closing && !this.child, failed)
    try {
      const options = runtime(this.options)
      const cwd = options.cwd ?? options.root ?? process.cwd()
      const env = inheritedEnvironment(options.env)
      const launch = commandLaunch(this.command, this.args, env, cwd)
      this.options.verify?.()
      this.stderrTail = new StderrTail()
      const child = spawn(launch.file, launch.args, {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: launch.verbatim,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      this.child = child
      child.stderr.on('data', (chunk: Buffer) => this.stderrTail?.push(chunk))
      child.stderr.on('error', () => {})
      child.on('error', (error) => this.lost(failed, failureDetail(error)))
      child.on('exit', (code, signal) => {
        this.exitDetail = signal
          ? `Process terminated by ${signal}`
          : `Process exited with code ${code ?? 'unknown'}`
        this.finishLoss(this.exitDetail)
      })
      child.stdin.on('error', (error) => this.lost('mcp_disconnected', failureDetail(error)))
      child.stdout.on('error', (error) => this.lost('mcp_disconnected', failureDetail(error)))
      child.stdout.on('end', () => {
        if (this.length) this.lost(invalid)
        else this.finishLoss('Process output ended')
      })
      child.stdout.on('data', (chunk: Buffer) => {
        try {
          this.receive(chunk)
        } catch {
          this.lost(invalid)
        }
      })
      await once(child, 'spawn')
    } catch (error) {
      const reason = error instanceof TreesError ? error : new TreesError(failed, failureDetail(error))
      await this.close()
      throw reason
    }
  }

  private receive(chunk: Buffer) {
    while (chunk.length && !this.closing) {
      const end = chunk.indexOf(10)
      const part = end < 0 ? chunk : chunk.subarray(0, end)
      this.length += part.length
      requireThat(this.length <= maxMessageBytes, invalid)
      this.chunks.push(part)
      if (end < 0) return
      chunk = chunk.subarray(end + 1)
      const frame = Buffer.concat(this.chunks, this.length)
      this.chunks = []
      this.length = 0
      const message = decode(this.decoder.decode(frame))
      this.options.checkEcho?.(message)
      if ('method' in message) {
        if ('id' in message) this.deliver(message, message.method)
        continue
      }
      // Late replies to cancelled requests must not complete another call.
      if (message.id == null) continue
      const method = this.pending.get(message.id)
      if (!method) continue
      this.pending.delete(message.id)
      this.deliver(message, method)
    }
  }

  async send(message: JSONRPCMessage) {
    const stdin = this.child?.stdin
    requireThat(!this.closing && stdin?.writable, 'mcp_disconnected')
    const body = encode(message)
    requireThat(stdin.writableLength <= 2 * maxMessageBytes, 'mcp_call_failed')
    this.options.verify?.()
    if ('method' in message) {
      if (message.method === 'initialize') this.pending.clear()
      if ('id' in message) this.pending.set(message.id, message.method)
      else if (message.method === 'notifications/cancelled') {
        const id = message.params?.requestId
        if (typeof id === 'number' || typeof id === 'string') this.pending.delete(id)
      }
    }
    stdin.write(body + '\n')
  }

  protected async dispose() {
    this.pending.clear()
    this.chunks = []
    const child = this.child
    if (child) {
      child.stdin.end()
      child.stdout.destroy()
      child.stderr.destroy()
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit').catch(() => {})
        const terminate = setTimeout(() => child.kill(), 200)
        const kill = setTimeout(() => child.kill('SIGKILL'), 600)
        await exited
        clearTimeout(terminate)
        clearTimeout(kill)
      }
    }
  }
}
