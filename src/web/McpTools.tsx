import { useState } from 'react'
import type { McpPermission, McpPolicy, McpServer, McpView } from '../protocol/mcp.ts'
import { useT } from './i18n.tsx'
import { McpName } from './McpName.tsx'
import { mcpPost } from './McpProject.ts'
import { Pages, Target } from './McpShared.tsx'
import { Modal, useProjectSettings } from './ui.tsx'

const permissions = {
  ask: 'mcp.ask',
  'ask-write': 'mcp.askWrite',
  allow: 'mcp.allow',
  deny: 'mcp.deny',
} as const
function permission(value: McpPermission | undefined) {
  return permissions[value ?? 'ask']
}
export function policyLabel(policy: string) {
  return Object.hasOwn(permissions, policy) ? permissions[policy as McpPermission] : 'common.unknown'
}

export function matchTools(server: McpServer, query: string) {
  if (!query || server.name.toLowerCase().includes(query)) return server.tools
  return server.tools.filter((tool) =>
    [tool.name, tool.description].some((text) => text?.toLowerCase().includes(query)),
  )
}

function Permission({
  label,
  value,
  change,
}: {
  label: string
  value?: McpPermission
  change: (next: McpPermission | undefined) => void
}) {
  const tr = useT()
  return (
    <select
      aria-label={label}
      value={value ?? ''}
      onChange={(e) => change((e.target.value as McpPermission) || undefined)}
    >
      <option value="">{tr('mcp.inherit')}</option>
      {Object.entries(permissions).map(([key, message]) => (
        <option key={key} value={key}>
          {tr(message)}
        </option>
      ))}
    </select>
  )
}

export function ToolPolicy({ server, saved }: { server: McpServer; saved: (view: McpView) => void }) {
  const tr = useT()
  const { space, online } = useProjectSettings()
  const [query, search] = useState('')
  const [policy, set] = useState<McpPolicy>(server.policy ?? { default: 'ask', tools: {}, readOnly: [] })
  const list = matchTools(server, query.toLowerCase().trim())
  return (
    <Modal
      title={tr('mcp.policy')}
      medium
      submit={tr('mcp.confirmPolicy')}
      disabled={!online || !server.revision}
      onSubmit={async () => {
        if (!server.revision) return false
        saved(
          await mcpPost(space, '/mcp', {
            kind: 'policy',
            id: server.id,
            revision: server.revision,
            policy,
            confirmed: true,
          }),
        )
      }}
    >
      <p className="path">{space.root}</p>
      <Target server={server} />
      <label className="field">
        {tr('mcp.defaultPolicy')}
        <select
          value={policy.default}
          onChange={(e) => set({ ...policy, default: e.target.value as McpPermission })}
        >
          {Object.entries(permissions).map(([key, message]) => (
            <option key={key} value={key}>
              {tr(message)}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">{tr('mcp.askHelp')}</p>
      <p className="negative">{tr('mcp.policyRisk')}</p>
      <label className="field">
        {tr('mcp.searchTools')}
        <input
          type="search"
          value={query}
          autoComplete="off"
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault()
          }}
        />
      </label>
      <span role="status">{tr('mcp.tools', { count: list.length })}</span>
      <Pages key={query} items={list}>
        {(tool) => {
          const override = Object.hasOwn(policy.tools, tool.name) ? policy.tools[tool.name] : undefined
          const readOnly = policy.readOnly.includes(tool.name)
          return (
            <div className="mcp-tool mcp-stack" key={tool.name}>
              <div className="row wrap">
                <strong className="grow">
                  <McpName name={tool.name} />
                </strong>
                <Permission
                  label={tr('mcp.toolPolicy', { name: tool.name })}
                  value={override}
                  change={(value) => {
                    const tools = { ...policy.tools }
                    delete tools[tool.name]
                    set({ ...policy, tools: value ? { ...tools, [tool.name]: value } : tools })
                  }}
                />
              </div>
              {tool.description && <p className="raw">{tool.description}</p>}
              {tool.readOnlyHint && <small>{tr('mcp.hint')}</small>}
              {(readOnly || (override ?? policy.default) === 'ask-write') && (
                <label className="row">
                  <input
                    type="checkbox"
                    checked={readOnly}
                    onChange={(e) =>
                      set({
                        ...policy,
                        readOnly: e.target.checked
                          ? [...policy.readOnly, tool.name]
                          : policy.readOnly.filter((name) => name !== tool.name),
                      })
                    }
                  />
                  {tr('mcp.reviewRead', { name: tool.name })}
                </label>
              )}
            </div>
          )
        }}
      </Pages>
    </Modal>
  )
}

export function ToolList({ server, query }: { server: McpServer; query: string }) {
  const tr = useT()
  const tools = matchTools(server, query)
  const policy = server.policy
  return (
    <>
      {policy && (
        <small>
          {tr('mcp.defaultPolicy')} · {tr(permission(policy.default))}
        </small>
      )}
      {tools.length > 0 && (
        <details key={query} open={!!query}>
          <summary>{tr('mcp.tools', { count: tools.length })}</summary>
          <Pages items={tools}>
            {(tool) => {
              const override =
                policy && Object.hasOwn(policy.tools, tool.name) ? policy.tools[tool.name] : undefined
              return (
                <div key={tool.name} className="mcp-tool">
                  <div className="row wrap">
                    <McpName name={tool.name} />
                    {override && <small>{tr(permission(override))}</small>}
                  </div>
                  {tool.description && <p className="raw">{tool.description}</p>}
                </div>
              )
            }}
          </Pages>
        </details>
      )}
      {server.catalog && (
        <small>
          {tr('mcp.counts', {
            resources: server.catalog.resources.length,
            templates: server.catalog.templates.length,
            prompts: server.catalog.prompts.length,
          })}
        </small>
      )}
      {!server.catalog && !server.tools.length && <p>{tr('mcp.none')}</p>}
    </>
  )
}
