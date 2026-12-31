import { fork } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { fingerprint, requireThat, TreesError } from '../core/ledger.ts'
import { createWorkspaceOpener, type Profile } from '../sdk/index.ts'
import { commandEnvironment } from '../sdk/workspace-bash.ts'
import { browserLogins } from './browser-logins.ts'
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
import { macFolderPicker } from './folder-picker.ts'
import { serve } from './http.ts'
import { type ActiveLanguage, terminalLanguage } from './language.ts'
import { managedProjects, recentProjects, workbenchState } from './projects.ts'

export type Credentials = { connections: Profile[]; keys: [string, string][] }
type Bootstrap = { data: string; open: Launch; credentials: Credentials }
export const installation = () => fingerprint(fileURLToPath(import.meta.url))
export function profileSignature({ connections, keys }: Credentials) {
  if (connections.length || keys.length)
    // `provider` is a display name that follows the interface language. Leave it
    // out so the same model setup isn’t reported as changed from another terminal.
    return fingerprint([
      connections.map(({ provider: _, ...profile }) => profile),
      [...keys].sort(([a], [b]) => a.localeCompare(b)),
    ])
}

// Only workspace commands get user tools. Keep missing directories in the
// search order so the next shell can find a tool installed after startup.
function sharedSearchPath(home?: string) {
  const directories = [
    dirname(process.execPath),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  if (home) directories.push(join(home, '.local/bin'), join(home, '.cargo/bin'), join(home, 'go/bin'))
  // An empty or relative PATH component would search inside the current project.
  return [...new Set(directories)]
    .filter((dir) => isAbsolute(dir) && !dir.includes(delimiter))
    .join(delimiter)
}

export async function startService(
  { data, open, credentials }: Bootstrap,
  mode: 'shared' | 'single' | 'trusted',
  verify: () => void,
) {
  const single = mode !== 'shared'
  const keys = new Map(credentials.keys)
  // Text the program generates while working follows the latest browser
  // request; before the first request, the terminal decides.
  const language: ActiveLanguage = { current: terminalLanguage(data) }
  const start = createWorkspaceOpener({
    dataDir: data,
    trusted: true,
    plugins: 'workbench',
    commandSearchPath: single ? undefined : sharedSearchPath(homedir()),
    parallelism: open.parallelism,
    maxCalls: open.maxCalls,
    locale: () => language.current,
    credentials: async (ref) => keys.get(ref),
    connections: credentials.connections,
  })
  const target = open.kind === 'open' ? open : undefined
  const access = mode === 'trusted' ? 'trusted' : target?.access
  const projects = await managedProjects(start, target?.target, access, {
    single,
    recent: single ? undefined : recentProjects(data, verify),
    workbench: single ? undefined : workbenchState(data, verify),
    locations: { home: homedir(), data, verify },
  })
  try {
    const server = await serve(projects.initial?.app, {
      port: open.port,
      serviceVersion: open.version,
      logins: single ? undefined : browserLogins(join(data, 'run'), verify),
      webRoot: fileURLToPath(new URL('../public/', import.meta.url)),
      projects,
      chooseDirectory: process.platform === 'darwin' ? macFolderPicker : undefined,
      language,
    })
    return { server, initial: projects.initial }
  } catch (error) {
    await projects.initial?.app.close()
    throw error
  }
}
async function host({ data, open, credentials }: Bootstrap) {
  const dir = localDirectory(data, open)
  requireThat(dir, 'unsafe_control_directory')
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
    const running = await startService({ data, open, credentials }, 'shared', dir.verify)
    server = running.server
    const service = server
    const port = Number(new URL(service.origin).port)
    async function handle(command: Operation): Promise<Result> {
      dir?.verify()
      if (command.kind === 'stop' || command.kind === 'upgrade') {
        if (command.kind === 'upgrade') {
          requireThat(
            !shutdown && process.pid === command.pid && command.installation === installation(),
            'service_changed',
          )
          await service.prepareUpgrade()
        }
        try {
          await stop()
        } catch (error) {
          setImmediate(finish)
          throw error
        }
        return command.kind === 'upgrade'
          ? { kind: 'stopped', parallelism: open.parallelism, maxCalls: open.maxCalls }
          : { kind: 'stopped' }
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
          (!command.maxCalls || command.maxCalls === open.maxCalls),
        'service_options_changed',
      )
      if (command.kind === 'workbench') {
        const switched = command.reuse ? await service.activate() : 'missing'
        return {
          kind: 'workbench',
          switched,
          url: switched === 'switched' ? undefined : service.issue(),
        }
      }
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
    if (!running.initial)
      return { kind: 'workbench', switched: 'missing', url: service.openUrl } as const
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
      if (response.kind !== 'error') process.kill(process.pid, 'SIGTERM')
      return
    }
    process.send(response, (error) => {
      if (process.connected) process.disconnect()
      if (error && response.kind !== 'error') process.kill(process.pid, 'SIGTERM')
    })
  })
}
function spawnService(config: Bootstrap) {
  return new Promise<Result>((resolve, reject) => {
    // Commands inherit the user's regular environment from the first terminal.
    // Keep the shared search path instead of that terminal's custom PATH so a
    // project tool is not selected for every project on the service.
    const env = commandEnvironment(['PATH'])
    env.PATH = sharedSearchPath()
    const child = fork(fileURLToPath(import.meta.url), ['--internal-service'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      detached: true,
      execArgv: [],
      env,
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
  const launch = command.kind === 'open' || command.kind === 'workbench' ? command : undefined
  const dir = localDirectory(data, launch)
  if (!dir) return
  const answer = await callControl(command)
  if (answer || !launch) return answer
  requireThat(credentials, 'invalid_command')
  // Two first launches can race. Only the SQLite owner removes a stale socket.
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = await spawnService({ data: dir.data, open: launch, credentials })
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
