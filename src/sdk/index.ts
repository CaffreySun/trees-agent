import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { BranchSummary } from '../core/branches.ts'
import {
  type Control,
  createTreesCore,
  type Fork,
  type Input,
  type Message,
  type Thinking,
  type Tree,
} from '../core/index.ts'
import { defaultLocale } from '../core/language.ts'
import { id, requireThat } from '../core/ledger.ts'
import type { Locale } from '../i18n/types.ts'
import { createPi, type PiOptions } from '../pi/index.ts'
import { resolveModel } from '../pi/providers.ts'
import type { ApproveCommand } from '../policy/project-access.ts'
import { branchReader, openSessionStore, type SessionStore } from '../sqlite/index.ts'
import { attachmentStore } from './attachments.ts'
import { type Checked, describe, type Listing, openCatalog, type PinChange } from './catalog.ts'
import {
  type Configuration,
  checkSkillVersions,
  connectionScope,
  openConfiguration,
} from './configuration.ts'
import { warnLoosePermissions } from './data-permissions.ts'
import { lifecycle } from './lifecycle.ts'
import { projectMcp } from './mcp.ts'
import { openProjectPlugins } from './plugin-host/index.ts'
import { pluginRuntime } from './plugins/runtime.ts'
import { openServiceSettings, settingsFor } from './settings.ts'
import { workspaceTools } from './workspace-tools.ts'

export type { SessionInfo } from './catalog.ts'
export type { Profile } from './configuration.ts'
export type { ActionContext, PluginAPI, PluginEntry, ToolContext, ViewContext } from './plugins/api.ts'
export type { WorkspaceEffect } from './workspace-tools.ts'

