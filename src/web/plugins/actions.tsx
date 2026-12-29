import { X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type {
  PluginAction,
  PluginBranch,
  PluginRequest,
  PluginStep,
  TaskReceipt,
} from '../../protocol/plugins.ts'
import { describe, Fault, request, uncertain } from '../client.ts'
import { useT } from '../i18n.tsx'
import { t } from '../locale.ts'
import { Icon, lookup, receiptText, type Site } from '../ui.tsx'
import { readViews } from './catalog.tsx'
import type { InvocationOptions, Workbench } from './context.ts'
import { type Answer, Prompt, type PromptRequest, type Question } from './Prompt.tsx'
import {
  type DraftAnchor,
  invocation,
  type Owner,
  type PluginIntent,
  sameTarget,
  viewKey,
  viewOf,
} from './state.ts'
import { locateItem, verifyDestination } from './target.ts'

export function draftAnchor(site: Site): DraftAnchor | undefined {
  const element = document.querySelector<HTMLTextAreaElement>('.compose > textarea')
  const branch = site.branch?.id
  if (!element || !branch) return
  return { element, branch, draft: site.local.drafts[branch], at: element.selectionStart }
}

function canInsert(site: Site, owner: Owner, anchor?: DraftAnchor): anchor is DraftAnchor {
  return (
    !!anchor &&
    sameTarget(site, owner) &&
    site.branch?.id === anchor.branch &&
    site.online &&
    !site.snapshot?.info.archived &&
    !site.snapshot?.storagePending &&
    site.local.drafts[anchor.branch] === anchor.draft &&
    anchor.element.isConnected &&
    !anchor.element.disabled &&
    anchor.element.value === (anchor.draft?.text ?? '')
  )
}

type Runtime = Pick<Workbench, 'projects' | 'active' | 'show' | 'enter' | 'page' | 'panel'> & {
  site: Site
  location: string
  navigate: (dest: PluginBranch, panel?: Awaited<ReturnType<typeof locateItem>>) => void
}
type Job = { owner: Owner; location: string; controller: AbortController; moved: boolean }

// A different window can populate the first session while a project view
// stays open. Bind those prompts to their actual surface, not the hidden chat.
function position(runtime: Runtime, owner: Owner) {
  if (!owner.target.session && owner.view) {
    const entry = owner.view.slot === 'project' ? runtime.page : runtime.panel
    if (entry?.plugin.instance === owner.plugin.instance && entry.view.id === owner.view.id)
      return viewKey(entry)
  }
  return runtime.location
}
function current(runtime: Runtime, job: Job) {
  const { site, projects, active } = runtime
  const { owner } = job
  const project = projects.get(owner.space.id)
  const catalog =
    owner.target.session &&
    active?.space.id === owner.space.id &&
    (!project || active.views.revision > project.views.revision)
      ? active
      : project
  return (
    job.moved ||
    (site.online &&
      position(runtime, owner) === job.location &&
      catalog?.space.grant === owner.space.grant &&
      catalog?.views.plugins.some((p) => p.instance === owner.plugin.instance))
  )
}

function post(owner: Owner, body: PluginAction, signal?: AbortSignal) {
  return request<PluginStep>(owner.space, '/plugins/action', body, signal)
}

export function useActions(runtime: Runtime) {
  const live = useRef(runtime)
  const jobs = useRef(new Set<Job>())
  const active = useRef<Question | undefined>(undefined)
  const [question, show] = useState<Question>()
  const [receipt, delivered] = useState<{ value: TaskReceipt; project: string }>()
  const tr = useT()
  useLayoutEffect(() => {
    live.current = runtime
    for (const job of jobs.current) if (!current(runtime, job)) job.controller.abort()
  })
  useLayoutEffect(() => {
    const running = jobs.current
    // Navigation can discard the document without unmounting this workbench.
    // Abort only the request IDs owned by this window, including an unanswered prompt.
    function cancelPending() {
      for (const job of running) job.controller.abort()
    }
    window.addEventListener('pagehide', cancelPending)
    return () => {
      window.removeEventListener('pagehide', cancelPending)
      cancelPending()
    }
  }, [])

  async function execute(
    owner: Owner,
    intent: PluginIntent,
    options: InvocationOptions = {},
  ): Promise<PluginStep> {
    const job: Job = {
      owner,
      location: position(runtime, owner),
      controller: new AbortController(),
      moved: false,
    }
    const { signal } = job.controller
    options.signal?.throwIfAborted()
    if (!current(live.current, job)) throw new Fault('stale_action', 409)
    const anchor = options.anchor ?? draftAnchor(live.current.site)
    const initial = invocation(owner)
    const check = () => {
      signal.throwIfAborted()
      if (!current(live.current, job)) throw new Fault('stale_action', 409)
    }
    function cancel() {
      if (!job.moved) job.controller.abort()
    }
    function stop() {
      if (active.current?.id === initial.requestId) active.current.answer({ cancelled: true })
      post(owner, { ...initial, kind: 'cancel' }).catch(() => {})
    }
    function ask(prompt: PromptRequest): Promise<Answer> {
      check()
      if (active.current) {
        live.current.site.notify(t('plugins.other'))
        return Promise.resolve({ cancelled: true })
      }
      return new Promise((resolve) => {
        const item: Question = {
          id: initial.requestId,
          owner,
          request: prompt,
          answer: (result) => {
            if (active.current !== item) return
            active.current = undefined
            show(undefined)
            resolve(result)
          },
          visit: (origin) => {
            if (active.current !== item || !current(live.current, job)) return
            job.moved = true
            live.current.enter(origin)
            item.answer({ value: { opened: true } })
          },
        }
        active.current = item
        show(item)
      })
    }
    async function enter(prompt: Extract<PluginRequest, { kind: 'enter' }>): Promise<Answer> {
      const { target, origin, item, directory } = prompt
      const folder = () => live.current.site.directory.folders.find((f) => f.space.id === target.project)
      if (!folder() && live.current.site.directory.managed && live.current.site.space.canOpen) {
        const result = await ask({ kind: 'reopen', project: target.project, directory })
        if (!result.value) return { value: { opened: false, reason: 'cancelled' } }
      }
      check()
      const destination = folder()?.space
      if (!destination) {
        live.current.site.notify(t('plugins.unsupported'))
        return { value: { opened: false, reason: 'unavailable' } }
      }
      try {
        const snapshot = await verifyDestination(destination, target, origin, signal)
        check()
        const panel = await locateItem(destination, target, owner.plugin.id, item, signal)
        check()
        const latest = folder()
        if (
          !latest ||
          latest.space.grant !== destination.grant ||
          ![...latest.active, ...latest.archive].some((s) => s.id === target.session)
        )
          throw new Fault('stale_action', 409)
        job.moved = true
        live.current.navigate(target, panel)
        return {
          value: {
            opened: true,
            project: destination.id,
            session: target.session,
            branch: target.branch,
            readOnly: snapshot.info.archived,
          },
        }
      } catch (e) {
        check()
        live.current.site.notify(item ? t('plugins.missingItem') + ' ' + describe(e) : describe(e))
        return { value: { opened: false, reason: e instanceof Fault ? e.message : 'unavailable' } }
      }
    }
    async function respond(prompt: PluginRequest): Promise<Answer> {
      check()
      const { site } = live.current
      switch (prompt.kind) {
        case 'notify':
          site.notify(prompt.text)
          return { value: true }
        case 'open': {
          const entry = viewOf(owner, prompt.view)
          const opened = !!entry && live.current.show(entry)
          if (opened) job.moved = true
          return { value: opened ? { opened: true } : { opened: false, reason: 'unavailable' } }
        }
        case 'enter':
          return enter(prompt)
        case 'insert': {
          if (canInsert(site, owner, anchor)) {
            const response = await ask(prompt)
            check()
            if (!response.value) return { value: { inserted: false, reason: 'cancelled' } }
            const here = live.current.site
            if (canInsert(here, owner, anchor)) {
              const { element, branch, at } = anchor
              here.dispatch({ type: 'insert', branch, at, text: prompt.text })
              requestAnimationFrame(() => {
                if (!element.isConnected) return
                element.focus()
                element.setSelectionRange(at + prompt.text.length, at + prompt.text.length)
              })
              return { value: { inserted: true } }
            }
          }
          site.notify(t('plugins.draftChanged'))
          return { value: { inserted: false, reason: 'draft_changed' } }
        }
        case 'task': {
          const response = await ask(prompt)
          const value = response.value as TaskReceipt | undefined
          if (
            value?.session &&
            value.branch &&
            (value.status === 'written' || value.status === 'queued')
          ) {
            delivered({ value, project: owner.space.id })
          }
          return response
        }
        default:
          return ask(prompt)
      }
    }
    jobs.current.add(job)
    options.signal?.addEventListener('abort', cancel)
    signal.addEventListener('abort', stop, { once: true })
    try {
      // A generic branch-row action has no rendered state. Resolve its exact
      // initial version once, never replacing the version of an editable view.
      if (owner.target.branch && owner.version === undefined && intent.kind === 'action') {
        const catalog = await readViews(owner.space, owner.target, signal)
        const entry = catalog.plugins.find((p) => p.instance === owner.plugin.instance)
        if (!entry) throw new Fault('stale_action', 409)
        initial.version = entry.stateVersion ?? null
        check()
      }
      let step = await post(owner, { ...initial, ...intent }, signal)
      while (step.kind === 'prompt') {
        const reply = await respond(step.request)
        check()
        step = await post(owner, { ...initial, kind: 'reply', token: step.token, ...reply }, signal)
      }
      check()
      return step
    } catch (e) {
      if (!signal.aborted && uncertain(e)) runtime.site.notify(tr('plugins.unknown'))
      throw e
    } finally {
      jobs.current.delete(job)
      options.signal?.removeEventListener('abort', cancel)
      signal.removeEventListener('abort', stop)
    }
  }
  const folder = runtime.site.directory.folders.find((f) => f.space.id === receipt?.project)
  const row =
    folder && [...folder.active, ...folder.archive].find((s) => s.id === receipt?.value.session)
  const { session, branch, status } = receipt?.value ?? {}
  const dialogs = (
    <>
      {question && <Prompt key={question.id} question={question} />}
      {receipt && session && branch && (status === 'queued' || status === 'written') && (
        <div className="plugin-receipt" role="status">
          <span>
            {tr('plugins.taskResult', {
              branch: lookup({ branches: row?.branches ?? [] }, branch),
              status: receiptText({ state: status }),
            })}
          </span>
          <button
            type="button"
            disabled={!row || !runtime.site.online}
            onClick={async () => {
              if (!folder) return
              const target = { project: receipt.project, session, branch }
              try {
                await verifyDestination(folder.space, target)
                if (live.current.location !== runtime.location) return
                delivered(undefined)
                live.current.enter(target)
              } catch (e) {
                runtime.site.notify(describe(e))
              }
            }}
          >
            {tr('plugins.enter')}
          </button>
          <Icon label={tr('common.close')} onClick={() => delivered(undefined)}>
            <X />
          </Icon>
        </div>
      )}
    </>
  )
  return { execute, dialogs }
}
