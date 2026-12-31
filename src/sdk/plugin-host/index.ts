import { realpathSync, statSync } from 'node:fs'
import { fingerprint, id, requireThat, TreesError } from '../../core/ledger.ts'
import type { PluginLibrary, ProjectPlugins } from '../../protocol/plugin-packages.ts'
import { projectIdentity } from '../workspace-tools.ts'
import { discard, discover, type Installed, type Location, materialize } from './packages.ts'
import {
  activeSettings,
  type Binding,
  changePackage,
  commit,
  globalChange,
  library,
  lockProject,
  projectChange,
  readState,
  type State,
  subscribe,
  warning,
} from './settings.ts'

export type PluginInstance = {
  id: string
  version: string
  instance: string
  entry: string
  name: string
  signal: AbortSignal
  commands: boolean
  tools: boolean
  current: () => boolean
}

type Dispose = () => void | Promise<void>
type ProjectOptions = Location & {
  root: string
  workspaceId: string
  identity?: string
  allowed: () => boolean
  busy: () => boolean | Promise<boolean>
  activate: (context: PluginInstance, entry: unknown) => Dispose | Promise<Dispose>
  changed?: () => void
}

export function openPluginLibrary(options: Location & { changed?: () => void; signal?: AbortSignal }) {
  const signal = options.signal ?? new AbortController().signal
  function view(): PluginLibrary {
    signal.throwIfAborted()
    return library(readState(options))
  }
  return {
    view,
    async change(input: unknown): Promise<PluginLibrary> {
      const action = globalChange(input)
      await changePackage(
        options,
        action,
        (state) => {
          signal.throwIfAborted()
          requireThat(action.revision === library(state).revision, 'stale_plugin')
        },
        signal,
      )
      options.changed?.()
      return view()
    },
  }
}

function bounded<T>(task: Promise<T>, milliseconds: number, code: string) {
  let timer: NodeJS.Timeout
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TreesError(code)), milliseconds)
  })
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer))
}

type Running = {
  context: PluginInstance
  grant: string
  controller: AbortController
  activation: Promise<Dispose>
  asset: (path: string) => Buffer
  ready: boolean
}

