import { ChevronDown, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import {
  isMcpConfig,
  mcpCwd,
  mcpEndpoint,
  mcpEnvKey,
  mcpHeaderName,
  mcpName,
  mcpNameKey,
  mcpNpx,
  mcpNpxPackage,
} from '../policy/mcp.ts'
import type {
  McpConfig,
  McpDefinition,
  McpFields,
  McpReference,
  McpScope,
  McpServer,
} from '../protocol/mcp.ts'
import { useT } from './i18n.tsx'
import { McpName } from './McpName.tsx'
import { DefinitionModal, type DefinitionTarget, Target } from './McpShared.tsx'
import { Icon } from './ui.tsx'

type Field = { id: string; name: string; source: McpFields[string] }
function fields(value?: McpFields): Field[] {
  return Object.entries(value ?? {}).map(([name, source]) => ({ id: crypto.randomUUID(), name, source }))
}

function Variables({
  local,
  rows,
  set,
}: {
  local: boolean
  rows: Field[]
  set: (rows: Field[]) => void
}) {
  const tr = useT()
  function change(row: Field, patch: Partial<Field>) {
    set(rows.map((x) => (x === row ? { ...row, ...patch } : x)))
  }
  return (
    <div className="mcp-stack">
      <div className="row wrap">
        <strong className="grow">{tr(local ? 'mcp.env' : 'mcp.headers')}</strong>
        <button
          className="secondary"
          type="button"
          onClick={() =>
            set([...rows, { id: crypto.randomUUID(), name: '', source: { kind: 'secret' } }])
          }
        >
          <Plus />
          {tr(local ? 'mcp.addEnv' : 'mcp.addHeader')}
        </button>
      </div>
      {rows.length > 0 && <small>{tr('mcp.fieldHelp')}</small>}
      {rows.map((row) => (
        <div className="mcp-field" key={row.id}>
          <div className="row">
            <label className="field grow">
              {tr(local ? 'mcp.envKey' : 'mcp.headerKey')}
              <input
                value={row.name}
                autoComplete="off"
                spellCheck={false}
                dir="ltr"
                onChange={(e) => change(row, { name: e.target.value })}
              />
            </label>
            <Icon
              label={tr('mcp.deleteField', { name: row.name })}
              onClick={() => set(rows.filter((x) => x !== row))}
            >
              <Trash2 />
            </Icon>
          </div>
          {row.name && !(local ? mcpEnvKey(row.name) : mcpHeaderName(row.name)) && (
            <small className="negative">{tr(local ? 'mcp.invalidEnv' : 'mcp.invalidHeader')}</small>
          )}
          <div className="row field-row">
            <label className="field grow">
              {tr('mcp.valueSource')}
              <select
                value={row.source.kind}
                onChange={(e) => {
                  const kind = e.target.value
                  change(row, {
                    source:
                      kind === 'env'
                        ? { kind, name: '' }
                        : kind === 'literal'
                          ? { kind, value: '' }
                          : { kind: 'secret' },
                  })
                }}
              >
                <option value="secret">{tr('mcp.secret')}</option>
                <option value="env">{tr('mcp.fromEnv')}</option>
                <option value="literal">{tr('mcp.literal')}</option>
              </select>
            </label>
            {row.source.kind !== 'secret' && (
              <label className="field grow">
                {tr(row.source.kind === 'env' ? 'mcp.variableName' : 'mcp.value')}
                <input
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  value={row.source.kind === 'literal' ? row.source.value : row.source.name}
                  onChange={(e) =>
                    change(row, {
                      source:
                        row.source.kind === 'env'
                          ? { kind: 'env', name: e.target.value }
                          : { kind: 'literal', value: e.target.value },
                    })
                  }
                />
              </label>
            )}
          </div>
          {row.source.kind === 'literal' && <small className="muted">{tr('mcp.literalHint')}</small>}
        </div>
      ))}
    </div>
  )
}

export function counterpart(servers: McpServer[], name: string, scope: McpScope) {
  if (scope !== 'project') return
  return servers.find((s) => s.scope === 'global' && mcpNameKey(s.name) === mcpNameKey(name))
}

export function OverrideNotice({ other }: { other: McpServer }) {
  const tr = useT()
  return (
    <div className="mcp-stack">
      <p className="negative">{tr('mcp.overrideWarning')}</p>
      <Target server={other} />
    </div>
  )
}

export function ServerEditor({
  target,
  servers,
  server,
  repair,
  save,
}: {
  target: DefinitionTarget
  servers: McpServer[]
  server?: McpServer
  repair?: { config?: McpConfig; name?: string }
  save: (definition: McpDefinition) => Promise<void>
}) {
  const tr = useT()
  const { scope, online } = target
  const allowStdio = target.scope === 'global' || target.allowStdio
  const isolated = server?.invalidDefinition
  const initial = isolated ? undefined : (server ?? repair?.config)
  const stdio = initial?.transport === 'stdio' ? initial : undefined
  const http = initial?.transport === 'http' ? initial : undefined
  const [name, setName] = useState(initial?.name ?? repair?.name ?? '')
  const [kind, setKind] = useState(
    isolated ? server.transport : stdio ? 'stdio' : http?.legacySse ? 'sse' : 'http',
  )
  const local = kind === 'stdio'
  const [url, setUrl] = useState(http?.url ?? '')
  const [command, setCommand] = useState(stdio?.command ?? '')
  const [lines, setLines] = useState(stdio?.args.join('\n') ?? '')
  const [cwd, setCwd] = useState(stdio?.cwd ?? '')
  const [env, setEnv] = useState(() => fields(stdio?.env))
  const [headers, setHeaders] = useState(() => fields(http?.headers))
  const [bearer, setBearer] = useState<McpReference | undefined>(http?.bearer)
  const [advanced, expand] = useState(!!(cwd || headers.length || env.length || bearer))
  const [override, confirm] = useState(false)
  const validName = mcpName(name)
  const duplicate =
    validName &&
    !repair &&
    servers.some(
      (s) =>
        s.id !== server?.id &&
        (s.scope ?? 'project') === scope &&
        mcpNameKey(s.name) === mcpNameKey(name),
    )
  const other = validName && counterpart(servers, name, scope)
  const args = lines ? lines.split('\n') : []
  const rows = local ? env : headers
  const values = Object.fromEntries(rows.map(({ name, source }) => [name, source]))
  const config: McpConfig = local
    ? {
        name,
        transport: 'stdio',
        command,
        args,
        ...(cwd && { cwd }),
        ...(rows.length && { env: values }),
      }
    : {
        name,
        transport: 'http',
        url,
        ...(kind === 'sse' && { legacySse: true }),
        ...(rows.length && { headers: values }),
        ...(bearer && { bearer }),
      }
  const validTarget = local
    ? isMcpConfig({ name: 'server', transport: 'stdio', command, args })
    : mcpEndpoint(url)
  const invalidDirectory = local && !!cwd && !mcpCwd(cwd)
  const invalidFields =
    Object.keys(values).length !== rows.length ||
    (validName && validTarget && !invalidDirectory && !isMcpConfig(config))
  return (
    <DefinitionModal
      target={target}
      medium
      title={tr(
        repair ? 'mcp.repair' : isolated ? 'mcp.reenter' : server ? 'mcp.editTitle' : 'mcp.addTitle',
      )}
      submit={tr(repair ? 'mcp.apply' : server ? 'mcp.save' : 'mcp.add')}
      disabled={
        !online ||
        !validName ||
        duplicate ||
        (local && !allowStdio) ||
        invalidDirectory ||
        !validTarget ||
        invalidFields ||
        !!(other && !override)
      }
      onSubmit={async () => {
        await save({ config, ...(other && { otherScopeId: other.id }) })
      }}
    >
      {(server || repair) && <McpName name={server?.name ?? repair?.name ?? name} />}
      {scope === 'global' && <p className="muted">{tr('mcp.globalHint')}</p>}
      {isolated && <p className="mcp-warning">{tr('mcp.isolated')}</p>}
      <label className="field">
        {tr('mcp.name')}
        <input
          data-focus
          value={name}
          autoComplete="off"
          onChange={(e) => {
            setName(e.target.value)
            confirm(false)
          }}
        />
      </label>
      {duplicate ? (
        <small role="alert" className="negative">
          {tr('error.duplicate_mcp_server')}
        </small>
      ) : (
        !validName && <small className={name ? 'negative' : undefined}>{tr('mcp.nameHint')}</small>
      )}
      <label className="field">
        {tr('mcp.transport')}
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="http">{tr('mcp.http')}</option>
          <option value="stdio" disabled={!allowStdio}>
            {tr('mcp.local')}
          </option>
          <option value="sse">{tr('mcp.sse')}</option>
        </select>
      </label>
      {!allowStdio && <small>{tr('mcp.noShell')}</small>}
      {local ? (
        <>
          <label className="field">
            {tr('mcp.command')}
            <input
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
          </label>
          <label className="field">
            {tr('mcp.args')}
            <textarea
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={lines}
              onChange={(e) => setLines(e.target.value)}
            />
          </label>
          <small className={!validTarget && command ? 'negative' : undefined}>
            {tr(mcpNpx(command) && !mcpNpxPackage(args) ? 'mcp.npxArgs' : 'mcp.argHint')}
          </small>
        </>
      ) : (
        <>
          <label className="field">
            {tr('mcp.url')}
            <input
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={url}
              placeholder="https://example.org/mcp"
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <small className={url && !validTarget ? 'negative' : undefined}>{tr('mcp.urlHint')}</small>
        </>
      )}
      <button
        className="mcp-disclosure"
        type="button"
        aria-expanded={advanced}
        onClick={() => expand(!advanced)}
      >
        <ChevronDown />
        {tr(local ? 'mcp.localOptions' : 'mcp.httpOptions')}
      </button>
      {advanced && (
        <>
          {local ? (
            <label className="field">
              {tr('mcp.cwd')}
              <input
                dir="ltr"
                value={cwd}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setCwd(e.target.value)}
              />
            </label>
          ) : (
            <>
              <label className="field">
                {tr('mcp.bearer')}
                <select
                  value={bearer?.kind ?? ''}
                  onChange={(e) =>
                    setBearer(
                      e.target.value === 'env'
                        ? { kind: 'env', name: '' }
                        : e.target.value === 'literal'
                          ? { kind: 'literal', value: '' }
                          : e.target.value === 'secret'
                            ? { kind: 'secret' }
                            : undefined,
                    )
                  }
                >
                  <option value="">{tr('mcp.optional')}</option>
                  <option value="secret">{tr('mcp.secret')}</option>
                  <option value="env">{tr('mcp.fromEnv')}</option>
                  <option value="literal">{tr('mcp.literal')}</option>
                </select>
              </label>
              {bearer?.kind === 'env' && (
                <label className="field">
                  {tr('mcp.variableName')}
                  <input
                    value={bearer.name}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => setBearer({ kind: 'env', name: e.target.value })}
                  />
                </label>
              )}
              {bearer?.kind === 'literal' && (
                <>
                  <label className="field">
                    {tr('mcp.value')}
                    <input
                      dir="ltr"
                      value={bearer.value}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(e) => setBearer({ kind: 'literal', value: e.target.value })}
                    />
                  </label>
                  <small className="muted">{tr('mcp.literalHint')}</small>
                </>
              )}
            </>
          )}
          <Variables local={local} rows={rows} set={local ? setEnv : setHeaders} />
        </>
      )}
      {invalidDirectory && (
        <small className="negative" role="alert">
          {tr('mcp.invalidCwd')}
        </small>
      )}
      {invalidFields && (
        <small className="negative" role="alert">
          {tr('mcp.invalidFields')}
        </small>
      )}
      {other && (
        <>
          <OverrideNotice other={other} />
          <label className="row">
            <input type="checkbox" checked={override} onChange={(e) => confirm(e.target.checked)} />
            {tr('mcp.confirmScope')}
          </label>
        </>
      )}
      {server && (
        <p className="negative">{tr(scope === 'global' ? 'mcp.changeGlobal' : 'mcp.changeProject')}</p>
      )}
      <p className="muted">{tr('mcp.addHint')}</p>
    </DefinitionModal>
  )
}
