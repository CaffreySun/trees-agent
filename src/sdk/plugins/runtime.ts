import type { AgentTool } from '@earendil-works/pi-agent-core'
import { interruptible } from '../../core/async.ts'
import type { CoreEvent, ToolCheck, Turn } from '../../core/index.ts'
import { requireThat, TreesError } from '../../core/ledger.ts'
import type {
  PluginAction,
  PluginSnapshot,
  PluginStep,
  PluginTarget,
  PluginViews,
  PluginWarning,
} from '../../protocol/plugins.ts'
import type { PluginInstance } from '../plugin-host/index.ts'
import type { CommandRegistration } from './api.ts'
import { contexts, type PluginServices } from './context.ts'
import { type Ask, interactions, noWindow, pluginWork } from './interactions.ts'
import { checkTarget, type Extension, registration } from './registry.ts'
import { available, describe } from './views.ts'

function argumentsFor(command: CommandRegistration, args: Record<string, unknown>) {
  const fields = command.fields ?? []
  requireThat(
    Object.keys(args).every((k) => fields.some((f) => f.name === k)),
    'invalid_plugin_args',
  )
  for (const f of fields) {
    const value = args[f.name]
    if (value === undefined && !f.required) continue
    requireThat(
      f.type === 'number'
        ? typeof value === 'number' && Number.isFinite(value)
        : typeof value === 'string' && (!f.required || value.trim()),
      'invalid_plugin_args',
    )
    if (f.type === 'select') requireThat(f.options?.includes(String(value)), 'invalid_plugin_args')
  }
  return structuredClone(args)
}

