import { useLayoutEffect, useRef, useState } from 'react'
import type { PluginButton, PluginCard } from '../../protocol/plugins.ts'
import { describe, Fault, request } from '../client.ts'
import { useT } from '../i18n.tsx'
import { usePlugins } from './context.ts'
import type { Owner } from './state.ts'

type Options = {
  data: unknown
  actions: PluginButton[]
  readOnly: boolean
  action: (id: string, data?: unknown) => void
  state: Record<string, unknown>
}
type Component = { update?: (options: Options) => void; dispose?: () => void }
type Mount = (host: HTMLElement, options: Options) => Component | (() => void) | undefined
type Input = {
  owner: Owner
  card: PluginCard
  memoryKey: string
  onAction?: (button: PluginButton, version?: string | null) => void
}

export function CustomCard(props: Input) {
  const { owner, card, memoryKey } = props
  const { component, style } = card
  const { id, grant } = owner.space
  const { instance } = owner.plugin
  const tr = useT()
  const node = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const { memory } = usePlugins()
  const state = memory(memoryKey, instance)
  const [problem, fail] = useState('')
  const refresh = useRef<(() => void) | undefined>(undefined)

  useLayoutEffect(() => {
    const host = node.current
    if (!component || !host) return
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    const controller = new AbortController()
    const { signal } = controller
    const urls: string[] = []
    const mount = document.createElement('div')
    let componentApi: Component | undefined
    let generation = 0
    let previous = ''
    let trusted: Event | undefined
    let edit: { version?: string | null } | undefined
    let dragging = false
    fail('')
    function dispose() {
      generation++
      try {
        componentApi?.dispose?.()
      } catch {
        if (!signal.aborted) fail(tr('plugins.cleanup', { reason: latest.current.owner.plugin.name }))
      }
      componentApi = undefined
      mount.replaceChildren()
    }
    function asset(path: string) {
      return request<{ text: string }>({ id, grant }, '/plugins/asset', { instance, path }, signal)
    }
    function url(text: string, type: string) {
      const value = URL.createObjectURL(new Blob([text], { type }))
      urls.push(value)
      return value
    }

    // Keep the version the user actually touched, including during a drag.
    // A refresh cannot turn an already-started edit into a new transaction.
    function interact(event: Event) {
      if (!event.isTrusted || !host?.isConnected) return
      if (event.type === 'dragstart') dragging = true
      if (event.type === 'dragend' || event.type === 'drop') dragging = false
      if (!edit && ['pointerdown', 'input', 'keydown', 'dragstart', 'click'].includes(event.type)) {
        edit = { version: latest.current.owner.version }
      }
      trusted = event
      window.setTimeout(() => {
        if (trusted === event) trusted = undefined
        if (
          (event.type === 'click' || event.type === 'dragend' || event.type === 'drop') &&
          !dragging &&
          !root.activeElement?.matches('input,textarea,[contenteditable]')
        ) {
          edit = undefined
          if (!signal.aborted) refresh.current?.()
        }
      })
    }
    for (const type of [
      'pointerdown',
      'click',
      'keydown',
      'input',
      'change',
      'submit',
      'dragstart',
      'drop',
      'dragend',
    ]) {
      root.addEventListener(type, interact, { capture: true, signal })
    }
    async function load() {
      const [script, css] = await Promise.all([
        asset(component as string),
        style ? asset(style) : undefined,
      ])
      signal.throwIfAborted()
      if (css) {
        const link = document.createElement('link')
        link.rel = 'stylesheet'
        link.href = url(css.text, 'text/css')
        root.append(link)
      }
      const module = await import(url(script.text, 'text/javascript'))
      signal.throwIfAborted()
      if (typeof module.default !== 'function') throw Error(tr('plugins.invalidComponent'))
      const render: Mount = module.default
      root.append(mount)
      function update() {
        if (signal.aborted || !host?.isConnected) return
        const { card, onAction } = latest.current
        const signature = JSON.stringify([card.data, card.actions, !!onAction])
        if (signature === previous) return
        const patch = componentApi?.update
        if (previous && dragging) return
        if (!patch) {
          if (previous && edit) return
          dispose()
        }
        previous = signature
        const token = generation
        const options: Options = {
          data: structuredClone(card.data),
          state,
          actions: structuredClone(card.actions ?? []),
          readOnly: !onAction,
          action: (id, data) => {
            if (
              !onAction ||
              !trusted?.eventPhase ||
              token !== generation ||
              signal.aborted ||
              !host?.isConnected
            )
              return
            const current = latest.current
            const button = current.card.actions?.find((b) => b.id === id)
            if (button?.disabled || !current.onAction) return
            trusted = undefined
            const version = edit ? edit.version : current.owner.version
            edit = undefined
            current.onAction(
              { ...button, id, label: button?.label ?? id, data: data ?? button?.data },
              version,
            )
          },
        }
        if (patch) componentApi?.update?.(options)
        else {
          const result = render(mount, options)
          componentApi = typeof result === 'function' ? { dispose: result } : result
        }
      }
      refresh.current = () => {
        try {
          update()
        } catch (e) {
          failed(e)
        }
      }
      update()
      host?.setAttribute('data-loaded', '')
    }
    function failed(error: unknown) {
      host?.removeAttribute('data-loaded')
      if (signal.aborted) return
      refresh.current = undefined
      dispose()
      fail(
        error instanceof Fault
          ? describe(error)
          : error instanceof Error
            ? error.message
            : tr('plugins.invalidComponent'),
      )
    }
    load().catch(failed)
    return () => {
      controller.abort()
      refresh.current = undefined
      dispose()
      root.replaceChildren()
      host.removeAttribute('data-loaded')
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [component, style, instance, id, grant, state, tr])
  useLayoutEffect(() => {
    refresh.current?.()
  })
  return (
    <>
      <div className="plugin-component" ref={node} />
      {problem && (
        <p className="negative" role="alert">
          {tr('plugins.componentFailed', { reason: problem })}
        </p>
      )}
    </>
  )
}
