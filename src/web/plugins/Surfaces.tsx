import { ArrowLeft, Ellipsis, PanelLeft, PanelsTopLeft, Puzzle, X } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import { useT } from '../i18n.tsx'
import type { Space } from '../types.ts'
import { Icon, lastName, useDrawer, useSite } from '../ui.tsx'
import { Action } from './Action.tsx'
import { ViewCard } from './Card.tsx'
import { usePlugins } from './context.ts'
import { Popup } from './Popup.tsx'
import { currentBranch, type Entry, entries, match, viewKey, viewLabel } from './state.ts'
import { Versions } from './Versions.tsx'

export function ProjectMenu({ space }: { space: Space }) {
  const { projects, show } = usePlugins()
  const { online } = useSite()
  const tr = useT()
  const project = projects.get(space.id)
  const pages = entries(project, 'project')
  const panels = entries(project, 'panel').filter((e) => !e.view.scope || e.view.scope === 'project')
  if (!pages.length && !panels.length) return null
  return (
    <Popup label={tr('plugins.extension')} className="icon plugin-project-menu" icon={<Puzzle />}>
      {(close) => (
        <>
          <small className="path">{space.root}</small>
          {(
            [
              ['plugins.pages', pages],
              ['plugins.panels', panels],
            ] as const
          ).map(
            ([key, list]) =>
              !!list.length && (
                <section key={key}>
                  <small>{tr(key)}</small>
                  {list.map((e) => (
                    <button
                      type="button"
                      disabled={!online}
                      key={viewKey(e)}
                      onClick={() => {
                        show(e)
                        close()
                      }}
                    >
                      {viewLabel(e)}
                    </button>
                  ))}
                </section>
              ),
          )}
        </>
      )}
    </Popup>
  )
}

function PanelMenu({ relations = true }: { relations?: boolean }) {
  const { projects, active, navigation, right, show } = usePlugins()
  const site = useSite()
  const tr = useT()
  const target = currentBranch(site)
  const catalog = projects.get(navigation.page?.workspace ?? site.space.id)
  const list = entries(navigation.page ? catalog : (active ?? catalog), 'panel', target).filter((e) => {
    if (!e.view.scope || e.view.scope === 'project') return true
    return relations && !!target.branch
  })
  if (!list.length) return null
  return (
    <Popup label={tr('plugins.openPanel')} icon={<PanelsTopLeft />} className="icon plugin-panel-menu">
      {(close) => (
        <>
          {relations && (
            <button
              type="button"
              onClick={() => {
                right(true)
                close()
              }}
            >
              {tr('shell.relations.title')}
            </button>
          )}
          {list.map((e) => (
            <button
              type="button"
              key={viewKey(e)}
              onClick={() => {
                show(e)
                close()
              }}
            >
              {viewLabel(e)}
            </button>
          ))}
        </>
      )}
    </Popup>
  )
}

function SurfaceBody({ entry }: { entry: Entry }) {
  const { memory } = usePlugins()
  const saved = memory('scroll/' + viewKey(entry), entry.plugin.instance)
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    const top = Number(saved.top ?? 0)
    if (!top) return
    const restore = () => {
      el.scrollTop = top
    }
    restore()
    const observer = new ResizeObserver(restore)
    if (el.firstElementChild && el.scrollTop < top) observer.observe(el.firstElementChild)
    el.addEventListener('pointerdown', () => observer.disconnect(), { once: true })
    el.addEventListener('wheel', () => observer.disconnect(), { once: true })
    return () => observer.disconnect()
  }, [saved])
  return (
    <div
      className="plugin-scroll"
      ref={host}
      onScroll={(e) => {
        saved.top = e.currentTarget.scrollTop
      }}
    >
      <section>
        <div className="row wrap plugin-source">
          <small className="grow">{entry.plugin.name}</small>
          <Versions owner={entry} />
        </div>
        <ViewCard entry={entry} />
      </section>
    </div>
  )
}