export function pluginRuntime(host: PluginServices) {
  const active = new Map<string, Extension>()
  const warnings = new Map<string, PluginWarning>()
  const interaction = interactions()
  const work = pluginWork()
  let revision = 0
  function refresh() {
    revision++
    host.notify()
  }
  const ctx = contexts(host, refresh)
  const all = () =>
    [...active.values()]
      .filter((e) => !e.instance.signal.aborted)
      .sort((a, b) => a.instance.id.localeCompare(b.instance.id, 'en'))
  async function activate(instance: PluginInstance, entry: unknown) {
    const { id: pluginId, name } = instance
    function warn() {
      if (instance.signal.aborted || warnings.has(pluginId)) return
      warnings.set(pluginId, { pluginId, name })
      refresh()
    }
    const ext = registration(instance, { ...host, validate: ctx.validate, refresh, warn })
    requireThat(!active.has(instance.id), 'duplicate_plugin_name')
    await ext.activate(entry)
    active.set(instance.id, ext)
    refresh()
    return async () => {
      if (active.get(pluginId) === ext) {
        active.delete(pluginId)
        warnings.delete(pluginId)
      }
      refresh()
      await ext.dispose()
    }
  }
  async function views(target: PluginTarget): Promise<PluginViews> {
    ctx.validate(target)
    const plugins = []
    const at = revision
    // A failed read concerns this snapshot only. A different branch or version can be healthy.
    const notices = new Map(warnings)
    for (const ext of all()) {
      const { instance } = ext
      const { id: pluginId, name } = instance
      function failed(error: unknown) {
        if (instance.signal.aborted) return
        const code = error instanceof TreesError ? error.code : undefined
        if (code || !notices.has(pluginId)) notices.set(pluginId, { pluginId, name, code })
      }
      try {
        ext.check()
        plugins.push(
          await interruptible(instance, () =>
            describe(ext, target, (t) => ctx.view(ext, t, instance.signal), host, failed),
          ),
        )
      } catch (e) {
        failed(e)
      }
    }
    return { revision: at, plugins, warnings: [...notices.values()] }
  }
  async function invoke(
    ext: Extension,
    action: PluginAction,
    ask: Ask,
    signal: AbortSignal,
  ): Promise<PluginStep> {
    const { pluginId, session, branch } = action
    const readOnly = ctx.validate(action)
    function valid() {
      ext.check()
      signal.throwIfAborted()
      ctx.validate(action)
      if (action.kind === 'command') requireThat(ext.instance.commands, 'plugin_disabled')
    }
    valid()
    if (action.kind === 'fork' || action.kind === 'versions') {
      requireThat(session && branch, 'invalid_plugin_target')
      const tree = await host.session(session)
      valid()
      if (action.kind === 'versions')
        return { kind: 'versions', versions: await tree.pluginVersions(branch, pluginId) }
      requireThat(!readOnly, 'archived')
      const receipt = await tree.forkPluginVersion(
        {
          branch,
          pluginId,
          version: action.from,
          name: action.name,
          operationId: action.requestId,
        },
        undefined,
        () => {
          valid()
          requireThat(!ctx.validate(action), 'archived')
        },
      )
      requireThat(receipt.branchId, 'missing_branches')
      refresh()
      return { kind: 'forked', branch: receipt.branchId }
    }
    const base = await ctx.view(ext, action, signal)
    if (action.kind === 'locate') {
      for (const view of ext.views.values()) {
        if (!view.locate || !available(ext, view)) continue
        const card = await view.locate(action.item, base)
        valid()
        if (card) return { kind: 'done', view: view.id, card: structuredClone(card) }
      }
      throw new TreesError('invalid_plugin_target')
    }
    requireThat(action.kind === 'command' || action.kind === 'action', 'invalid_request')
    if (branch) requireThat(action.version === base.state.version, 'stale_plugin_version')
    const user = ctx.user(ext, ctx.change(ext, base, valid), async (request) => {
      valid()
      const reply = await ask(request)
      valid()
      return reply
    })
    let result: Awaited<ReturnType<CommandRegistration['run']>>
    if (action.kind === 'command') {
      requireThat(!readOnly, 'archived')
      const cmd = ext.commands.get(action.name)
      requireThat(cmd, 'missing_plugin_command')
      result = await cmd.run(argumentsFor(cmd, action.args ?? {}), user)
    } else {
      const view = ext.views.get(action.view)
      requireThat(view && available(ext, view), 'stale_plugin')
      checkTarget(view, action)
      requireThat(!ext.withdrawn.has(JSON.stringify([view.id, session, branch])), 'stale_plugin')
      requireThat(!readOnly || view.readOnly, 'archived')
      if (view.slot === 'selection' || view.slot === 'message') {
        const excerpt = await ctx.excerpt(action)
        requireThat(
          excerpt.selection === (view.slot === 'selection') &&
            (!view.messages || view.messages.includes(excerpt.kind)),
          'invalid_plugin_source',
        )
        user.message = excerpt
      } else requireThat(!action.message, 'invalid_plugin_source')
      const handler =
        view.actions && Object.hasOwn(view.actions, action.action) && view.actions[action.action]
      requireThat(typeof handler === 'function', 'missing_plugin_action')
      valid()
      result = await handler(structuredClone(action.data), user)
    }
    valid()
    const content = typeof result === 'string' ? { text: result } : (result ?? {})
    return {
      kind: 'done',
      text: content.text,
      card: structuredClone(content.card),
      view: content.view,
      version: user.state.version,
    }
  }
  async function action(request: PluginAction, interactive = false) {
    const ext = active.get(request.pluginId)
    requireThat(ext && request.instance === ext.instance.instance, 'stale_plugin')
    ext.check()
    const input = structuredClone(request)
    const start = (ask: Ask, signal: AbortSignal) =>
      work.run(
        input.instance,
        input.kind === 'command' || input.kind === 'action' ? input : {},
        signal,
        () => invoke(ext, input, ask, signal),
      )
    return interactive
      ? interaction.run(input, ext.instance.signal, start)
      : start(noWindow, ext.instance.signal)
  }
  function schemas() {
    return all()
      .filter((e) => e.instance.tools)
      .flatMap((ext) =>
        [...ext.tools.values()].map((tool) => ({
          name: ext.prefix + tool.name,
          description: tool.description,
          parameters: structuredClone(tool.parameters),
        })),
      )
  }
  function tools(io: Turn): AgentTool[] {
    const result: (AgentTool & { pluginId: string; deferredCheck: true })[] = []
    for (const ext of all()) {
      const instance = ext.instance
      if (!instance.tools) continue
      for (const tool of ext.tools.values()) {
        result.push({
          name: ext.prefix + tool.name,
          label: instance.name,
          description: tool.description,
          parameters: structuredClone(tool.parameters),
          pluginId: instance.id,
          deferredCheck: true,
          async execute(callId, args, callSignal) {
            const signal = AbortSignal.any([
              instance.signal,
              io.signal,
              ...(callSignal ? [callSignal] : []),
            ])
            const check = () => {
              ext.check()
              signal.throwIfAborted()
              requireThat(instance.tools, 'plugin_disabled')
            }
            const target = { branch: io.branch, session: io.sessionId }
            const answer = await work.run(instance.instance, target, signal, async () => {
              check()
              requireThat(io.sessionId && !ctx.validate(target), 'archived')
              const input = args as Record<string, unknown>
              await io.checkTool?.(callId, input)
              check()
              const base = await ctx.view(ext, target, signal)
              const ids = { callId, executionId: io.executionId }
              const context = ctx.change(ext, base, check, ids)
              return tool.execute(structuredClone(input), {
                ...context,
                ...ids,
                progress(text) {
                  check()
                  return io.progress(callId, text)
                },
              })
            })
            check()
            requireThat(typeof answer.text === 'string', 'invalid_plugin_result')
            const snapshot: PluginSnapshot | undefined =
              answer.card || answer.turn
                ? {
                    pluginId: instance.id,
                    version: instance.version,
                    name: instance.name,
                    card: answer.card ?? { text: answer.text },
                    turn: answer.turn,
                  }
                : undefined
            return {
              content: [{ type: 'text', text: answer.text }],
              isError: !!answer.error,
              details: { snapshot: structuredClone(snapshot) },
            }
          },
        })
      }
    }
    return result
  }
  return {
    activate,
    busy: work.busy,
    refresh,
    views,
    action,
    schemas,
    tools,
    revision: () => (active.size || warnings.size ? revision : undefined),
    async beforeTool(event: ToolCheck, signal: AbortSignal) {
      for (const ext of all()) {
        if (ext.instance.signal.aborted) continue
        ext.check()
        const reason = await ext.beforeTool(event, signal)
        if (reason) return reason
      }
    },
    onEvent(event: CoreEvent) {
      for (const ext of all()) ext.notify(event)
    },
  }
}
