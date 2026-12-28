import { type ChildProcessByStdio, spawn } from 'node:child_process'
import { once } from 'node:events'
import { accessSync, constants, mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, relative } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { JSONRPCMessage } from '@modelcontextprotocol/client'
import { requireThat, TreesError } from '../core/ledger.ts'
import { decode, encode, invalid, McpTransport, maxMessageBytes } from './mcp-transport.ts'

const windows = process.platform === 'win32'
const failed = 'mcp_connection_failed'

function executable(command: string) {
  // npm prepends the project's node_modules/.bin. Never search it or the host cwd.
  const paths = (process.env.PATH ?? '').split(delimiter).filter((path) => {
    if (!isAbsolute(path) || /(^|[\\/])node_modules([\\/]|$)/i.test(path)) return false
    const fromCwd = relative(process.cwd(), path)
    return isAbsolute(fromCwd) || /^\.\.([\\/]|$)/.test(fromCwd)
  })
  const env: NodeJS.ProcessEnv = { PATH: paths.join(delimiter) }
  for (const key of ['SystemRoot', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const absolute = isAbsolute(command)
  requireThat(command && (absolute || !/[\\/:]/.test(command)), failed)
  if (windows) requireThat(!/\.(cmd|bat|ps1|vbs|js|com)$/i.test(command), failed)
  const filename = windows && !/\.exe$/i.test(command) ? command + '.exe' : command
  for (const file of absolute ? [filename] : paths.map((path) => join(path, filename))) {
    try {
      accessSync(file, constants.X_OK)
      return { file, env }
    } catch {
      // Search the next absolute PATH entry.
    }
  }
  throw new TreesError(failed)
}

export class StdioTransport extends McpTransport {
  private command: string
  private args: string[]
  private cwd?: string
  private child?: ChildProcessByStdio<Writable, Readable, null>
  private pending = new Map<string | number, string>()
  private chunks: Buffer[] = []
  private length = 0
  private decoder = new TextDecoder('utf-8', { fatal: true })

  constructor(command: string, args: string[]) {
    super()
    this.command = command
    this.args = args
  }

  // The SDK distinguishes stdio from HTTP for silent legacy probe timeouts.
  get pid() {
    return this.child?.pid
  }
  get stderr() {
    return this.child?.stderr
  }

  async start() {
    requireThat(!this.closing, failed)
    const { file, env } = executable(this.command)
    this.cwd = mkdtempSync(join(tmpdir(), 'trees-mcp-'))
    env.TEMP = env.TMP = env.TMPDIR = this.cwd
    if (windows) {
      // libuv fills absent profile and logon variables from the parent on Windows.
      env.USERPROFILE = this.cwd
      for (const key of ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'USERDOMAIN', 'USERNAME']) env[key] = ''
    }
    const child = spawn(file, this.args, {
      cwd: this.cwd,
      env,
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
    if (this.cwd) await rm(this.cwd, { recursive: true, force: true, maxRetries: 2 })
  }
}
