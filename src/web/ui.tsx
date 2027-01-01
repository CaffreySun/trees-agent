import { Check, ChevronDown, Copy, Ellipsis, LoaderCircle, X } from 'lucide-react'
import {
  type MouseEvent as ActionEvent,
  createContext,
  type Dispatch,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { Action, Delivery, Input } from '../core/index.ts'
import type { Accepted, CommandBody, ControlBody, Snapshot } from '../protocol/index.ts'
import { describe, Fault } from './client.ts'
import { useT } from './i18n.tsx'
import type { Directory } from './live.ts'
import { providerLabel, t } from './locale.ts'
import type { CompressionNotice } from './state/compression.ts'
import type { initial, input } from './state/input.ts'
import type {
  Appearance,
  Branch,
  Connection,
  EditTarget,
  GlobalSettings,
  Language,
  PickRange,
  Position,
  Segment,
  Space,
} from './types.ts'

export interface Site {
  directory: Directory
  approvals: {
    pending: (space: Space) => string[]
    complete: (space: Space, ref: string) => void
  }
  space: Space
  online: boolean
  snapshot?: Snapshot
  branch?: Branch
  session: string
  left: boolean
  setLeft: (show: boolean) => void
  go: (workspace: string, session?: string, branch?: string, compose?: boolean) => void
  openingOrigin?: Position
  afterDelete: (session: string) => void
  projectSettings: (target: Space, initial?: 'project' | 'models') => void
  refresh: () => void
  notify: (message: string | CompressionNotice) => void
  local: typeof initial
  dispatch: Dispatch<Parameters<typeof input>[1]>
  lastBranch: Record<string, string>
}
export const SiteContext = createContext<Site | null>(null)
export type SettingsRoute = 'appearance' | 'models' | { model: string; focusCapacity?: boolean }
export const SettingsLauncher = createContext<{
  available: boolean
  show: (route?: SettingsRoute) => void
} | null>(null)
export function useSettingsLauncher() {
  const launcher = useContext(SettingsLauncher)
  if (!launcher) throw Error('no settings launcher')
  return launcher
}
type GlobalSite = Pick<Site, 'online' | 'refresh'> & {
  space: GlobalSettings
  preview: (value?: Appearance['value']) => void
  applied: (appearance: Appearance) => void
  appliedLanguage: (language: Language) => void
}
export const GlobalSettingsContext = createContext<GlobalSite | null>(null)
export function useHasSettings() {
  return useContext(GlobalSettingsContext) !== null
}
export function useSettings() {
  const settings = useContext(GlobalSettingsContext)
  if (!settings) throw Error('no global settings')
  return settings
}
type ProjectSite = Pick<Site, 'space' | 'online' | 'refresh'>
export const ProjectSettingsContext = createContext<ProjectSite | null>(null)
export function useProjectSettings() {
  const settings = useContext(ProjectSettingsContext)
  if (!settings) throw Error('no project settings target')
  return settings
}
export function useSite() {
  const s = useContext(SiteContext)
  if (!s) throw Error('no workspace')
  return s
}
type Intent<C = ControlBody> = C extends unknown ? Omit<C, 'branch' | 'guard'> : never
export interface TreeContextValue {
  snapshot: Snapshot
  branch: Branch
  writable: boolean
  base: string
  space: Space
  read: <T>(body: object, signal?: AbortSignal) => Promise<T>
  command: (cmd: CommandBody, id?: string, epoch?: string) => Promise<Accepted>
  control: (cmd: Intent, b?: Branch) => Promise<Accepted>
  inspect: (query: Inspect) => void
  edit: (what: EditTarget, range?: PickRange, branch?: Branch) => void
  visit: (branch: string) => void
  refresh: () => void
}
export type Inspect =
  | {
      kind: 'source'
      branch: string
      source: string
      record?: string | null
      title?: string
      segment?: string
    }
  | { kind: 'locations' | 'original'; record: string }
  | { kind: 'turn'; record: string }
  | { kind: 'delivery'; messageId: string }
  | { kind: 'range'; source: string }
  | { kind: 'result'; record: string; result: string; start?: number; end?: number }
  | { kind: 'replacements'; branch: string }
export const TreeContext = createContext<TreeContextValue | null>(null)
export function useTree() {
  const value = useContext(TreeContext)
  if (!value) throw Error('no session')
  return value
}
export function action(b: Branch, kind: Action['kind'], target?: string) {
  return b.actions.find((a) => a.kind === kind && a.target === target)
}
export function guarded(b: Branch, cmd: Intent): CommandBody {
  const target = 'messageId' in cmd ? cmd.messageId : 'jobId' in cmd ? cmd.jobId : undefined
  const allowed = action(b, cmd.kind, target)
  if (!allowed) throw new Fault('stale_action', 409)
  return { ...cmd, branch: b.id, guard: allowed.guard }
}
export function lookup(
  s: {
    branches: Pick<Branch, 'id' | 'name'>[]
    deletedBranches?: { id: string; name: string }[]
  },
  key?: string,
) {
  const b = s.branches.find((x) => x.id === key)
  if (!b) {
    const gone = s.deletedBranches?.find((x) => x.id === key)
    return gone ? t('common.branch.deleted', { name: gone.name }) : t('common.branch.unknown')
  }
  return s.branches.some((x) => x.id !== b.id && x.name === b.name)
    ? t('common.format.join', { left: b.name, right: b.id.slice(0, 6) })
    : b.name
}
export const short = (s?: string | null) => s?.slice(0, 8) ?? t('common.branch.origin')
export function recordCount(rows: Segment[]) {
  return t('common.records.count', { count: rows.reduce((count, row) => count + row.count, 0) })
}
export function contextLabels(s: Snapshot, rows: Segment[]) {
  const totals = new Map<string, number>()
  const labels = rows.map((row) => {
    const tag =
      row.kind === 'summary'
        ? row.automatic
          ? t('common.context.autoSummary')
          : t('common.context.summary')
        : row.kind === 'response'
          ? t('common.context.reply')
          : row.from
            ? t('common.context.from', { branch: lookup(s, row.from) })
            : ''
    const text = row.preview.replace(/\s+/gu, ' ')
    const title = tag ? tag + ' · ' + text : text
    const chars = Array.from(title)
    const choice = chars.length > 36 ? chars.slice(0, 35).join('') + '…' : title
    totals.set(choice, (totals.get(choice) ?? 0) + 1)
    return { tag, text, choice }
  })
  // Repeated prompts and truncated options still need distinct names in a range picker.
  const seen = new Map<string, number>()
  return labels.map(({ tag, text, choice }) => {
    const count = totals.get(choice) ?? 1
    const index = (seen.get(choice) ?? 0) + 1
    seen.set(choice, index)
    const occurrence = count > 1 ? index + '/' + count : ''
    return { tag, text, choice: occurrence ? occurrence + ' · ' + choice : choice }
  })
}
export const lastName = (path: string) => path.split(/[\\/]/).at(-1) || path
export function modelName(space: Space, m: Connection, showAlias = false) {
  const shared = space.connections.some(
    (x) => x.id !== m.id && x.provider === m.provider && x.model === m.model,
  )
  if (shared) {
    if (m.preset) return t('common.model.preset', { model: m.model })
    return m.id === m.model
      ? t('common.model.custom', { id: m.id })
      : t('common.model.customNamed', { id: m.id, model: m.model })
  }
  return showAlias && !m.preset && m.id !== m.model
    ? t('common.format.join', { left: m.model, right: m.id })
    : m.model
}
export function modelTitle(space: Space, id?: string) {
  if (!id || id === 'unconfigured') return t('common.model.choose')
  const m = space.connections.find((x) => x.id === id)
  if (!m) return t('common.model.unconfigured', { id })
  const title = providerLabel(m.provider) + ' / ' + modelName(space, m, true)
  return m.available ? title : t('common.model.missingKey', { title })
}
export function receiptText(m: Pick<Delivery, 'state' | 'receivedAs'>) {
  return m.state === 'queued'
    ? t('common.receipt.queued')
    : m.state === 'cancelled'
      ? t('common.receipt.cancelled')
      : m.receivedAs === 'reference'
        ? t('common.receipt.reference')
        : t('common.receipt.written')
}
export function Status({ branch: b }: { branch: Branch }) {
  const tr = useT()
  const names: Record<string, string> = {
    running: tr('common.status.running'),
    waiting: tr('common.status.waiting'),
    stopped: tr('common.status.stopped'),
    idle: tr('common.status.idle'),
  }
  return (
    <span className={'status ' + b.state}>
      {b.state === 'running' ? <LoaderCircle size={12} className="spin" /> : <span className="dot" />}
      {names[b.state]}
    </span>
  )
}
export function Mark({ mini = false }: { mini?: boolean }) {
  return (
    <span className={'mark' + (mini ? ' mini' : '')}>
      <img src="/icon.svg" alt="" width={mini ? 21 : 27} height={mini ? 21 : 27} />
      {!mini && 'Trees'}
    </span>
  )
}
export function Icon({
  label,
  children,
  onClick,
  disabled = false,
  active = false,
  className = '',
}: {
  label: string
  children: ReactNode
  onClick: (event: ActionEvent<HTMLButtonElement>) => void
  disabled?: boolean
  active?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      className={'icon ' + className + (active ? ' selected' : '')}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
export function CopyText({ text, label }: { text: string; label?: string }) {
  const tr = useT()
  const [state, set] = useState<'idle' | 'copied' | 'failed'>('idle')
  const shown =
    state === 'copied'
      ? tr('common.copied')
      : state === 'failed'
        ? tr('common.copyFailed')
        : (label ?? tr('common.copy'))
  return (
    <Icon
      label={shown}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set('copied')
        } catch {
          set('failed')
        }
        window.setTimeout(() => set('idle'), 1500)
      }}
    >
      {state === 'copied' ? <Check /> : <Copy />}
    </Icon>
  )
}
type Dlg = { open: (element: ReactNode) => void; close: () => void; clear: () => void }
const Stack = createContext<Dlg | null>(null)
export function useDialogs() {
  const value = useContext(Stack)
  if (!value) throw Error('no dialog host')
  return value
}
export function useStack(scope?: string) {
  type Item = { key: string; window: ReactNode }
  const [{ owner, stack }, update] = useState<{ owner?: string; stack: Item[] }>({
    owner: scope,
    stack: [],
  })
  // Clear session-owned dialogs without remounting the project page and panel.
  // A late callback from the former session cannot change the new stack.
  if (owner !== scope) update({ owner: scope, stack: [] })
  function set(change: (stack: Item[]) => Item[]) {
    update((current) =>
      current.owner === scope ? { owner: scope, stack: change(current.stack) } : current,
    )
  }
  function open(window: ReactNode) {
    const key = crypto.randomUUID()
    set((list) => [...list, { key, window }])
  }
  function close() {
    set((list) => list.slice(0, -1))
  }
  function clear() {
    set(() => [])
  }
  return { stack, open, close, clear }
}
export function Dialogs({
  children,
  layer,
  scope,
  onDismiss,
}: {
  children: ReactNode
  scope?: string
  layer?: ReturnType<typeof useStack>
  onDismiss?: () => void
}) {
  const local = useStack(scope)
  const { stack, open, close, clear } = layer ?? local
  return (
    <Stack.Provider value={{ open, close: !stack.length && onDismiss ? onDismiss : close, clear }}>
      {children}
      {stack.map((item) => (
        <div className="overlay-layer" key={item.key}>
          {item.window}
        </div>
      ))}
    </Stack.Provider>
  )
}
// A docked panel becomes a drawer at the same breakpoint as its veil in layout.css.
export function useDrawer(maxWidth: number) {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const panel = ref.current
    const host = panel?.parentElement
    if (!panel || !host) return
    const narrow = matchMedia('(max-width: ' + maxWidth + 'px)')
    const covered = new Set<HTMLElement>()
    let previous: Element | null = null
    const shield = () => {
      // The loading placeholder can be replaced by the conversation while open.
      for (const item of host.querySelectorAll<HTMLElement>(':scope > main, :scope > aside')) {
        if (item === panel || item.inert) continue
        item.inert = true
        covered.add(item)
      }
    }
    const observer = new MutationObserver(shield)
    function release() {
      observer.disconnect()
      for (const item of covered) item.inert = false
      covered.clear()
    }
    const adapt = () => {
      if (!narrow.matches) return release()
      previous = document.activeElement
      shield()
      observer.observe(host, { childList: true })
      if (!panel.contains(previous)) panel.focus()
    }
    adapt()
    narrow.addEventListener('change', adapt)
    return () => {
      narrow.removeEventListener('change', adapt)
      release()
      if (narrow.matches && previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [maxWidth])
  return ref
}

export function Modal({
  title,
  children,
  submit,
  onSubmit,
  disabled = false,
  wide = false,
  medium = false,
  danger = false,
  foot,
  back,
  contentRef,
  onContentScroll,
}: {
  title: string
  children: ReactNode
  submit?: string
  onSubmit?: () => Promise<unknown>
  disabled?: boolean
  wide?: boolean
  medium?: boolean
  danger?: boolean
  foot?: ReactNode
  back?: string
  contentRef?: RefObject<HTMLDivElement | null>
  onContentScroll?: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const { close } = useDialogs()
  const tr = useT()
  const label = useId()
  const [busy, set] = useState(false),
    [error, fail] = useState('')
  // Close before React detaches the dialog so the browser can restore focus.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.showModal()
    el.querySelector<HTMLElement>('[data-focus]')?.focus()
    return () => {
      el.close()
    }
  }, [])
  const cancel = () => {
    if (!busy) close()
  }
  return (
    <dialog
      ref={ref}
      aria-labelledby={label}
      className={'modal' + (wide ? ' wide' : medium ? ' medium' : '')}
      onCancel={(e) => {
        e.preventDefault()
        cancel()
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy || disabled || !onSubmit) return
          set(true)
          fail('')
          try {
            const result = await onSubmit()
            if (result !== false && ref.current) close()
          } catch (err) {
            fail(describe(err))
          } finally {
            set(false)
          }
        }}
      >
        <header>
          <h2 id={label}>{title}</h2>
          <Icon label={tr('common.close')} disabled={busy} onClick={cancel}>
            <X />
          </Icon>
        </header>
        <div className="modal-content" ref={contentRef} onScroll={onContentScroll}>
          {children}
        </div>
        {error && (
          <p className="notice negative" role="alert">
            {error}
          </p>
        )}
        {(submit || foot) && (
          <footer>
            {foot}
            <span className="grow" />
            <button type="button" className="secondary" disabled={busy} onClick={cancel}>
              {back ?? tr('common.cancel')}
            </button>
            {submit && (
              <button
                type="submit"
                className={danger ? 'danger' : 'primary'}
                disabled={busy || disabled}
              >
                {busy ? (
                  <>
                    <LoaderCircle className="spin" />
                    {tr('common.processing')}
                  </>
                ) : (
                  submit
                )}
              </button>
            )}
          </footer>
        )}
      </form>
    </dialog>
  )
}
export function Menu({
  label,
  children,
  icon,
  hint,
}: {
  label: string
  children: ReactNode
  icon?: ReactNode
  hint?: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, set] = useState(false)
  useEffect(() => {
    if (!visible) return
    const click = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) set(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && ref.current) {
        set(false)
        ref.current.querySelector('button')?.focus()
      }
    }
    const picked = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        ref.current?.contains(event.target) &&
        event.target.closest('.menu-body button')
      )
        set(false)
    }
    document.addEventListener('click', picked)
    document.addEventListener('pointerdown', click)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('click', picked)
      document.removeEventListener('pointerdown', click)
      document.removeEventListener('keydown', key)
    }
  }, [visible])
  return (
    <div className="menu" ref={ref}>
      <button
        type="button"
        aria-expanded={visible}
        onClick={() => set((v) => !v)}
        aria-label={label}
        title={hint ? undefined : label}
      >
        {icon ?? (
          <>
            <Ellipsis />
            {label}
            <ChevronDown size={12} />
          </>
        )}
      </button>
      {visible ? <div className="menu-body">{children}</div> : hint}
    </div>
  )
}
export function Load({ error }: { error?: string }) {
  const tr = useT()
  return (
    <p className={error ? 'negative' : 'muted'} role="status">
      {error ?? tr('common.reading')}
    </p>
  )
}
export function TextArea({
  value,
  set,
  label,
  placeholder,
  focus = false,
  required = false,
}: {
  value: string
  set: (x: string) => void
  label: string
  placeholder?: string
  focus?: boolean
  required?: boolean
}) {
  return (
    <label className="field">
      {label}
      <textarea
        value={value}
        data-focus={focus || undefined}
        onChange={(e) => set(e.target.value)}
        rows={3}
        placeholder={placeholder}
        required={required}
      />
    </label>
  )
}
export function Meta({ input }: { input: Input }) {
  const { snapshot: s, space } = useTree()
  if (!input.skills?.length && !input.mentions?.length) return null
  return (
    <div className="chips">
      {input.skills?.map((key) => (
        <span key={key}>/ {space.skills.find((x) => x.id === key)?.name ?? key.split('@')[0]}</span>
      ))}
      {input.mentions?.map((m) => (
        <span key={m.id + '/' + m.span?.[0]}>@ {m.kind === 'branch' ? lookup(s, m.id) : m.id}</span>
      ))}
    </div>
  )
}
