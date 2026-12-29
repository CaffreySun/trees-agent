import { interruptible } from '../../core/async.ts'
import type { CoreEvent, ToolCheck } from '../../core/index.ts'
import { fingerprint, requireThat, TreesError } from '../../core/ledger.ts'
import type {
  PluginCard,
  PluginCommand,
  PluginDisplay,
  PluginTarget,
  PluginView,
} from '../../protocol/plugins.ts'
import type { PluginInstance } from '../plugin-host/index.ts'
import type {
  CommandRegistration,
  EventHandler,
  PluginAPI,
  PluginEntry,
  PluginEventMap,
  PluginTool,
  ViewRegistration,
} from './api.ts'

interface Services extends Pick<PluginAPI, 'root' | 'project' | 'sessions' | 'branches'> {
  validate(target: PluginTarget): boolean
  refresh(): void
  warn(name: string): void
}
type EventName = keyof PluginEventMap
type Handlers = { [K in EventName]: Set<EventHandler<K>> }
export type Extension = ReturnType<typeof registration>
function register<T>(map: Map<string, T>, key: string, value: T) {
  requireThat(
    typeof key === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(key),
    'invalid_plugin',
  )
  requireThat(!map.has(key), 'duplicate_plugin_name', key)
  map.set(key, value)
}

export function scopeOf(view: PluginView) {
  if (view.scope) return view.scope
  if (view.slot === 'sessionRow') return 'session'
  if (['project', 'panel'].includes(view.slot)) return 'project'
  return 'branch'
}
export function checkTarget(view: PluginView, { session, branch }: PluginTarget) {
  const scope = scopeOf(view)
  requireThat(
    scope === 'branch'
      ? session && branch
      : scope === 'session'
        ? session && !branch
        : !session && !branch,
    'invalid_plugin_target',
  )
}

export function registration(instance: PluginInstance, host: Services) {
  const { id, signal, name } = instance
  const commands = new Map<string, CommandRegistration>()
  const views = new Map<string, ViewRegistration>()
  const tools = new Map<string, PluginTool>()
  const published = new Map<string, PluginDisplay>()
  const withdrawn = new Set<string>()
  const handlers: Handlers = {
    beforeTool: new Set(),
    toolResult: new Set(),
    branchCreated: new Set(),
    deactivate: new Set(),
  }
  let schema: string | undefined
  let loaded = false
  function check() {
    requireThat(!signal.aborted && (!loaded || instance.current()), 'stale_plugin')
  }
  function publish(view: string, card: PluginCard | undefined, target: PluginTarget = {}) {
    const definition = views.get(view)
    if (!definition || signal.aborted) return false
    try {
      check()
      checkTarget(definition, target)
      host.validate(target)
    } catch {
      return false
    }
    const key = JSON.stringify([view, target.session, target.branch])
    if (card) {
      withdrawn.delete(key)
      published.set(key, {
        ...display(definition),
        session: target.session,
        branch: target.branch,
        card: structuredClone(card),
      })
    } else {
      published.delete(key)
      withdrawn.add(key)
    }
    if (loaded) host.refresh()
    return true
  }
  const api: PluginAPI = {
    id,
    project: host.project,
    root: host.root,
    name: host.root.split(/[\\/]/).at(-1) ?? host.root,
    signal,
    sessions(archived) {
      check()
      return host.sessions(archived)
    },
    branches(session) {
      check()
      return host.branches(session)
    },
    stateSchema(value) {
      requireThat(!loaded && typeof value === 'string' && value.trim(), 'invalid_plugin')
      schema = value
    },
    registerCommand(command) {
      requireThat(!loaded && command.title && typeof command.run === 'function', 'invalid_plugin')
      register(commands, command.name, command)
    },
    registerView(view) {
      requireThat(!loaded && view.slot && view.title, 'invalid_plugin')
      register(views, view.id, view)
    },
    registerTool(tool) {
      requireThat(
        !loaded &&
          /^[a-zA-Z0-9_-]{1,40}$/.test(tool.name) &&
          tool.description &&
          tool.parameters?.type === 'object' &&
          typeof tool.execute === 'function',
        'invalid_plugin',
      )
      register(tools, tool.name, tool)
    },
    on<K extends EventName>(event: K, handler: EventHandler<K>) {
      check()
      requireThat(Object.hasOwn(handlers, event) && typeof handler === 'function', 'invalid_plugin')
      const list: Set<EventHandler<K>> = handlers[event]
      list.add(handler)
      return () => {
        list.delete(handler)
      }
    },
    publish(view, card, target) {
      return publish(view, card, target) ? 'accepted' : 'invalid'
    },
    withdraw(view, target) {
      return publish(view, undefined, target) ? 'withdrawn' : 'invalid'
    },
    refresh() {
      check()
      if (loaded) host.refresh()
    },
  }
  let stop: (() => void | Promise<void>) | undefined
  async function dispose() {
    loaded = false
    const cleanup = [...handlers.deactivate].map(
      (fn) => () => fn({ type: 'deactivate', project: host.project }),
    )
    for (const group of Object.values(handlers)) group.clear()
    if (stop) cleanup.push(stop)
    stop = undefined
    published.clear()
    withdrawn.clear()
    const results = await Promise.allSettled(cleanup.map((fn) => Promise.resolve().then(fn)))
    if (results.some((r) => r.status === 'rejected')) throw new TreesError('plugin_cleanup_failed')
  }
  const prefix = 'plugin_' + fingerprint(id).slice(0, 12) + '_'
  return {
    instance,
    commands,
    views,
    tools,
    published,
    withdrawn,
    prefix,
    get schema() {
      return schema
    },
    check,
    async activate(entry: unknown) {
      requireThat(typeof entry === 'function', 'invalid_plugin')
      try {
        const result = await (entry as PluginEntry)(api)
        if (typeof result === 'function') stop = result
        signal.throwIfAborted()
        loaded = true
      } catch (error) {
        await dispose()
        throw error
      }
    },
    dispose,
    async beforeTool(event: ToolCheck, abort: AbortSignal) {
      for (const handler of [...handlers.beforeTool]) {
        abort.throwIfAborted()
        if (signal.aborted) break
        try {
          const reason = await interruptible({ signal: AbortSignal.any([signal, abort]) }, async () =>
            handler({ ...structuredClone(event), project: host.project }),
          )
          if (reason) return String(reason)
        } catch {
          abort.throwIfAborted()
          if (!signal.aborted) host.warn(name)
          throw new TreesError('tool_check_failed')
        }
      }
    },
    notify(event: CoreEvent) {
      const params = { ...event, project: host.project }
      const callbacks = event.type === 'branchCreated' ? handlers.branchCreated : handlers.toolResult
      for (const fn of [...callbacks]) {
        if (signal.aborted) break
        try {
          // Only the handler for the discriminant above is selected.
          const work = (fn as EventHandler<typeof event.type>)(structuredClone(params))
          Promise.resolve(work).catch(() => {
            if (!signal.aborted) host.warn(name)
          })
        } catch {
          host.warn(name)
        }
      }
    },
  }
}
export function display({
  render: _r,
  actions: _a,
  locate: _l,
  ...view
}: ViewRegistration): PluginDisplay {
  return structuredClone(view)
}
export function describeCommand({ run: _run, ...command }: CommandRegistration): PluginCommand {
  return structuredClone(command)
}
