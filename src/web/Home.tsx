import { FolderPlus, PanelLeft, Settings as SettingsIcon, SlidersHorizontal } from 'lucide-react'
import { Sidebar } from './Navigation.tsx'
import { LastProject, OpenProject, type ProjectControls, Recent, reopenTrusted } from './Projects.tsx'
import { Settings } from './Settings.tsx'
import { Icon, Mark, type Site, useDialogs } from './ui.tsx'

export function Home({ left, setLeft, ...controls }: ProjectControls & Pick<Site, 'left' | 'setLeft'>) {
  const { open } = useDialogs()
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
      添加项目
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
      {settings.connections.length ? '管理模型' : '配置模型'}
    </button>
  )
  const offline = !online && (
    <p className="muted" role="status">
      正在连接本机服务…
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
              <Icon label="设置" onClick={configure}>
                <SettingsIcon />
              </Icon>
            )}
          </header>
          {directory.single ? (
            <>
              <h1>项目暂时不可用</h1>
              <p>请核对原目录，然后在启动终端停止并重新打开。</p>
              {recent}
            </>
          ) : (
            <>
              <h1>打开一个项目</h1>
              <p className="muted">选择一个你信任的本机文件夹，创建会话、管理分支。</p>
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
    <Icon label="切换导航" className="welcome-nav" onClick={() => setLeft(!left)}>
      <PanelLeft />
    </Icon>
  )
  const projects = (
    <>
      <header className="row">
        {!left && toggle}
        <strong>工作区</strong>
        <span className="grow" />
        {add(left && !last ? 'add-project mobile-only' : 'add-project')}
      </header>
      <div className="nav-items home-projects">
        {recent}
        {directory.workbench?.unavailable && (
          <p role="alert" className="negative">
            无法读取或保存工作台位置，请检查数据目录中的 workbench.json。
          </p>
        )}
        {!last && !directory.unavailable.length && !directory.recentUnavailable && (
          <p className="muted">暂无最近项目</p>
        )}
        {offline}
      </div>
      {settings && (
        <div className="nav-foot">
          {models}
          <span className="grow" />
          <button type="button" onClick={configure}>
            <SettingsIcon />
            设置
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
              <h1>{directory.unavailable.length ? '项目暂时不可用' : '暂无打开的项目'}</h1>
              {add('primary')}
            </>
          )}
        </section>
      </main>
    </div>
  )
}
