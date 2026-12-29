import { useLayoutEffect, useRef, useState } from 'react'
import type { PluginStep } from '../../protocol/plugins.ts'
import { describe, Fault } from '../client.ts'
import { useT } from '../i18n.tsx'
import { usePlugins } from './context.ts'
import type { DraftAnchor, Owner, PluginIntent } from './state.ts'

export function useOperation() {
  const { execute } = usePlugins()
  const tr = useT()
  const pending = useRef<AbortController | null>(null)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [result, set] = useState<PluginStep>()
  const [stale, mark] = useState(false)
  useLayoutEffect(
    () => () => {
      pending.current?.abort()
    },
    [],
  )
  async function run(owner: Owner, intent: PluginIntent, anchor?: DraftAnchor) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    wait(true)
    fail('')
    mark(false)
    try {
      const step = await execute(owner, intent, { anchor, signal: controller.signal })
      if (!controller.signal.aborted) {
        set(step)
        return step
      }
    } catch (e) {
      if (controller.signal.aborted) return
      const conflict = e instanceof Fault && e.message === 'stale_plugin_version'
      mark(conflict)
      fail(conflict ? tr('plugins.changed') : describe(e))
    } finally {
      pending.current = null
      wait(false)
    }
  }
  return {
    run,
    busy,
    error,
    stale,
    result,
    clear: () => {
      set(undefined)
      mark(false)
      fail('')
    },
    cancel: () => pending.current?.abort(),
  }
}
