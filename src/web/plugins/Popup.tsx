import { X } from 'lucide-react'
import { type CSSProperties, type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../i18n.tsx'
import { Icon } from '../ui.tsx'

type Point = { left: number; top: number; bottom: number; right: number }
export function Floating({
  anchor,
  close,
  children,
  label,
  focus = true,
  trigger,
}: {
  anchor: Point
  close: () => void
  children: ReactNode
  label: string
  focus?: boolean
  trigger?: HTMLElement | null
}) {
  const tr = useT()
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(close)
  latest.current = close
  const [style, position] = useState<CSSProperties>({ visibility: 'hidden' })
  useLayoutEffect(() => {
    const node = host.current
    if (!node) return
    function place() {
      if (!node) return
      const { offsetWidth: width, offsetHeight: height } = node
      const left = Math.max(8, Math.min(innerWidth - width - 8, anchor.left))
      const top =
        anchor.bottom + height + 12 < innerHeight
          ? anchor.bottom + 5
          : Math.max(8, Math.min(innerHeight - height - 8, anchor.top - height - 5))
      position({ top, left })
    }
    function outside(event: Event) {
      const target = event.target
      if (
        target instanceof Element &&
        !node?.contains(target) &&
        !trigger?.contains(target) &&
        !target.closest('dialog')
      )
        latest.current()
    }
    function dismiss(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.stopPropagation()
        event.preventDefault()
        latest.current()
        trigger?.focus()
      }
    }
    const observer = new ResizeObserver(place)
    observer.observe(node)
    place()
    if (focus)
      requestAnimationFrame(() => {
        if (node.isConnected && !document.querySelector('dialog[open]'))
          node.querySelector<HTMLElement>('button:not(.plugin-popup-close):enabled,input')?.focus()
      })
    document.addEventListener('keydown', dismiss, true)
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      document.removeEventListener('keydown', dismiss, true)
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', place)
    }
  }, [anchor, trigger, focus])
  return createPortal(
    <div className="plugin-popup" aria-label={label} role="dialog" style={style} ref={host}>
      <header className="row">
        <b className="grow">{label}</b>
        <Icon
          className="plugin-popup-close"
          label={tr('plugins.unselect')}
          onClick={() => {
            close()
            trigger?.focus()
          }}
        >
          <X />
        </Icon>
      </header>
      {children}
    </div>,
    document.body,
  )
}

export function Popup({
  label,
  icon,
  children,
  className = '',
  hint,
}: {
  label: string
  icon: ReactNode
  children: (close: () => void) => ReactNode
  className?: string
  hint?: string
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [anchor, set] = useState<DOMRect>()
  const id = useId()
  function close() {
    set(undefined)
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={className}
        title={hint ?? label}
        aria-label={label}
        aria-expanded={!!anchor}
        aria-controls={anchor ? id : undefined}
        onClick={(e) => set(anchor ? undefined : e.currentTarget.getBoundingClientRect())}
      >
        {icon}
      </button>
      {anchor && (
        <Floating anchor={anchor} close={close} trigger={trigger.current} label={label}>
          <div id={id} className="plugin-popup-body">
            {children(close)}
          </div>
        </Floating>
      )}
    </>
  )
}
