import { FolderPlus, PanelLeft, Settings as SettingsIcon, SlidersHorizontal } from 'lucide-react'
import { useT } from './i18n.tsx'
import { Sidebar } from './Navigation.tsx'
import { LastProject, OpenProject, type ProjectControls, Recent, reopenTrusted } from './Projects.tsx'
import { Settings } from './Settings.tsx'
import { Icon, Mark, type Site, useDialogs } from './ui.tsx'

export function Home({ left, setLeft, ...controls }: ProjectControls & Pick<Site, 'left' | 'setLeft'>) {
  const { open } = useDialogs()
  const tr = useT()
  const { directory, online } = controls
  const settings = directory.global
  const last = directory.recent[0]
  const recent = (
    <Recent
      controls={controls}
      choose={async (target) => {
        if (!(await reopenTrusted(controls, target)))
          open(<OpenProject controls={controls} initial={target} />)
      }}
    />
  )
  const configure = () => open(<Settings />)
  const add = (className: string) => (
    <button
      type="button"
      className={className}
      disabled={!online}
      onClick={() => open(<OpenProject controls={controls} />)}
    >
      <FolderPlus />
      {tr('shell.nav.addProject')}
    </button>
  )
  const models = settings && (
    <button
      type="button"
      className="secondary"
      disabled={!online}
      onClick={() => open(<Settings initial="models" />)}
    >
      <SlidersHorizontal />
      {settings.connections.length ? tr('shell.model.manage') : tr('shell.model.configure')}
    </button>
  )
  const offline = !online && (
    <p className="muted" role="status">
      {tr('shell.home.connecting')}
    </p>
  )
  if (directory.single || directory.firstRun)
    return (
      <main className="gate empty-projects">
        <section>
          <header className="row">
            <Mark />
            <span className="grow" />
            {settings && (
              <Icon label={tr('shell.nav.settings')} onClick={configure}>
                <SettingsIcon />
              </Icon>
            )}
          </header>
          {directory.single ? (
            <>
              <h1>{tr('shell.home.projectUnavailable')}</h1>
              <p>{tr('shell.home.projectUnavailableHint')}</p>
              {recent}
            </>
          ) : (
            <>
              <h1>{tr('shell.home.openProject')}</h1>
              <p className="muted">{tr('shell.home.openProjectHint')}</p>
              <div className="home-actions row wrap">
                {add('primary grow')}
                {models}
              </div>
            </>
          )}
          {offline}
        </section>
      </main>
    )

  const toggle = (
    <Icon label={tr('app.welcome.nav')} className="welcome-nav" onClick={() => setLeft(!left)}>
      <PanelLeft />
    </Icon>
  )
  const projects = (
    <>
      <header className="row">
        {!left && toggle}
        <strong>{tr('shell.nav.workspace')}</strong>
        <span className="grow" />
        {add(left && !last ? 'add-project mobile-only' : 'add-project')}
      </header>
      <div className="nav-items home-projects">
        {recent}
        {directory.workbench?.unavailable && (
          <p role="alert" className="negative">
            {tr('app.workbench.locationUnavailable')}
          </p>
        )}
        {!last && !directory.unavailable.length && !directory.recentUnavailable && (
          <p className="muted">{tr('shell.home.noRecent')}</p>
        )}
        {offline}
      </div>
      {settings && (
        <div className="nav-foot">
          {models}
          <span className="grow" />
          <button type="button" onClick={configure}>
            <SettingsIcon />
            {tr('shell.nav.settings')}
          </button>
        </div>
      )}
    </>
  )
  if (!left)
    return (
      <div className="workbench">
        <main className="main compact-home">{projects}</main>
      </div>
    )
  return (
    <div className="workbench show-nav">
      <Sidebar setLeft={setLeft}>{projects}</Sidebar>
      <main className="welcome project-home">
        {toggle}
        <section>
          {last ? (
            <LastProject key={last} path={last} controls={controls} />
          ) : (
            <>
              <img src="/icon.svg" width="44" height="44" alt="" />
              <h1>
                {directory.unavailable.length
                  ? tr('shell.home.projectUnavailable')
                  : tr('shell.home.noOpenProject')}
              </h1>
              {add('primary')}
            </>
          )}
        </section>
      </main>
    </div>
  )
}
