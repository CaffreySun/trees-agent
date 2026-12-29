import { type ChildProcessByStdio, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { JSONRPCMessage } from '@modelcontextprotocol/client'
import { requireThat, TreesError } from '../core/ledger.ts'
import { mcpCwd, mcpEnvKey, mcpNpx, mcpNpxPackage, mcpRecord } from '../policy/mcp.ts'
import type { McpStdioOptions } from './mcp-runtime.ts'
import { decode, encode, invalid, McpTransport, maxMessageBytes } from './mcp-transport.ts'
import { readRegular } from './regular-file.ts'

const windows = process.platform === 'win32'
const failed = 'mcp_connection_failed'

export const isMcpNpx = mcpNpx

function outside(root: string, path: string) {
  const part = relative(root, path)
  return isAbsolute(part) || /^\.\.([\\/]|$)/.test(part)
}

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

function executable(command: string, env: NodeJS.ProcessEnv, cwd: string) {
  if (command === 'node' || (windows && /^node(?:\.exe)?$/i.test(command))) return process.execPath
  const absolute = isAbsolute(command)
  requireThat(
    !isMcpNpx(command) && (absolute ? mcpCwd(command) : /^[\w][\w.+-]*$/.test(command)),
    failed,
  )
  if (windows) requireThat(!/\.(cmd|bat|ps1|vbs|js|com)$/i.test(command), failed)
  const filename = windows && !/\.exe$/i.test(command) ? command + '.exe' : command
  const paths = (env.PATH ?? '').split(delimiter)
  for (const file of absolute ? [filename] : paths.map((path) => join(path, filename))) {
    try {
      accessSync(file, constants.X_OK)
      const path = realpathSync(file)
      if (
        !absolute &&
        (!outside(realpathSync(cwd), path) || !outside(realpathSync(process.cwd()), path))
      )
        continue
      if (statSync(path).isFile()) return file
    } catch {
      // Search the next absolute PATH entry.
    }
  }
  throw new TreesError(failed)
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

function packageEntry(temp: string, name: string) {
  const root = realpathSync(join(temp, 'node_modules', name))
  requireThat(!outside(temp, root), failed)
  const manifest: unknown = JSON.parse(
    readRegular(join(root, 'package.json'), 1024 * 1024).toString('utf8'),
  )
  requireThat(mcpRecord(manifest) && manifest.name === name, failed)
  let bin = manifest.bin
  if (mcpRecord(bin)) {
    const entries = Object.values(bin)
    bin = new Set(entries).size === 1 ? entries[0] : bin[name.slice(name.lastIndexOf('/') + 1)]
  }
  requireThat(typeof bin === 'string' && !isAbsolute(bin), failed)
  const target = join(root, bin)
  requireThat(!outside(root, target), failed)
  const file = realpathSync(target)
  requireThat(!outside(root, file) && statSync(file).isFile(), failed)
  return file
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
  options: McpStdioOptions,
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
  const { env = {}, cwd } = options
  requireThat(
    cwd === undefined || (mcpCwd(cwd) && isAbsolute(cwd) && statSync(cwd).isDirectory()),
    failed,
  )
  requireThat(mcpRecord(env), failed)
  const keys = Object.keys(env)
  requireThat(
    keys.length <= 32 && new Set(keys.map((k) => k.toLowerCase())).size === keys.length,
    failed,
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
    )
  }
  return { env, cwd }
}

export class StdioTransport extends McpTransport {
  private command: string
  private args: string[]
  private options: McpStdioOptions
  private temp?: string
  private entry?: string
  private child?: ChildProcessByStdio<Writable, Readable, null>
  private pending = new Map<string | number, string>()
  private chunks: Buffer[] = []
  private length = 0
  private decoder = new TextDecoder('utf-8', { fatal: true })

  constructor(command: string, args: string[], options: McpStdioOptions = {}) {
    super()
    this.command = command
    this.args = [...args]
    this.options = { ...options, ...(options.env && { env: { ...options.env } }) }
  }

  static async prepare(command: string, args: string[], options: McpStdioOptions, source: AbortSignal) {
    const transport = new StdioTransport(command, args, options)
    const signal = AbortSignal.any([source, AbortSignal.timeout(120_000)])
    try {
      signal.throwIfAborted()
      if (!isMcpNpx(command)) return transport
      const pkg = mcpNpxPackage(transport.args)
      requireThat(pkg, failed)
      runtime(transport.options)
      options.verify?.()
      transport.temp = realpathSync(mkdtempSync(join(tmpdir(), 'trees-mcp-')))
      await preparePackage(command, pkg.spec, transport.temp, signal, transport.options)
      signal.throwIfAborted()
      options.verify?.()
      transport.entry = packageEntry(transport.temp, pkg.name)
      transport.args = pkg.args
      return transport
    } catch (error) {
      await transport.close()
      if (signal.aborted)
        throw new TreesError(signal.reason?.name === 'TimeoutError' ? 'mcp_timeout' : 'mcp_cancelled')
      throw error instanceof TreesError ? error : new TreesError(failed)
    }
  }

  // The SDK distinguishes stdio from HTTP for silent legacy probe timeouts.
  get pid() {
    return this.child?.pid
  }
  get stderr() {
    return this.child?.stderr
  }

  async start() {
    requireThat(!this.closing && !this.child, failed)
    try {
      const options = runtime(this.options)
      this.temp ??= realpathSync(mkdtempSync(join(tmpdir(), 'trees-mcp-')))
      const cwd = options.cwd ?? this.temp
      const env = environment(this.temp, cwd)
      const file = this.entry ? process.execPath : executable(this.command, env, cwd)
      const args = this.entry ? ['--', this.entry, ...this.args] : this.args
      this.options.verify?.()
      const child = spawn(file, args, {
        cwd,
        env: { ...env, ...options.env },
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      })
      this.child = child
      child.on('error', () => this.lost(failed))
      child.on('exit', () => this.lost())
      child.stdin.on('error', () => this.lost())
      child.stdout.on('error', () => this.lost())
      child.stdout.on('end', () => this.lost(this.length ? invalid : 'mcp_disconnected'))
      child.stdout.on('data', (chunk: Buffer) => {
        try {
          this.receive(chunk)
        } catch {
          this.lost(invalid)
        }
      })
      await once(child, 'spawn')
    } catch (error) {
      await this.close()
      throw error instanceof TreesError ? error : new TreesError(failed)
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
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit').catch(() => {})
        const terminate = setTimeout(() => child.kill(), 200)
        const kill = setTimeout(() => child.kill('SIGKILL'), 600)
        await exited
        clearTimeout(terminate)
        clearTimeout(kill)
      }
    }
    if (this.temp) await rm(this.temp, { recursive: true, force: true, maxRetries: 2 })
  }
}

export const prepareMcpStdio = StdioTransport.prepare