export interface AppOptions extends Configuration {
  /** Disabled in standalone SDKs unless opted in. The workbench requires direct shell access. */
  plugins?: boolean | 'workbench'
  commandSearchPath?: string
  approveCommand?: ApproveCommand
  allowEffect?: (effect: import('./workspace-tools.ts').WorkspaceEffect) => boolean
  fetch?: typeof fetch
  parallelism?: number
  responseLimits?: PiOptions['responseLimits']
  maxCalls?: number
  pageChars?: number
  /** Live interface language for generated text; defaults to Chinese for direct SDK use. */
  locale?: () => Locale
}
type InitialModel = { model: string; thinking?: Thinking }
type Live = { tree: Tree; store: SessionStore; epoch: string }
// Only explicit user operations reorder a session in the sidebar. Agent activity,
// automatic work, status changes and viewing keep the existing order.
const reorders = new Set<Control['kind']>([
  'replace',
  'sendSummary',
  'sendDirect',
  'forkSegment',
  'rename',
  'deleteBranch',
  'model',
  'processPrefix',
  'acceptReference',
])
export function openTrees(options: AppOptions) {
  return openApplication(options, connectionScope())
}
export function createWorkspaceOpener(options: Omit<AppOptions, 'workspace'>) {
  const profiles = connectionScope()
  const open = (
    workspace: string,
    permissions?: Pick<AppOptions, 'allowShell' | 'readOnly' | 'approveCommand'>,
  ) => openApplication({ ...options, ...permissions, workspace }, profiles)
  open.settings = (notify: () => void) => openServiceSettings(options, profiles, notify)
  return open
}
async function openApplication(options: AppOptions, profiles: ReturnType<typeof connectionScope>) {
  const access = {
    readOnly: options.readOnly === true,
    allowShell: options.trusted === true && options.allowShell === true,
  }
  const config = await openConfiguration(options, profiles, access)
  const { workspaceId, data } = config
  const trusted = options.trusted === true
  let approveCommand = options.approveCommand
  const hostLocale = options.locale ?? (() => defaultLocale)
  // A request may name the language for a new session’s initial branch name;
  // text generated later keeps following the live interface language.
  function localeFor(locale: Locale | undefined) {
    if (locale === undefined) return hostLocale
    let initial: Locale | undefined = locale
    return () => {
      const value = initial ?? hostLocale()
      initial = undefined
      return value
    }
  }
  const stopChecks = new AbortController()
  const files = workspaceTools(options.workspace, {
    lifetime: stopChecks.signal,
    allowShell: access.allowShell,
    commandSearchPath: options.commandSearchPath,
    readOnly: access.readOnly,
    readSkill: config.readSkill,
    allowEffect: options.allowEffect,
    approveCommand: options.approveCommand,
  })
  const sessionFolder = join(data, 'sessions')
  mkdirSync(sessionFolder, { recursive: true, mode: 0o700 })
  const folder = realpathSync.native(sessionFolder)
  const initialFolder = statSync(folder, { bigint: true })
  function checkFolder() {
    const info = statSync(folder, { bigint: true, throwIfNoEntry: false })
    requireThat(
      info?.isDirectory() && info.dev === initialFolder.dev && info.ino === initialFolder.ino,
      'unsafe_data_directory',
    )
    if (info) warnLoosePermissions(folder, Number(info.mode), Number(info.uid))
  }
  checkFolder()
  const catalog = openCatalog(data, workspaceId)
  const sessions = new Map<string, Promise<Live>>()
  const stored = branchReader()
  const summaries = new Map<string, BranchSummary[]>()
  const listeners = new Set<() => void>()
  let closed = false
  let catalogRevision = 0
  function notify() {
    catalogRevision++
    for (const listener of listeners)
      queueMicrotask(() => {
        try {
          listener()
        } catch {}
      })
  }
  function touch(key: string) {
    if (catalog.touch(key)) notify()
  }
  function pathFor(key: string) {
    config.checkData()
    requireThat(
      /^[0-9a-f-]{36}$/.test(key) && realpathSync.native(sessionFolder) === folder,
      'invalid_session_path',
    )
    checkFolder()
    return join(folder, key)
  }
  function branches(key: string) {
    const live = summaries.get(key)
    if (live) return structuredClone(live)
    try {
      return structuredClone(stored.read(pathFor(key), key))
    } catch {
      // Keep other sessions browsable. Opening this one still reports the
      // original storage error instead of initializing a replacement tree.
      return undefined
    }
  }
  function watch(key: string, tree: Tree) {
    const initial = tree.branchSummaries()
    const previous = stored.forget(key)
    summaries.set(key, initial)
    if (previous && !isDeepStrictEqual(previous, initial)) notify()
    tree.subscribe(({ events }) => {
      // A job may fail or be retried without any branch write. Text deltas
      // and tool progress, on the other hand, only change records.
      if (!events.some(({ table }) => table === 'branches' || table === 'operations')) return
      const next = tree.branchSummaries()
      if (isDeepStrictEqual(summaries.get(key), next)) return
      summaries.set(key, next)
      notify()
    })
  }
  function verify() {
    requireThat(!closed, 'closed')
    config.checkData()
    requireThat(trusted, 'untrusted_workspace')
    files.checkRoot()
  }
  const uploads = attachmentStore(data, workspaceId, config.checkData)
  const mcp = projectMcp({
    data,
    root: config.root,
    identity: files.identity,
    checkBranch(session, branch) {
      requireThat(
        catalog.get(session).phase === 'live' && branches(session)?.some((row) => row.id === branch),
        'stale_mcp',
      )
    },
    // An embedder's file/command allow-list does not grant access to new external effects.
    readOnly: () => access.readOnly || !!options.allowEffect,
    restricted: !!options.allowEffect,
    allowShell: () => access.allowShell,
    locale: hostLocale,
    verify,
    notify,
  })
  const runtime = pluginRuntime({
    project: workspaceId,
    root: config.root,
    verify,
    notify,
    sessions(archived = false) {
      const rows: { id: string; name: string; archived: boolean }[] = []
      let cursor: string | undefined
      do {
        const page = catalog.list({ archived, limit: 500, cursor })
        rows.push(...page.items.map(({ id, name, archived }) => ({ id, name, archived })))
        cursor = page.cursor
      } while (cursor)
      return rows
    },
    branches(key) {
      catalog.get(key)
      const list = branches(key)
      requireThat(list, 'missing_session_data')
      return list
    },
    archived(key) {
      const { phase } = catalog.get(key)
      requireThat(phase === 'live' || phase === 'archived', 'not_ready')
      return phase === 'archived'
    },
    async state(key, branch, plugin) {
      const pending = sessions.get(key)
      return pending
        ? (await pending).tree.pluginState(branch, plugin)
        : stored.pluginState(pathFor(key), key, branch, plugin)
    },
    async session(key) {
      const { tree } = await acquire(key)
      return tree
    },
    model(id = config.view(false).model) {
      requireThat(id, 'model_required')
      const { provider, model } = config.connection(id)
      return { id, provider, model, target: config.modelTarget(id) }
    },
    suggest: (model, thinking, text, signal) => adapter.suggest(model, thinking, text, signal),
  })
  const plugins = openProjectPlugins({
    root: config.root,
    identity: files.identity,
    data,
    workspaceId,
    checkData: config.checkData,
    allowed: () =>
      !closed &&
      !!options.plugins &&
      trusted &&
      !access.readOnly &&
      !options.allowEffect &&
      !approveCommand &&
      (options.plugins === true || access.allowShell),
    busy: async () =>
      (await Promise.all(sessions.values())).some(({ tree }) => tree.busy(true)) || runtime.busy(),
    activate: runtime.activate,
    changed: runtime.refresh,
  })
  const adapter = createPi({
    parallelism: options.parallelism,
    responseLimits: options.responseLimits,
    locale: hostLocale,
    retry: config.retry,
    connection: (model) => config.connection(model),
    attachment: (id) => uploads.prompt(id),
    get toolSchemas() {
      return [...files.toolSchemas, ...mcp.schemas(), ...runtime.schemas()]
    },
    instructions: () => {
      verify()
      return config.instructions()
    },
    tools: (io) => {
      verify()
      return [
        ...Object.values(files.forBranch(io.branch, io.sessionId, io.checkTool)).filter(files.enabled),
        ...mcp.tools(io),
        ...runtime.tools(io),
      ]
    },
    fetch: async (url, init) => {
      verify()
      return (options.fetch ?? fetch)(url, init)
    },
  })
  async function load(key: string, creating?: InitialModel, locale?: Locale): Promise<Live> {
    catalog.get(key)
    const path = pathFor(key)
    requireThat(creating || existsSync(join(path, 'state.db')), 'missing_session_data')
    const store = openSessionStore(path)
    try {
      const item = catalog.get(key)
      requireThat(
        ['creating', 'live', 'archived', 'archiving', 'deleting'].includes(item.phase),
        'not_ready',
      )
      const state = store.load(key)
      requireThat(state || (creating && item.phase === 'creating'), 'missing_session_data')
      if (state) checkSkillVersions(state)
      const model = state ? 'restored' : (creating?.model ?? 'unconfigured')
      const tree = await createTreesCore({
        sessionId: key,
        storage: store,
        initialState: state,
        model,
        modelTarget: config.modelTarget,
        selectSkills: config.selectSkills,
        lookupAttachment(id) {
          verify()
          try {
            return uploads.lookup(id)
          } catch {
            return undefined
          }
        },
        thinking: creating?.thinking,
        maxCalls: options.maxCalls,
        pageChars: options.pageChars,
        locale: localeFor(locale),
        ...adapter,
        beforeTool: runtime.beforeTool,
        onEvent: runtime.onEvent,
      })
      if (item.phase === 'creating') {
        catalog.transition(key, 'live')
        notify()
      }
      watch(key, tree)
      return { tree, store, epoch: id() }
    } catch (error) {
      store.close()
      throw error
    }
  }
  function acquire(key: string, creating?: InitialModel, locale?: Locale) {
    requireThat(!closed, 'closed')
    let active = sessions.get(key)
    if (!active) {
      active = load(key, creating, locale)
      sessions.set(key, active)
      active.catch(() => {
        if (sessions.get(key) === active) sessions.delete(key)
      })
    }
    return active
  }
  async function open(key: string, creating?: InitialModel, locale?: Locale) {
    requireThat(['live', 'archived', 'creating'].includes(catalog.get(key).phase), 'not_ready')
    const live = await acquire(key, creating, locale)
    const { tree, epoch } = live
    requireThat(['live', 'archived'].includes(catalog.get(key).phase), 'not_ready')
    const subscriptions = new Set<() => void>()
    let released = false
    function check(write = false) {
      requireThat(!closed && !released, 'closed')
      const item = catalog.get(key)
      requireThat(
        item.phase === 'live' || (item.phase === 'archived' && !write),
        item.phase === 'archived' ? 'archived' : 'not_ready',
      )
      if (write) verify()
    }
    async function checkMentions(body: Input) {
      if (body.mentions) {
        const ids = new Set((await tree.snapshot()).branches.map((b) => b.id))
        for (const m of body.mentions) {
          if (m.kind === 'branch') requireThat(ids.has(m.id), 'missing_branches')
          else requireThat(m.kind === 'path' && existsSync(files.allowedPath(m.id)), 'missing_path')
        }
      }
    }
    return {
      id: key,
      sessionId: key,
      get initialBranchId() {
        return tree.initialBranchId
      },
      epoch,
      subscribe(fn: Parameters<Tree['subscribe']>[0]) {
        check()
        const off = tree.subscribe(fn)
        subscriptions.add(off)
        return () => {
          subscriptions.delete(off)
          off()
        }
      },
      async snapshot() {
        check()
        return { ...(await tree.snapshot()), epoch, info: describe(catalog.get(key)) }
      },
      async send(request: Message, modelGuard?: string) {
        check(true)
        const previous = request.operationId ? await tree.operation(request.operationId) : undefined
        if (!previous) await checkMentions(request)
        check(true)
        const receipt = await tree.send(request, modelGuard)
        if (!previous) touch(key)
        return receipt
      },
      async control(cmd: Control, locale?: Locale) {
        check(true)
        if (cmd.kind === 'deleteBranch') requireThat(!access.readOnly, 'branch_read_only')
        const previous = cmd.operationId ? await tree.operation(cmd.operationId) : undefined
        if (cmd.kind === 'model' || cmd.kind === 'forkSegment') {
          if (!previous) {
            if (cmd.model !== undefined)
              resolveModel(config.connection(cmd.model), cmd.kind === 'model' ? cmd.thinking : undefined)
            if (cmd.kind === 'forkSegment' && cmd.task && typeof cmd.task !== 'string')
              await checkMentions(cmd.task)
          }
        }
        check(true)
        const receipt = await tree.control(cmd, locale)
        if (cmd.kind === 'deleteBranch' && catalog.clearBranchPin(key, cmd.branch)) notify()
        if (!previous && reorders.has(cmd.kind)) touch(key)
        return receipt
      },
      async fork(req: Fork, locale?: Locale) {
        check(true)
        const previous = req.operationId ? await tree.operation(req.operationId) : undefined
        if (!previous) {
          if (req.task && typeof req.task !== 'string') await checkMentions(req.task)
          if (req.model) config.connection(req.model)
        }
        check(true)
        const receipt = await tree.fork(req, locale)
        if (!previous) touch(key)
        return receipt
      },
      async release() {
        released = true
        for (const off of subscriptions) off()
        subscriptions.clear()
      },
      async grant(guard: string, operationId?: string) {
        check(true)
        return tree.grant(guard, operationId)
      },
      async pauseAll(expected?: string, operationId?: string) {
        check(true)
        return tree.pauseAll(expected, operationId)
      },
      async impact() {
        check()
        return tree.impact()
      },
      async contextUsage(branch: string) {
        check()
        return tree.contextUsage(branch)
      },
      async guard(...args: Parameters<Tree['guard']>) {
        check()
        return tree.guard(...args)
      },
      async turn(record: string) {
        check()
        return tree.turn(record)
      },
      async referenceProgress(messageId: string) {
        check()
        return tree.referenceProgress(messageId)
      },
      async delivery(...args: Parameters<Tree['delivery']>) {
        check()
        return tree.delivery(...args)
      },
      async replay(...args: Parameters<Tree['replay']>) {
        check()
        return tree.replay(...args)
      },
      async operation(...args: Parameters<Tree['operation']>) {
        check()
        return tree.operation(...args)
      },
      async read(...args: Parameters<Tree['read']>) {
        check()
        return tree.read(...args)
      },
      async savedResult(...args: Parameters<Tree['savedResult']>) {
        check()
        return tree.savedResult(...args)
      },
      async history(...args: Parameters<Tree['history']>) {
        check()
        return tree.history(...args)
      },
      async search(...args: Parameters<Tree['search']>) {
        check()
        return tree.search(...args)
      },
      async replacements(...args: Parameters<Tree['replacements']>) {
        check()
        return tree.replacements(...args)
      },
      async reconcile() {
        check(true)
        return tree.reconcile()
      },
      async idle() {
        check()
        return tree.idle()
      },
    }
  }
  async function dispose(key: string) {
    const active = sessions.get(key)
    if (!active) return
    const { tree, store } = await active
    try {
      await tree.close()
    } finally {
      store.close()
      summaries.delete(key)
      sessions.delete(key)
    }
  }
  const life = lifecycle({ catalog, acquire, dispose, pathFor, notify })
  await life.recover()
  if (options.plugins) await plugins.start()
  return {
    // A standalone HTTP host has no workspace opener. Share its approved
    // model connections, without borrowing this project's settings or tools.
    openSettings: trusted
      ? (changed: () => void) => {
          requireThat(!closed, 'closed')
          config.checkData()
          return openServiceSettings(options, profiles, changed)
        }
      : undefined,
    plugins: {
      view: plugins.view,
      change: plugins.change,
      views: runtime.views,
      action: runtime.action,
      asset: plugins.asset,
    },
    mcp: {
      view: mcp.view,
      change: mcp.change,
      preview: mcp.preview,
      export: mcp.export,
      oauth: mcp.oauth,
      content: mcp.content,
      cancel: mcp.cancel,
      approvals: mcp.approvals,
    },
    async workspace() {
      requireThat(!closed, 'closed')
      files.checkRoot()
      const pluginRevision = runtime.revision() === undefined ? undefined : catalogRevision
      return { ...config.view(false), ...(pluginRevision === undefined ? {} : { pluginRevision }) }
    },
    async busy({ includeStorage = false } = {}) {
      return (
        (await Promise.all(sessions.values())).some(({ tree }) => tree.busy(includeStorage)) ||
        runtime.busy()
      )
    },
    async browse(parent?: string) {
      verify()
      return files.browse(parent)
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    settings: settingsFor(config, {
      catalog,
      adapter,
      notify,
      verify,
      signal: stopChecks.signal,
      fetcher: options.fetch,
    }),
    attachments: {
      create(input: unknown, locale?: Locale) {
        verify()
        return uploads.create(input as { name?: unknown; mime?: unknown; data?: unknown }, locale)
      },
      content(id: string) {
        verify()
        return uploads.content(id)
      },
    },
    sessions: {
      ...life.methods,
      async create(
        {
          name,
          operationId,
          model,
          thinking,
        }: {
          name: string
          operationId?: string
          model?: string
          thinking?: Thinking
        },
        locale?: Locale,
      ) {
        verify()
        const choice = model === undefined ? undefined : { model, thinking }
        requireThat(choice || thinking === undefined, 'model_required')
        let initial: InitialModel | undefined
        if (!operationId || !catalog.operation(operationId)) {
          const view = config.view(!choice)
          if (choice) resolveModel(config.connection(choice.model), choice.thinking)
          initial = choice ?? { model: view.model ?? 'unconfigured' }
        }
        const { item, repeated } = catalog.create(name, operationId, choice)
        requireThat(item.phase !== 'deleted', 'missing_session')
        requireThat(item.phase !== 'failed', 'creation_failed')
        try {
          return await open(item.id, repeated ? undefined : initial, repeated ? undefined : locale)
        } catch (error) {
          if (repeated || closed || catalog.get(item.id, true).phase !== 'creating') throw error
          // A lost confirmation can follow a successful initial commit. Reopen without
          // permission to initialize anything before treating creation as failed.
          try {
            return await open(item.id)
          } catch (verification) {
            if (!closed) catalog.failCreation(item.id, verification)
            throw error
          }
        }
      },
      async open(key: string) {
        return open(key)
      },
      async incomplete() {
        return catalog.incomplete()
      },
      async list(options?: Listing) {
        const page = catalog.list(options)
        return {
          ...page,
          items: page.items.map((item) => {
            const list = branches(item.id)
            return {
              ...item,
              branches: list,
              ...(item.pinnedBranches && list
                ? {
                    pinnedBranches: item.pinnedBranches.filter((id) =>
                      list.some((branch) => branch.id === id),
                    ),
                  }
                : {}),
            }
          }),
        }
      },
      async operation(key: string) {
        return catalog.operation(key)
      },
      async pin(request: PinChange) {
        verify()
        if (request.branch !== undefined) {
          // Check workspace membership before reading the lightweight index.
          // Pinning an unopened branch must not acquire a session or recover it.
          catalog.get(request.id)
          requireThat(
            branches(request.id)?.some((b) => b.id === request.branch),
            'missing_branches',
          )
        }
        if (catalog.pin(request)) notify()
        return { id: request.id }
      },
      async rename(request: Checked & { name: string }) {
        const item = catalog.rename(request)
        notify()
        return item
      },
    },
    setAccess(next: { readOnly: boolean; allowShell: boolean; approveCommand?: ApproveCommand }) {
      requireThat(!closed, 'closed')
      requireThat(!next.readOnly || !next.allowShell, 'invalid_permissions')
      access.readOnly = next.readOnly
      access.allowShell = next.allowShell
      approveCommand = next.approveCommand
      files.setAccess(next)
      notify()
      // Granting direct commands makes trusted project plugins available without
      // replacing the running session; existing sessions keep their state.
      if (
        options.plugins &&
        trusted &&
        !access.readOnly &&
        !options.allowEffect &&
        !approveCommand &&
        (options.plugins === true || access.allowShell)
      )
        void plugins.restore()
    },
    async close() {
      if (closed) return
      closed = true
      stopChecks.abort()
      listeners.clear()
      try {
        const results = await Promise.allSettled([
          plugins.close(),
          mcp.close(),
          ...[...sessions.keys()].map(dispose),
        ])
        const failed = results.find((x) => x.status === 'rejected')
        if (failed) throw failed.reason
      } finally {
        adapter.forgetContinuations()
        catalog.close()
      }
    },
  }
}
export type App = Awaited<ReturnType<typeof openTrees>>
export type Session = Awaited<ReturnType<App['sessions']['open']>>