export function openProjectPlugins(options: ProjectOptions) {
  const { root, workspaceId, data } = options
  const identity = () => projectIdentity(root, statSync(root, { bigint: true }))
  const owner = options.identity ?? identity()
  const shutdown = new AbortController()
  const live = new Map<string, Running>()
  const stopping = new Map<string, Promise<void>>()
  const errors = new Map<string, string>()
  const warnings = new Set<string>()
  let unlock: (() => void) | undefined
  let settings: ReturnType<typeof activeSettings> | undefined
  let interval: NodeJS.Timeout | undefined
  let started: Promise<void> | undefined
  let closing: Promise<void> | undefined
  let changing = false
  function notify() {
    try {
      options.changed?.()
    } catch {
      // A detached observer cannot roll back a committed change or prevent cleanup.
    }
  }

  function verify() {
    requireThat(!shutdown.signal.aborted, 'closed')
    try {
      options.checkData()
      requireThat(realpathSync.native(root) === root && owner === identity(), 'workspace_changed')
    } catch (error) {
      stopAll()
      throw error
    }
  }

  function report(message: string) {
    warnings.add(message)
    try {
      warning(options, owner, message)
    } catch {
      // Keep the warning visible even if data access failed during shutdown.
    }
    notify()
  }

  function releaseReader() {
    if (live.size > 0) return
    clearInterval(interval)
    interval = undefined
    settings?.close()
    settings = undefined
  }

  // Abort is synchronous. The SDK withdraws every registration and stops
  // accepting results on this signal, before any asynchronous cleanup runs.
  function stop(key: string) {
    const running = live.get(key)
    if (!running) return stopping.get(key)
    live.delete(key)
    releaseReader()
    const { context, controller, activation } = running
    controller.abort()
    const cleanup = activation.then(
      (dispose) => dispose(),
      () => {},
    )
    const label = context.name + ' (' + context.id.slice(0, 8) + ')'
    const task = bounded(cleanup, 5000, 'plugin_cleanup_timeout')
      .catch((error) => {
        const code =
          error instanceof TreesError && error.code === 'plugin_cleanup_timeout'
            ? error.code
            : 'plugin_cleanup_failed'
        report(code + ': ' + label)
      })
      .finally(() => {
        try {
          discard(options, context.instance)
        } catch {
          report('plugin_cleanup_failed: ' + label)
        }
        stopping.delete(key)
      })
    stopping.set(key, task)
    notify()
    return task
  }

  function stopAll() {
    for (const key of live.keys()) stop(key)
    return [...stopping.values()]
  }

  function selected(state: State, key: string) {
    return state.bindings.find((row) => row.id === key && row.owner === owner)
  }

  function reconcile(state: State) {
    const tasks: Promise<void>[] = []
    try {
      verify()
      const allowed = options.allowed()
      for (const [key, running] of live) {
        const row = selected(state, key)
        if (
          !allowed ||
          !row?.enabled ||
          running.grant !== row.grant ||
          running.context.version !== row.version
        ) {
          const task = stop(key)
          if (task) tasks.push(task)
        } else {
          running.context.commands = row.commands
          running.context.tools = row.tools
        }
      }
    } catch {
      return stopAll()
    }
    return tasks
  }
  const unsubscribe = subscribe(data, (state) => {
    const tasks = reconcile(state)
    notify()
    return tasks
  })

  function refresh() {
    if (!settings || !live.size) return
    try {
      reconcile(settings.read())
    } catch {
      stopAll()
    }
  }

  function current(key: string, token: string) {
    const item = live.get(key)
    if (!item || item.context.instance !== token) return false
    refresh()
    return live.get(key) === item
  }

  async function load(row: Binding, version: Installed) {
    const key = row.id
    const instance = id()
    const controller = new AbortController()
    errors.delete(key)
    try {
      verify()
      requireThat(options.allowed(), 'plugin_not_allowed')
      requireThat(!live.has(key) && !stopping.has(key), 'plugin_busy')
      unlock ??= lockProject(options, owner)
      settings ??= activeSettings(options)
      // In-process edits notify synchronously. Also notice revocation from a
      // different SDK process while a plugin is idle or running a background job.
      interval ??= setInterval(refresh, 1000).unref()
      const files = materialize(options, version, instance)
      const context: PluginInstance = {
        id: key,
        version: version.version,
        instance,
        name: version.name,
        entry: version.entry,
        commands: row.commands,
        tools: row.tools,
        signal: controller.signal,
        current: () => current(key, instance),
      }
      const activation = Promise.resolve().then(async () => {
        requireThat(context.current(), 'stale_plugin')
        const module = await import(files.entry)
        requireThat(context.current(), 'stale_plugin')
        return options.activate(context, module.default)
      })
      const running = {
        context,
        grant: row.grant,
        controller,
        activation,
        asset: files.asset,
        ready: false,
      }
      live.set(key, running)
      const aborted = new Promise<void>((resolve) => {
        controller.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      await bounded(Promise.race([activation, aborted]), 15_000, 'plugin_load_timeout')
      if (!context.current()) return
      running.ready = true
    } catch (error) {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message.slice(0, 512) : 'unknown'
      errors.set(
        key,
        error instanceof TreesError && ['plugin_changed', 'plugin_busy'].includes(error.code)
          ? error.code
          : 'plugin_load_failed: ' + message,
      )
      if (live.get(key)?.context.instance === instance) await stop(key)
    } finally {
      releaseReader()
      notify()
    }
  }

  function revision(state: State, allowed: boolean) {
    return fingerprint([workspaceId, owner, allowed, library(state, owner).revision])
  }

  function view(): ProjectPlugins {
    verify()
    const state = readState(options)
    reconcile(state)
    const allowed = options.allowed()
    const notices = new Set(state.warnings.filter((row) => row.owner === owner).map((row) => row.text))
    for (const message of warnings) notices.add(message)
    let discovered: string[] = []
    try {
      discovered = discover(root)
    } catch {
      notices.add('plugin_discovery_failed')
    }
    return {
      ...library(state, owner),
      revision: revision(state, allowed),
      allowed,
      discovered,
      bindings: state.bindings
        .filter((row) => row.owner === owner)
        .map((row) => {
          const { id, version, enabled, commands, tools } = row
          const active = live.get(id)
          return {
            id,
            version,
            enabled,
            commands,
            tools,
            ...(active?.ready && { instance: active.context.instance }),
            ...(enabled && errors.has(id) && { error: errors.get(id) }),
          }
        }),
      warnings: [...notices],
    }
  }

  async function restore() {
    try {
      verify()
      if (!options.allowed()) return
      const state = readState(options)
      for (const row of state.bindings) {
        if (row.owner !== owner || !row.enabled) continue
        verify()
        if (!options.allowed()) break
        const item = state.packages.find((pkg) => pkg.id === row.id)
        const version = item?.versions.find((v) => v.version === row.version)
        if (version) await load(row, version)
      }
    } catch {
      // A damaged registry or one faulty plugin must not prevent access to
      // existing conversations and the project's standard tools.
      warnings.add('invalid_plugin_settings')
    }
  }

  async function change(input: unknown): Promise<ProjectPlugins> {
    const action = projectChange(input)
    const check = (state: State) => {
      verify()
      const allowed = options.allowed()
      if (!allowed) stopAll()
      requireThat(allowed || action.kind === 'disable', 'plugin_not_allowed')
      requireThat(action.revision === revision(state, allowed), 'stale_plugin')
    }
    const before = readState(options)
    check(before)
    if (action.kind === 'import' || action.kind === 'remove') {
      await changePackage(options, action, check, shutdown.signal, { owner, root })
      return view()
    }
    const activation = action.kind === 'enable' || action.kind === 'reload'
    const previous = selected(before, action.id)
    if (activation) {
      requireThat(!changing, 'plugin_busy')
      if (
        action.kind === 'enable' &&
        previous?.enabled &&
        previous.version === action.version &&
        live.get(action.id)?.ready
      )
        return view()
      changing = true
    }
    try {
      if (activation && previous) requireThat(!(await options.busy()), 'plugin_busy')
      let grant: string | undefined
      await commit(options, (state) => {
        check(state)
        const item = state.packages.find(
          (pkg) => pkg.id === action.id && (!pkg.owner || pkg.owner === owner),
        )
        requireThat(item, 'stale_plugin')
        const row = selected(state, action.id)
        if (action.kind === 'switches') {
          requireThat(row?.enabled, 'stale_plugin')
          row.commands = action.commands
          row.tools = action.tools
          return
        }
        if (action.kind === 'disable') {
          requireThat(row?.enabled, 'stale_plugin')
          row.enabled = false
          return
        }
        if (action.kind === 'reload') requireThat(row?.enabled, 'stale_plugin')
        const version = action.kind === 'enable' ? action.version : row?.version
        requireThat(version && item.versions.some((v) => v.version === version), 'stale_plugin')
        unlock ??= lockProject(options, owner)
        grant = id()
        if (row) Object.assign(row, { version, enabled: true, grant })
        else
          state.bindings.push({
            owner,
            id: item.id,
            version,
            enabled: true,
            commands: true,
            tools: true,
            grant,
          })
      })
      if (action.kind === 'disable') await stopping.get(action.id)
      if (grant) {
        verify()
        const state = readState(options)
        const row = selected(state, action.id)
        requireThat(row?.enabled && row.grant === grant, 'stale_plugin')
        const version = state.packages
          .find((pkg) => pkg.id === row.id)
          ?.versions.find((v) => v.version === row.version)
        requireThat(version, 'stale_plugin')
        await load(row, version)
      }
      return view()
    } finally {
      if (activation) changing = false
    }
  }

  return {
    start() {
      started ??= restore()
      return started
    },
    restore,
    view,
    change,
    asset(instance: string, path: string) {
      const running = [...live.values()].find((item) => item.context.instance === instance)
      requireThat(running?.ready && running.context.current(), 'stale_plugin')
      return running.asset(path)
    },
    close() {
      if (!closing) {
        shutdown.abort()
        unsubscribe()
        closing = Promise.allSettled(stopAll()).then(() => unlock?.())
      }
      return closing
    },
  }
}
