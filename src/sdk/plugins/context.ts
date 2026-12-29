import type { BranchSummary } from '../../core/branches.ts'
import type { PluginState, Thinking, Tree } from '../../core/index.ts'
import { fingerprint, requireThat, TreesError } from '../../core/ledger.ts'
import type { PluginAction, PluginSource, PluginTarget, TaskReceipt } from '../../protocol/plugins.ts'
import type { ActionContext, ChangeContext, MessageExcerpt, PluginAPI, ViewContext } from './api.ts'
import type { Ask } from './interactions.ts'
import type { Extension } from './registry.ts'

export type PluginServices = {
  project: string
  root: string
  verify(): void
  notify(): void
  sessions: PluginAPI['sessions']
  branches(session: string): BranchSummary[]
  archived(session: string): boolean
  session(session: string): Promise<Tree>
  state(session: string, branch: string, plugin: string): Promise<PluginState>
  model(id?: string): { id: string; provider: string; model: string; target?: string }
  suggest(id: string, thinking: Thinking | undefined, text: string, signal: AbortSignal): Promise<string>
}

export function contexts(host: PluginServices, refresh: () => void) {
  function validate({ session, branch }: PluginTarget) {
    host.verify()
    requireThat(!branch || session, 'invalid_plugin_target')
    const readOnly = session ? host.archived(session) : false
    if (branch && session)
      requireThat(
        host.branches(session).some((b) => b.id === branch),
        'missing_branches',
      )
    return readOnly
  }
  async function view(ext: Extension, target: PluginTarget, signal: AbortSignal): Promise<ViewContext> {
    const { session, branch } = target
    const readOnly = validate(target)
    const state =
      session && branch ? await host.state(session, branch, ext.instance.id) : { version: null }
    requireThat(!state.version || state.schema === ext.schema, 'plugin_incompatible')
    ext.check()
    signal.throwIfAborted()
    return { session, branch, project: host.project, signal, state, readOnly }
  }
  function change(
    ext: Extension,
    base: ViewContext,
    verify: () => void,
    call?: { executionId: string; callId: string },
  ): ChangeContext {
    const { session, branch, signal } = base
    let version = base.state.version
    function check() {
      verify()
      signal.throwIfAborted()
      ext.check()
      requireThat(session && branch, 'invalid_plugin_target')
      requireThat(!base.readOnly && !validate({ session, branch }), 'archived')
    }
    return {
      ...base,
      async save(value) {
        check()
        requireThat(session && branch, 'invalid_plugin_target')
        const tree = await host.session(session)
        const result = await tree.savePluginState(
          { pluginId: ext.instance.id, branch, version, value, schema: ext.schema, ...call },
          check,
        )
        version = result.version
        Object.assign(base.state, { version, value: structuredClone(value), schema: ext.schema })
        if (result.status === 'saved') refresh()
        return result
      },
    }
  }
  async function original(origin: PluginSource) {
    requireThat(origin.project === host.project, 'invalid_plugin_source')
    validate(origin)
    const { writer, record, branch, source } = origin
    return (await host.session(origin.session)).messageSource({ writer, record, branch, source })
  }
  async function excerpt(action: Extract<PluginAction, { kind: 'action' }>): Promise<MessageExcerpt> {
    const { session, branch, message } = action
    requireThat(session && branch && message, 'invalid_plugin_source')
    const { record, source, selection } = message
    const msg = await (await host.session(session)).messageSource({ branch, record, source })
    const selected = selection !== undefined
    requireThat(selected ? selection.trim() : msg.complete && msg.text, 'incomplete_plugin_message')
    return {
      kind: msg.kind,
      origin: { project: host.project, session, branch, writer: msg.writer, record, source },
      text: selection ?? msg.text,
      selection: selected,
      complete: !selected && msg.complete,
    }
  }
  async function targetModel({ session, branch }: PluginTarget) {
    if (!session || !branch) return { ...host.model(), thinking: undefined }
    const tree = await host.session(session)
    const current = (await tree.snapshot()).branches.find((b) => b.id === branch)
    requireThat(current, 'missing_branches')
    const model = host.model(current.model)
    requireThat(!current.modelTarget || current.modelTarget === model.target, 'model_target_changed')
    return { ...model, thinking: current.thinking }
  }
  function user(ext: Extension, base: ChangeContext, ask: Ask): ActionContext {
    type Opened = { opened: boolean; reason?: string }
    function unavailable(error: unknown) {
      if (!(error instanceof TreesError)) throw error
      return { opened: false, reason: error.code }
    }
    return {
      ...base,
      async confirm(title, text) {
        return (await ask({ kind: 'confirm', title, text })) === true
      },
      async input(title, initial, text) {
        const answer = await ask({ kind: 'input', title, text, initial })
        return typeof answer === 'string' ? answer : undefined
      },
      async choose(title, items) {
        const answer = await ask({ kind: 'choose', title, items })
        return typeof answer === 'string' && items.some((i) => i.id === answer) ? answer : undefined
      },
      async task(text, target) {
        requireThat(text.trim(), 'invalid_request')
        const answer = (await ask({
          kind: 'task',
          text,
          session: target?.session,
          branch: target?.branch,
        })) as TaskReceipt | undefined
        // Do not forward the user's edited message or attachments to a plugin.
        if (!answer) return { status: 'cancelled' }
        const { status, session, branch, reason } = answer
        requireThat(
          ['queued', 'written', 'failed', 'cancelled', 'unknown'].includes(status),
          'invalid_request',
        )
        if (status === 'queued' || status === 'written') {
          requireThat(session && branch, 'invalid_plugin_target')
          validate({ session, branch })
        }
        return { status, session, branch, reason }
      },
      async insert(text) {
        const result = (await ask({ kind: 'insert', text })) as
          | { inserted: boolean; reason?: string }
          | undefined
        return { inserted: result?.inserted === true, reason: result?.reason }
      },
      async open(view) {
        requireThat(ext.views.has(view), 'invalid_plugin_target')
        return ((await ask({ kind: 'open', view })) as Opened | undefined) ?? { opened: false }
      },
      async source(origin) {
        let text: string
        try {
          text = (await original(origin)).text
        } catch (error) {
          return unavailable(error)
        }
        return (
          ((await ask({ kind: 'source', origin, text })) as Opened | undefined) ?? {
            opened: false,
          }
        )
      },
      async enter(target, { item, directory, origin } = {}) {
        try {
          if (target.project === host.project) {
            validate(target)
            if (origin) {
              requireThat(
                origin.session === target.session && origin.branch === target.branch,
                'invalid_plugin_source',
              )
              await original(origin)
            }
          } else requireThat(!origin, 'invalid_plugin_source')
        } catch (error) {
          return unavailable(error)
        }
        const result = (await ask({ kind: 'enter', target, item, directory, origin })) as
          | (Opened & { readOnly?: boolean })
          | undefined
        return result?.opened
          ? {
              opened: true,
              project: target.project,
              session: target.session,
              branch: target.branch,
              readOnly: result.readOnly,
            }
          : { opened: false, reason: result?.reason }
      },
      async suggest(text) {
        requireThat(typeof text === 'string' && text.trim(), 'invalid_request')
        const model = await targetModel(base)
        if (
          (await ask({ kind: 'suggest', text, provider: model.provider, model: model.model })) !== true
        )
          return undefined
        requireThat(fingerprint(model) === fingerprint(await targetModel(base)), 'model_target_changed')
        base.signal.throwIfAborted()
        const response = await host.suggest(model.id, model.thinking, text, base.signal)
        base.signal.throwIfAborted()
        return response
      },
      async notify(text) {
        await ask({ kind: 'notify', text })
      },
    }
  }
  return { validate, view, change, user, excerpt }
}
