import { fork } from 'node:child_process'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { fingerprint, requireThat, TreesError } from '../core/ledger.ts'
import { createWorkspaceOpener, type Profile } from '../sdk/index.ts'
import {
  callControl,
  failure,
  type Launch,
  listenControl,
  localDirectory,
  type Operation,
  ownership,
  type Result,
} from './control.ts'
import { serve } from './http.ts'
import { managedProjects, recentProjects } from './projects.ts'

export type Credentials = { connections: Profile[]; keys: [string, string][] }
type Bootstrap = { data: string; open: Launch; credentials: Credentials }
export function profileSignature({ connections, keys }: Credentials) {
  if (connections.length || keys.length)
    return fingerprint([connections, [...keys].sort(([a], [b]) => a.localeCompare(b))])
}
export async function startService(
  { data, open, credentials }: Bootstrap,
  single: boolean,
  verify: () => void,
) {
  const keys = new Map(credentials.keys)
  const start = createWorkspaceOpener({
    dataDir: data,
    trusted: true,
    parallelism: open.parallelism,
    maxCalls: open.maxCalls,
    credentials: async (ref) => keys.get(ref),
    connections: credentials.connections,
  })
  const projects = await managedProjects(start, open.target, open.access ?? 'read', {
    single,
    recent: single ? undefined : recentProjects(data, verify),
  })
  try {
    const server = await serve(projects.initial.app, {
      port: open.port ?? 0,
      webRoot: fileURLToPath(new URL('../public/', import.meta.url)),
      projects,
    })
    return { server, initial: projects.initial }
  } catch (error) {
    await projects.initial.app.close()
    throw error
  }
}
async function host({ data, open, credentials }: Bootstrap) {
  const dir = localDirectory(data, open.target.directory)
  requireThat(dir, 'unsafe_control_directory')
  process.umask(0o077)
  const release = ownership()
  let server: Awaited<ReturnType<typeof serve>> | undefined
  let shutdown: Promise<void> | undefined,
    finished = false
  let endControl: (() => Promise<void>) | undefined
  function stop() {
    shutdown ??= server?.close() ?? Promise.resolve()
    return shutdown
  }
  async function finish() {
    if (finished) return
    finished = true
    try {
      await stop()
    } catch {
      process.exitCode = 1
    } finally {
      await endControl?.()
      release()
    }
  }
  try {
    const running = await startService({ data, open, credentials }, false, dir.verify)
    server = running.server
    const service = server
    const port = Number(new URL(service.origin).port)
    async function handle(command: Operation): Promise<Result> {
      dir?.verify()
      if (command.kind === 'stop') {
        try {
          await stop()
        } catch (error) {
          setImmediate(finish)
          throw error
        }
        return { kind: 'stopped' }
      }
      requireThat(!shutdown, 'stopping')
      if (command.kind === 'status') {
        const { spaces, unavailable } = await service.desktop()
        return {
          kind: 'status',
          pid: process.pid,
          version: open.version,
          port,
          unavailable: unavailable.length,
          projects: spaces.map(({ root, access }) => ({ directory: root, access: access ?? 'read' })),
        }
      }
      requireThat(command.version === open.version, 'service_version_changed')
      requireThat(
        (!command.port || command.port === port) &&
          (!command.profiles || command.profiles === open.profiles) &&
          (!command.parallelism || command.parallelism === (open.parallelism ?? 4)) &&
          (!command.maxCalls || command.maxCalls === (open.maxCalls ?? 64)),
        'service_options_changed',
      )
      const item = await service.terminal(command.target, command.access)
      const switched = command.reuse ? await service.activate(item.id) : 'missing'
      return {
        kind: 'opened',
        directory: item.root,
        access: item.access ?? 'read',
        switched,
        url: switched === 'switched' ? undefined : service.issue(item.id),
      }
    }
    endControl = await listenControl(handle, () => void finish())
    process.once('SIGTERM', () => void finish())
    process.once('SIGINT', () => void finish())
    const { view, access } = running.initial
    return {
      kind: 'opened',
      directory: view.root,
      access,
      switched: 'missing',
      url: service.issue(view.id),
    } as const
  } catch (error) {
    await finish()
    throw error
  }
}
export function worker() {
  requireThat(!!process.send && process.connected, 'invalid_command')
  const timeout = setTimeout(() => process.exit(1), 15_000)
  process.once('message', async (info) => {
    clearTimeout(timeout)
    const response = await host(info as Bootstrap).catch(failure)
    if (!process.send || !process.connected) {
      if (response.kind === 'opened') process.kill(process.pid, 'SIGTERM')
      return
    }
    process.send(response, (error) => {
      if (process.connected) process.disconnect()
      if (error && response.kind === 'opened') process.kill(process.pid, 'SIGTERM')
    })
  })
}
function spawnService(config: Bootstrap) {
  return new Promise<Result>((resolve, reject) => {
    const { HOME, LANG, USER, LC_ALL, TZ } = process.env
    // Never select another project's tool or scratch directory just because
    // its terminal happened to start the shared service first.
    const PATH = [
      ...new Set([
        dirname(process.execPath),
        '/usr/bin',
        '/bin',
        '/usr/sbin',
        '/sbin',
        '/opt/homebrew/bin',
        '/usr/local/bin',
      ]),
    ].join(':')
    const child = fork(fileURLToPath(import.meta.url), ['--internal-service'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      detached: true,
      execArgv: [],
      env: { HOME, LANG, USER, LC_ALL, TZ, PATH },
    })
    const timeout = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new TreesError('startup_timeout'))
    }, 25_000)
    child.once('message', (response) => {
      clearTimeout(timeout)
      child.unref()
      resolve(response as Result)
    })
    child.once('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.once('exit', () => {
      clearTimeout(timeout)
      reject(new TreesError('startup_failed'))
    })
    child.send(config)
  })
}
export async function run(command: Operation, data: string, credentials?: Credentials) {
  const dir = localDirectory(data, command.kind === 'open' ? command.target.directory : undefined)
  if (!dir) return
  const answer = await callControl(command)
  if (answer || command.kind !== 'open') return answer
  requireThat(credentials, 'invalid_command')
  // Two first launches can race. Only the SQLite owner removes a stale socket.
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = await spawnService({ data: dir.data, open: command, credentials })
    if (started.kind !== 'error' || started.code !== 'starting') return started
    for (let tries = 0; tries < 100; tries++) {
      await delay(50)
      dir.verify()
      const ready = await callControl(command)
      if (ready) return ready
    }
  }
  throw new TreesError('startup_timeout')
}
