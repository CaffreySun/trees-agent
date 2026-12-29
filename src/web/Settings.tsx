import { Languages, Palette, Plug, Puzzle, Settings2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { type LanguagePreference, localeNames, locales, resolveLocale } from '../i18n/index.ts'
import { browserLogin, describe, disconnect, globalRequest } from './client.ts'
import { GlobalMcpSettings } from './GlobalMcp.tsx'
import { useT } from './i18n.tsx'
import { browserLanguages } from './locale.ts'
import { EditModel, Models } from './Models.tsx'
import { GlobalPlugins } from './plugins/GlobalPlugins.tsx'
import { type SettingsSection, SettingsTabs } from './SettingsTabs.tsx'
import type { Appearance, Language } from './types.ts'
import { Modal, type SettingsRoute, useDialogs, useHasSettings, useSettings } from './ui.tsx'

type Style = Appearance['value']
const fonts = [
  'monospace',
  'Menlo',
  'Monaco',
  'SF Mono',
  'Consolas',
  'Courier New',
  'Cascadia Code',
  'Fira Code',
  'JetBrains Mono',
  'Source Code Pro',
  'DejaVu Sans Mono',
  'Ubuntu Mono',
]
const themes = {
  auto: 'models.settings.appearance.themeAuto',
  light: 'models.settings.appearance.themeLight',
  dark: 'models.settings.appearance.themeDark',
} as const
function available(font: string) {
  if (font === 'monospace') return true
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return false
  const width = (fallback: string, text: string) => {
    ctx.font = '30px "' + font + '",' + fallback
    return ctx.measureText(text).width
  }
  return (
    width('serif', 'iiii') === width('sans-serif', 'iiii') &&
    width('serif', 'iiii') === width('serif', 'MMMM')
  )
}
function AppearanceTab() {
  const tr = useT()
  const { space, refresh, preview, applied, online } = useSettings()
  const base = space.appearance
  const [local, set] = useState<Style>(),
    [error, fail] = useState(''),
    [writing, busy] = useState(false)
  const version = useRef(base.revision),
    next = useRef<Style | 'reset' | undefined>(undefined),
    running = useRef(false)
  const style = local ?? base.value
  const [menu] = useState(() => fonts.filter(available))
  const [custom, font] = useState('')
  useEffect(() => () => preview(), [preview])
  useEffect(() => {
    if (!running.current && base.revision >= version.current) {
      version.current = base.revision
      set(undefined)
      preview()
    }
  }, [base.revision, preview])
  async function change(value: Style | 'reset') {
    next.current = value
    if (value !== 'reset') {
      set(value)
      preview(value)
    }
    if (running.current) return
    running.current = true
    busy(true)
    fail('')
    try {
      while (next.current) {
        const value = next.current
        next.current = undefined
        const saved = await globalRequest<Appearance>(
          space,
          '/appearance',
          { value, revision: version.current },
          undefined,
          'PUT',
        )
        version.current = saved.revision
        applied(saved)
        if (!next.current) {
          set(undefined)
          preview()
        }
      }
    } catch (e) {
      next.current = undefined
      fail(describe(e))
      set(undefined)
      preview()
    } finally {
      running.current = false
      busy(false)
      refresh()
    }
  }
  const px = (kind: 'code' | 'text') => (
    <label className="field">
      {tr('models.settings.appearance.fontSize')}
      <select
        value={style[kind].px}
        onChange={(e) => change({ ...style, [kind]: { ...style[kind], px: Number(e.target.value) } })}
      >
        {Array.from({ length: 11 }, (_, i) => i + 12).map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <fieldset className="settings-fields" disabled={!online}>
      <legend>{tr('models.settings.appearance.theme')}</legend>
      <div className="switches">
        {(['auto', 'light', 'dark'] as const).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={style.theme === k}
            onClick={() => change({ ...style, theme: k })}
          >
            {tr(themes[k])}
          </button>
        ))}
      </div>
      <div className="row field-row">
        <label className="field grow">
          {tr('models.settings.appearance.textFont')}
          <select
            value={style.text.font}
            onChange={(e) =>
              change({
                ...style,
                text: { ...style.text, font: e.target.value as Style['text']['font'] },
              })
            }
          >
            <option value="system">{tr('models.settings.appearance.fontSystem')}</option>
            <option value="sans">{tr('models.settings.appearance.fontSans')}</option>
            <option value="serif">{tr('models.settings.appearance.fontSerif')}</option>
          </select>
        </label>
        {px('text')}
      </div>
      <div className="row field-row">
        <label className="field grow">
          {tr('models.settings.appearance.codeFont')}
          <select
            value={style.code.font}
            onChange={(e) => change({ ...style, code: { ...style.code, font: e.target.value } })}
          >
            {[...new Set([...menu, style.code.font])].map((k) => (
              <option key={k} value={k}>
                {k === 'monospace' ? tr('models.settings.appearance.systemMonospace') : k}
              </option>
            ))}
          </select>
        </label>
        {px('code')}
      </div>
      {!available(style.code.font) && <small>{tr('models.settings.appearance.missingFont')}</small>}
      <details>
        <summary>{tr('models.settings.appearance.otherFont')}</summary>
        <div className="row">
          <input
            aria-label={tr('models.settings.appearance.fontName')}
            value={custom}
            onChange={(e) => font(e.target.value)}
          />
          <button
            type="button"
            className="secondary"
            disabled={!custom || !available(custom)}
            onClick={() => change({ ...style, code: { ...style.code, font: custom } })}
          >
            {tr('models.settings.appearance.apply')}
          </button>
        </div>
      </details>
      <section className="setting reading">
        {tr('models.settings.appearance.sample')}
        <pre>
          <code>const next = page + 1</code>
        </pre>
      </section>
      <div className="row">
        <small>
          {writing ? tr('models.settings.appearance.saving') : tr('models.settings.appearance.saved')}
        </small>
        <span className="grow" />
        <button type="button" className="secondary" onClick={() => change('reset')}>
          {tr('models.action.resetDefaults')}
        </button>
      </div>
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </fieldset>
  )
}
function LanguageTab() {
  const { space, online, appliedLanguage } = useSettings()
  const tr = useT()
  const [pending, setPending] = useState<LanguagePreference>()
  const [error, fail] = useState('')
  const current = space.language
  const value = pending ?? current.value
  async function change(next: LanguagePreference) {
    if (pending || next === current.value) return
    setPending(next)
    fail('')
    try {
      const saved = await globalRequest<Language>(
        space,
        '/language',
        { value: next, revision: current.revision },
        undefined,
        'PUT',
      )
      appliedLanguage(saved)
    } catch (e) {
      fail(describe(e))
    } finally {
      setPending(undefined)
    }
  }
  const auto = localeNames[resolveLocale('auto', browserLanguages())]
  const options: { value: LanguagePreference; label: string }[] = [
    { value: 'auto', label: tr('common.language.auto') },
    ...locales.map((code) => ({ value: code as LanguagePreference, label: localeNames[code] })),
  ]
  return (
    <fieldset className="setting appearance">
      <h3>{tr('common.language.title')}</h3>
      <p className="muted">{tr('common.language.hint')}</p>
      <div className="switches">
        {options.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={value === item.value}
            disabled={!online || !!pending}
            onClick={() => change(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {value === 'auto' && <p className="muted">{tr('common.language.autoHint', { language: auto })}</p>}
      <div className="row">
        <small>{pending ? tr('common.language.save') : tr('common.language.saved')}</small>
      </div>
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </fieldset>
  )
}
function Disconnect() {
  const tr = useT()
  if (browserLogin())
    return (
      <Modal
        title={tr('models.settings.signOut')}
        danger
        submit={tr('models.settings.signOutConfirm')}
        onSubmit={disconnect}
      >
        <p>{tr('models.settings.signOutBody')}</p>
        <p className="muted">{tr('models.settings.signOutHint')}</p>
      </Modal>
    )
  return (
    <Modal
      title={tr('models.settings.disconnect')}
      danger
      submit={tr('models.settings.disconnectConfirm')}
      onSubmit={disconnect}
    >
      <p>{tr('models.settings.disconnectBody')}</p>
      <p className="muted">{tr('models.settings.disconnectHint')}</p>
    </Modal>
  )
}
export const globalSections = {
  appearance: {
    scope: 'global',
    label: 'models.settings.tab.appearance',
    icon: Palette,
    page: AppearanceTab,
  },
  language: { scope: 'global', label: 'common.language.tab', icon: Languages, page: LanguageTab },
  models: {
    scope: 'global',
    label: 'models.settings.tab.models',
    icon: Settings2,
    page: Models,
    medium: true,
  },
  mcp: { scope: 'global', label: 'mcp.tab', icon: Plug, page: GlobalMcpSettings, medium: true },
  plugins: { scope: 'global', label: 'plugins.tab', icon: Puzzle, page: GlobalPlugins, medium: true },
} satisfies Record<string, SettingsSection<'global'>>

function WindowActions({ online }: { online: boolean }) {
  const tr = useT()
  const { open } = useDialogs()
  return (
    <div className="row wrap">
      <small className="muted grow">
        {browserLogin()
          ? tr('models.settings.window.loginRemembered')
          : tr('models.settings.window.loginWindow')}
      </small>
      <button
        type="button"
        className="secondary"
        disabled={!online}
        onClick={() => open(<Disconnect />)}
      >
        {browserLogin() ? tr('models.settings.signOut') : tr('models.settings.disconnect')}
      </button>
    </div>
  )
}

function GlobalPages({ initial }: { initial: keyof typeof globalSections }) {
  const tr = useT()
  const { online } = useSettings()
  return (
    <SettingsTabs
      scope="global"
      title={tr('models.settings.title')}
      sections={globalSections}
      initial={initial}
      actions={<WindowActions online={online} />}
    />
  )
}

export function Settings({ initial }: { initial: SettingsRoute }) {
  const tr = useT()
  if (useHasSettings())
    return typeof initial === 'string' ? (
      <GlobalPages initial={initial} />
    ) : (
      <EditModel id={initial.model} focusCapacity={initial.focusCapacity} />
    )
  return (
    <Modal title={tr('models.settings.title')}>
      <p>{tr('models.settings.restricted')}</p>
      <WindowActions online />
    </Modal>
  )
}
