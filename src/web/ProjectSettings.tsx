import { BookOpen, Check, Folder, Plug, Puzzle, Search, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { describe, request } from './client.ts'
import { useT } from './i18n.tsx'
import { providerLabel } from './locale.ts'
import { McpSettings } from './Mcp.tsx'
import { ProjectAccess } from './Projects.tsx'
import { ProjectPluginSettings } from './plugins/ProjectPluginSettings.tsx'
import { type SettingsSection, SettingsTabs } from './SettingsTabs.tsx'
import { lastName, Modal, useProjectSettings } from './ui.tsx'

function ProjectDetails() {
  const tr = useT()
  const { space } = useProjectSettings()
  return (
    <>
      {space.grant ? (
        <ProjectAccess />
      ) : (
        <section className="setting">
          <strong>{tr('models.settings.project.launchPermissions')}</strong>
          <p>
            {space.readOnly
              ? tr('models.settings.project.readOnlySession')
              : tr('models.settings.project.writeSession')}
            {space.canOpen
              ? tr('models.settings.project.pairedOther')
              : tr('models.settings.project.currentOnly')}
          </p>
          {space.allowShell ? (
            <p className="negative">{tr('models.settings.project.shellOn')}</p>
          ) : (
            <p>{tr('models.settings.project.shellOff')}</p>
          )}
          <p>{tr('models.settings.project.shareHint')}</p>
          <p className="muted">{tr('models.settings.project.closeWindow')}</p>
        </section>
      )}
      <h3>{tr('models.settings.project.instructions')}</h3>
      {space.instructions.length === 0 && (
        <p className="muted">{tr('models.settings.project.noInstructions')}</p>
      )}
      {space.instructions.map((x) => (
        <p className="path" key={x.path}>
          {x.source === 'project'
            ? tr('models.settings.source.project')
            : tr('models.settings.source.global')}{' '}
          · {x.path}
        </p>
      ))}
      <h3>{tr('models.settings.project.skills')}</h3>
      {space.skills.length === 0 && <p className="muted">{tr('models.settings.project.noSkills')}</p>}
      {space.skills.map((x) => (
        <section className="setting" key={x.id}>
          <div>
            <strong>{x.name}</strong> ·{' '}
            <span className="muted">
              {x.source === 'global'
                ? tr('models.settings.source.global')
                : tr('models.settings.source.project')}
            </span>
          </div>
          <p>{x.description}</p>
        </section>
      ))}
    </>
  )
}

function ProjectModels() {
  const tr = useT()
  const { space, online, refresh } = useProjectSettings()
  const [busy, pending] = useState(false)
  const [problem, fail] = useState('')
  const [filter, search] = useState('')
  const query = filter.trim().toLowerCase()
  const canChange = online && !busy && !space.readOnly
  const own = space.source === 'project'
  const visible = space.connections.filter(
    (c) =>
      !query ||
      [c.id, c.provider, providerLabel(c.provider), c.model, c.baseUrl].some((value) =>
        value.toLowerCase().includes(query),
      ),
  )
  async function choose(model: string | null) {
    pending(true)
    fail('')
    try {
      await request(
        space,
        '/default',
        { model, source: 'project', version: space.version },
        undefined,
        'PUT',
      )
    } catch (e) {
      fail(describe(e))
    } finally {
      pending(false)
      refresh()
    }
  }
  return (
    <>
      <div>
        <h3>{tr('models.list.newSessions')}</h3>
        <p className="muted">{tr('models.list.projectNote')}</p>
      </div>
      <div className="row wrap default-row">
        <span className="grow">
          {tr(own ? 'models.list.projectDefaultOwn' : 'models.list.projectUsesGlobal')}
        </span>
        {own && (
          <button type="button" className="secondary" disabled={!canChange} onClick={() => choose(null)}>
            {tr('models.list.followGlobal')}
          </button>
        )}
      </div>
      {space.readOnly && <small>{tr('models.project.writeForbidden')}</small>}
      {space.missingDefault && <p className="notice">{tr('models.list.missingDefault')}</p>}
      {problem && (
        <p className="negative" role="alert">
          {problem}
        </p>
      )}
      {!space.connections.length && <p className="muted">{tr('models.list.noConnections')}</p>}
      {(space.connections.length > 5 || filter) && (
        <div className="filter-models">
          <Search />
          <input
            type="search"
            placeholder={tr('models.list.searchPlaceholder')}
            aria-label={tr('models.list.filter')}
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        </div>
      )}
      {query && !visible.length && (
        <p role="status" className="muted">
          {tr('models.list.noMatch')}
        </p>
      )}
      {!!visible.length && (
        <section className="connection-group project-models">
          {visible.map((m) => (
            <div className="connection-row row wrap" key={m.id}>
              <div className="grow">
                <div className="row wrap">
                  <strong>
                    {providerLabel(m.provider)} / {m.model}
                  </strong>
                  {own && m.id === space.model && (
                    <span className="chip accent">
                      <Check />
                      {tr('models.list.defaultProject')}
                    </span>
                  )}
                  {m.id === (own ? space.globalModel : space.model) && (
                    <span className="chip">{tr('models.list.defaultGlobal')}</span>
                  )}
                </div>
                <small className="muted">
                  {m.id} · {m.baseUrl}
                </small>
                {!m.available && <p className="negative">{tr('models.key.missing')}</p>}
              </div>
              {m.temporary ? (
                <small>{tr('models.list.temporary')}</small>
              ) : (
                <button
                  type="button"
                  className="secondary"
                  disabled={!canChange || !m.available || (own && space.model === m.id)}
                  onClick={() => choose(m.id)}
                >
                  {tr('models.list.setProject')}
                </button>
              )}
            </div>
          ))}
        </section>
      )}
    </>
  )
}

export const projectSections = {
  project: {
    scope: 'project',
    label: 'models.settings.tab.project',
    icon: BookOpen,
    page: ProjectDetails,
  },
  models: {
    scope: 'project',
    label: 'models.settings.tab.models',
    icon: Settings2,
    page: ProjectModels,
    medium: true,
  },
  mcp: { scope: 'project', label: 'mcp.tab', icon: Plug, page: McpSettings, medium: true },
  plugins: {
    scope: 'project',
    label: 'plugins.tab',
    icon: Puzzle,
    page: ProjectPluginSettings,
    medium: true,
  },
} satisfies Record<string, SettingsSection<'project'>>

export function ProjectSettings({ initial = 'project' }: { initial?: keyof typeof projectSections }) {
  const tr = useT()
  const { space } = useProjectSettings()
  if (!space.trusted)
    return (
      <Modal title={tr('models.settings.project.title')}>
        <strong>{space.label ?? lastName(space.root)}</strong>
        <p className="path">{space.root}</p>
        <p>{tr('error.untrusted_workspace')}</p>
      </Modal>
    )
  return (
    <SettingsTabs
      scope="project"
      title={tr('models.settings.project.title')}
      sections={projectSections}
      initial={initial}
      heading={
        <section className="settings-target" aria-label={tr('models.settings.project.workingDirectory')}>
          <strong className="row">
            <Folder />
            {space.label ?? lastName(space.root)}
          </strong>
          <p className="path muted">{space.root}</p>
        </section>
      }
    />
  )
}
