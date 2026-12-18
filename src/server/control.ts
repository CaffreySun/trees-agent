import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs'
import { createConnection, createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { z } from 'zod'
import { requireThat, TreesError } from '../core/ledger.ts'
import { dataDirectory } from '../sdk/configuration.ts'
import { checkDatabases, openDatabase } from '../sqlite/index.ts'
import { directoryName, projectSchema } from './projects.ts'
import { parse } from './validate.ts'

const access = z.enum(['read', 'locked', 'write', 'shell', 'trusted'])
const launchOptions = {
  version: z.string().max(64),
  port: z.number().int().min(0).max(65535).optional(),
  maxCalls: z.number().int().positive().optional(),
  parallelism: z.number().int().positive().optional(),
  profiles: z.string().length(64).optional(),
  reuse: z.boolean(),
}
export const operation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('stop') }),
  z.strictObject({
    kind: z.literal('upgrade'),
    pid: z.number().int().positive(),
    installation: z.string().length(64),
  }),
  z.strictObject({ kind: z.literal('status') }),
  z.strictObject({ kind: z.literal('workbench'), ...launchOptions }),
  z.strictObject({
    kind: z.literal('open'),
    target: projectSchema,
    access: access.exclude(['trusted']).optional(),
    ...launchOptions,
  }),
])
export type Operation = z.infer<typeof operation>
export type Launch = Extract<Operation, { kind: 'open' | 'workbench' }>
const switched = z.enum(['switched', 'busy', 'missing'])
const result = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('error'), code: z.string().regex(/^[a-zA-Z0-9_]+$/) }),
  z.strictObject({
    kind: z.literal('stopped'),
    parallelism: launchOptions.parallelism,
    maxCalls: launchOptions.maxCalls,
  }),
  z.strictObject({
    kind: z.literal('status'),
    pid: z.number().int().positive(),
    version: z.string().max(64),
    port: z.number().int().positive(),
    projects: z.array(z.strictObject({ directory: directoryName, access })),
    unavailable: z.number().int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal('workbench'),
    switched,
    url: z
      .string()
      .regex(/^http:\/\/127\.0\.0\.1:\d{1,5}\/#pair=[\w-]{43}$/)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal('opened'),
    directory: directoryName,
    access,
    switched,
    url: z
      .string()
      .regex(/^http:\/\/127\.0\.0\.1:\d{1,5}\/\?space=[0-9a-f]{32}#pair=[\w-]{43}$/)
      .optional(),
  }),
])
export type Result = z.infer<typeof result>
export function failure(error: unknown): Result {
  const code = (error as { code?: unknown })?.code
  return {
    kind: 'error',
    code: typeof code === 'string' && /^[a-zA-Z0-9_]+$/.test(code) ? code : 'startup_failed',
  }
}

// Only the CLI changes directory, after resolving paths. A short relative socket
// also works below long user home paths on macOS. No tokens or PID files on disk.
const socket = './control.sock'
export function localDirectory(dir: string, launch?: Launch) {
  requireThat(process.platform !== 'win32', 'unsupported_platform')
  if (!launch && !existsSync(dir)) return
  const { data, check } = dataDirectory(
    dir,
    launch?.kind === 'open' ? launch.target.directory : undefined,
  )
  const run = join(data, 'run')
  if (!launch && !existsSync(run)) return
  mkdirSync(run, { recursive: true, mode: 0o700 })
  const initial = lstatSync(run)
  function verify() {
    check()
    const info = lstatSync(run)
    requireThat(
      info.isDirectory() &&
        info.uid === process.getuid?.() &&
        (info.mode & 0o077) === 0 &&
        info.ino === initial.ino &&
        info.dev === initial.dev &&
        realpathSync(run) === run,
      'unsafe_control_directory',
    )
  }
  verify()
  process.chdir(run)
  return { data, run, verify }
}

export function privateSocket() {
  const file = lstatSync(socket, { throwIfNoEntry: false, bigint: true })
  if (file)
    requireThat(
      file.isSocket() && Number(file.uid) === process.getuid?.() && file.nlink === 1n,
      'unsafe_control_socket',
    )
  return file && [file.dev, file.ino, file.birthtimeNs].join('/')
}
export function ownership() {
  checkDatabases('.', ['service.db'])
  const db = openDatabase('service.db')
  try {
    db.exec('BEGIN IMMEDIATE')
    if (privateSocket()) unlinkSync(socket)
    return () => db.close()
  } catch (error) {
    db.close()
    if ((error as { errcode?: number }).errcode === 5) throw new TreesError('starting')
    throw error
  }
}
function receive(link: Socket, timeout: number, limit: number, accept: (input: unknown) => void) {
  let size = 0
  const parts: Buffer[] = []
  link.setTimeout(timeout, () => link.destroy())
  function data(chunk: Buffer) {
    size += chunk.length
    const end = chunk.indexOf(10)
    if (size > limit || (end >= 0 && end !== chunk.length - 1)) {
      link.destroy()
      return
    }
    parts.push(chunk)
    if (end === -1) return
    link.off('data', data)
    link.pause()
    link.setTimeout(0)
    try {
      accept(JSON.parse(Buffer.concat(parts).toString('utf8')))
    } catch {
      link.destroy()
    }
  }
  link.on('data', data)
}
export async function listenControl(
  handle: (command: Operation) => Promise<Result>,
  stopped: () => void,
) {
  const links = new Set<Socket>()
  const control = createServer((link) => {
    links.add(link)
    link.on('error', () => link.destroy())
    link.once('close', () => links.delete(link))
    receive(link, 5000, 65536, (input) => {
      const respond = (answer: Result) => {
        if (answer.kind === 'stopped') {
          if (link.destroyed) {
            stopped()
            return
          }
          link.once('close', stopped)
        }
        link.setTimeout(5000, () => link.destroy())
        link.end(JSON.stringify(answer) + '\n', () => link.destroy())
      }
      Promise.resolve()
        .then(() => handle(parse(operation, input)))
        .catch(failure)
        .then(respond)
    })
  })
  control.maxConnections = 64
  await new Promise<void>((done, reject) => {
    control.once('error', reject)
    control.listen(socket, done)
  })
  chmodSync(socket, 0o600)
  return async () => {
    for (const link of links) link.destroy()
    await new Promise<void>((done) => control.close(() => done()))
  }
}
export async function callControl(
  request: Operation,
  expectedSocket?: string,
): Promise<Result | undefined> {
  if (!privateSocket()) return
  return new Promise((resolve, reject) => {
    const link = createConnection(socket)
    let connected = false
    link.once('connect', () => {
      connected = true
      // A stop approved before a prompt must never reach a replacement listener,
      // even on legacy services without conditional stop.
      if (expectedSocket) {
        try {
          requireThat(privateSocket() === expectedSocket, 'service_changed')
        } catch {
          link.destroy(new TreesError('service_changed'))
          return
        }
      }
      link.write(JSON.stringify(request) + '\n')
    })
    link.once('error', (error) => {
      if (!connected && ['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? ''))
        resolve(undefined)
      else reject(error)
    })
    link.once('close', () => reject(new TreesError('control_failed')))
    receive(link, 30_000, 4 * 1024 * 1024, (input) => {
      resolve(parse(result, input))
      link.destroy()
    })
  })
}