export function ProjectPage({ children }: { children: ReactNode }) {
  const { page, closePage } = usePlugins()
  const { left, setLeft } = useSite()
  const tr = useT()
  if (!page) return children
  const { space } = page
  return (
    <main className="main plugin-page">
      <header className="top">
        <div className="top-line">
          <Icon label={tr('app.welcome.nav')} onClick={() => setLeft(!left)}>
            <PanelLeft />
          </Icon>
          <button type="button" onClick={closePage}>
            <ArrowLeft />
            {tr('plugins.back')}
          </button>
          <strong className="grow cut">{space.label ?? lastName(space.root)}</strong>
          <PanelMenu relations={false} />
        </div>
        <p className="path muted">{space.root}</p>
        <h1>
          {page.view.icon} {page.view.title}
        </h1>
      </header>
      <SurfaceBody key={viewKey(page)} entry={page} />
    </main>
  )
}

function Side({ entry }: { entry: Entry }) {
  const drawer = useDrawer(1119)
  const { right, page } = usePlugins()
  const { snapshot } = useSite()
  const tr = useT()
  useEffect(() => {
    function dismiss(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) right(false)
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [right])
  return (
    <>
      <button
        type="button"
        className="veil graph-veil"
        tabIndex={-1}
        aria-label={tr('plugins.closePanel')}
        onClick={() => right(false)}
      />
      <aside ref={drawer} tabIndex={-1} className="relations plugin-panel" aria-label={entry.view.title}>
        <header className="row">
          <h2 className="grow cut">{entry.view.title}</h2>
          <PanelMenu relations={!!snapshot && !page} />
          <Icon label={tr('plugins.closePanel')} onClick={() => right(false)}>
            <X />
          </Icon>
        </header>
        <small className="path muted">{entry.space.root}</small>
        {!!snapshot && !page && (
          <button type="button" className="secondary" onClick={() => right(true)}>
            {tr('shell.relations.title')}
          </button>
        )}
        <SurfaceBody entry={entry} />
      </aside>
    </>
  )
}
export function PluginPanel() {
  const { panel } = usePlugins()
  return panel ? <Side key={viewKey(panel)} entry={panel} /> : null
}

export function HeaderActions() {
  const site = useSite()
  const { active, navigation, back } = usePlugins()
  const tr = useT()
  const list = entries(active, 'header', currentBranch(site), site.snapshot?.info.archived)
  return (
    <>
      {navigation.back && (
        <button
          type="button"
          title={tr('plugins.backToList')}
          aria-label={tr('plugins.backToList')}
          onClick={back}
        >
          <ArrowLeft />
          <span>{tr('plugins.backToList')}</span>
        </button>
      )}
      {!!list.length && (
        <div className="plugin-header">
          <div className="plugin-wide">
            {list.slice(0, 2).map((e) => (
              <Action key={viewKey(e)} entry={e} icon />
            ))}
          </div>
          <div className={list.length > 2 ? '' : 'plugin-narrow'}>
            <Popup label={tr('plugins.more')} icon={<Ellipsis />}>
              {(close) => list.map((e) => <Action key={viewKey(e)} entry={e} close={close} inline />)}
            </Popup>
          </div>
        </div>
      )}
      <PanelMenu />
    </>
  )
}

export function PluginTabs() {
  const site = useSite()
  const { active, navigation, show } = usePlugins()
  const tr = useT()
  const list = entries(active, 'session', currentBranch(site), site.snapshot?.info.archived)
  if (!list.length) return null
  const tab = (e: Entry, close?: () => void) => {
    const selected = match(e, navigation.tab)
    return (
      <button
        type="button"
        key={viewKey(e)}
        aria-pressed={selected}
        title={viewLabel(e)}
        aria-label={viewLabel(e)}
        className={close ? '' : 'tab plugin-tab' + (selected ? ' current' : '')}
        onClick={() => {
          show(e)
          close?.()
        }}
      >
        {e.view.icon} <span className="cut">{e.view.title}</span>
        {close && <small>{e.plugin.name}</small>}
      </button>
    )
  }
  return (
    <>
      <div className="plugin-wide plugin-tabs">{list.slice(0, 2).map((e) => tab(e))}</div>
      <div className={list.length > 2 ? '' : 'plugin-narrow'}>
        <Popup className="icon" label={tr('plugins.tabs')} icon={<Ellipsis />}>
          {(close) => list.map((e) => tab(e, close))}
        </Popup>
      </div>
    </>
  )
}

export function SessionView({ children }: { children: ReactNode }) {
  const { tab } = usePlugins()
  return tab ? (
    <section className="plugin-session">
      <h2>{tab.view.title}</h2>
      <SurfaceBody key={viewKey(tab)} entry={tab} />
    </section>
  ) : (
    children
  )
}
