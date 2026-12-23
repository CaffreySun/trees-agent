import { BookOpen, Languages, Palette, Settings2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { type LanguagePreference, localeNames, locales, resolveLocale } from '../i18n/index.ts'
import { browserLogin, describe, disconnect, request } from './client.ts'
import { useT } from './i18n.tsx'
import { browserLanguages } from './locale.ts'
import { Models } from './Models.tsx'
import { ProjectAccess } from './Projects.tsx'
import type { Appearance, Language } from './types.ts'
import { Modal, useDialogs, useSettings } from './ui.tsx'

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
  const { directory, space, refresh, preview, applied, online } = useSettings()
  const base = directory.appearance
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
        const saved = await request<Appearance>(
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
      字号（px）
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
      <legend>主题</legend>
      <div className="switches">
        {(['auto', 'light', 'dark'] as const).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={style.theme === k}
            onClick={() => change({ ...style, theme: k })}
          >
            {{ auto: '跟随系统', light: '浅色', dark: '深色' }[k]}
          </button>
        ))}
      </div>
      <div className="row field-row">
        <label className="field grow">
          正文字体
          <select
            value={style.text.font}
            onChange={(e) =>
              change({
                ...style,
                text: { ...style.text, font: e.target.value as Style['text']['font'] },
              })
            }
          >
            <option value="system">系统默认</option>
            <option value="sans">无衬线</option>
            <option value="serif">衬线</option>
          </select>
        </label>
        {px('text')}
      </div>
      <div className="row field-row">
        <label className="field grow">
          代码字体
          <select
            value={style.code.font}
            onChange={(e) => change({ ...style, code: { ...style.code, font: e.target.value } })}
          >
            {[...new Set([...menu, style.code.font])].map((k) => (
              <option key={k} value={k}>
                {k === 'monospace' ? '系统等宽字体' : k}
              </option>
            ))}
          </select>
        </label>
        {px('code')}
      </div>
      {!available(style.code.font) && <small>设备上未找到这种等宽字体，暂用系统等宽字体。</small>}
      <details>
        <summary>使用其他本机等宽字体</summary>
        <div className="row">
          <input aria-label="字体名称" value={custom} onChange={(e) => font(e.target.value)} />
          <button
            type="button"
            className="secondary"
            disabled={!custom || !available(custom)}
            onClick={() => change({ ...style, code: { ...style.code, font: custom } })}
          >
            应用
          </button>
        </div>
      </details>
      <section className="setting reading">
        分页接口 · Page 2 / 12
        <pre>
          <code>const next = page + 1</code>
        </pre>
      </section>
      <div className="row">
        <small>{writing ? '正在保存…' : '自动保存，适用于所有工作区'}</small>
        <span className="grow" />
        <button type="button" className="secondary" onClick={() => change('reset')}>
          恢复默认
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
const sections = { appearance: '外观', language: '语言', models: '模型', project: '项目与技能' }
function LanguageTab() {
  const { directory, space, online, appliedLanguage } = useSettings()
  const tr = useT()
  const [pending, setPending] = useState<LanguagePreference>()
  const [error, fail] = useState('')
  const current = directory.language
  const value = pending ?? current.value
  async function change(next: LanguagePreference) {
    if (pending || next === current.value) return
    setPending(next)
    fail('')
    try {
      const saved = await request<Language>(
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
  if (browserLogin())
    return (
      <Modal title="退出此浏览器" danger submit="确认退出" onSubmit={disconnect}>
        <p>此浏览器中连接这个工作台的所有标签页都会退出，未发送的草稿将丢失。</p>
        <p className="muted">其他浏览器和后台任务不受影响。下次运行 trees --new-window 可重新登录。</p>
      </Modal>
    )
  return (
    <Modal title="断开本窗口" danger submit="确认断开" onSubmit={disconnect}>
      <p>本窗口的访问权限和未发送草稿将被清除。重新进入时，需要从终端获取新的打开链接。</p>
      <p className="muted">正在执行的任务和已发送的消息会保留。其他独立配对的窗口不受影响。</p>
    </Modal>
  )
}
export function Settings({ initial = 'appearance' }: { initial?: keyof typeof sections }) {
  const { space, online } = useSettings()
  const { open } = useDialogs()
  const project = 'id' in space
  const tabs = (['appearance', 'language', 'models', 'project'] as const).filter(
    (k) => project || k !== 'project',
  )
  const [tab, select] = useState(initial)
  return (
    <Modal title="设置" medium={tab === 'models'}>
      <div className="switches">
        {tabs.map((k) => (
          <button key={k} type="button" aria-pressed={tab === k} onClick={() => select(k)}>
            {k === 'appearance' ? (
              <Palette />
            ) : k === 'language' ? (
              <Languages />
            ) : k === 'models' ? (
              <Settings2 />
            ) : (
              <BookOpen />
            )}
            {sections[k]}
          </button>
        ))}
      </div>
      {tab === 'appearance' ? (
        <AppearanceTab />
      ) : tab === 'language' ? (
        <LanguageTab />
      ) : tab === 'models' ? (
        <Models />
      ) : (
        project && (
          <>
            <h3>工作目录</h3>
            <p className="path">{space.root}</p>
            {space.grant ? (
              <ProjectAccess />
            ) : (
              <section className="setting">
                <strong>本次启动的权限</strong>
                <p>
                  {space.readOnly
                    ? '项目只读。会话与全局设置仍会保存到本机。'
                    : 'Agent 可以读取和改写项目文件。'}
                  {space.canOpen ? '配对的窗口还可以打开其他本机项目。' : '仅限当前工作区。'}
                </p>
                {space.allowShell ? (
                  <p className="negative">
                    本机命令已开启，没有沙箱。命令拥有当前系统用户的权限，能访问目录外的文件和网络。
                  </p>
                ) : (
                  <p>系统命令已关闭。要调整文件或命令权限，请重新启动服务。</p>
                )}
                <p>
                  发送任务时，项目指令、所选技能和工具读取的内容可能会发给当前分支的模型。请只打开可信的项目和服务。
                </p>
                <p className="muted">关闭窗口不会停止服务。可在启动终端按 Ctrl+C 退出。</p>
              </section>
            )}
            <h3>项目指令</h3>
            {space.instructions.length === 0 && <p className="muted">没有发现 AGENTS.md</p>}
            {space.instructions.map((x) => (
              <p key={x.path}>
                {x.source === 'project' ? '项目' : '全局'} · {x.path}
              </p>
            ))}
            <h3>技能</h3>
            {space.skills.length === 0 && <p className="muted">没有发现可用技能</p>}
            {space.skills.map((x) => (
              <section className="setting" key={x.id}>
                <strong>{x.name}</strong> · {x.source === 'global' ? '全局' : '项目'}
                <p>{x.description}</p>
              </section>
            ))}
          </>
        )
      )}
      {(tab === 'project' || (!project && (tab === 'appearance' || tab === 'language'))) && (
        <div className="row wrap">
          <small className="muted grow">
            {browserLogin() ? '此浏览器记住登录 30 天，重启后自动连接' : '窗口凭据自配对起 12 小时有效'}
          </small>
          <button
            type="button"
            className="secondary"
            disabled={!online}
            onClick={() => open(<Disconnect />)}
          >
            {browserLogin() ? '退出此浏览器' : '断开本窗口'}
          </button>
        </div>
      )}
    </Modal>
  )
}
