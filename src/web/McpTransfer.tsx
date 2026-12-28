import { Download, FileUp, Plus, RefreshCw, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { isMcpConfig, mcpNameKey } from '../policy/mcp.ts'
import type {
  McpDefinition,
  McpFormat,
  McpImportItem,
  McpImportPreview,
  McpRoutes,
  McpServer,
} from '../protocol/mcp.ts'
import { describe, Fault } from './client.ts'
import { useT } from './i18n.tsx'
import { counterpart, OverrideNotice, ServerEditor } from './McpEditor.tsx'
import { McpName } from './McpName.tsx'
import {
  type DefinitionForm,
  DefinitionModal,
  type DefinitionTarget,
  describeGlobalMcp,
  focusStep,
  sourceOf,
  Target,
} from './McpShared.tsx'
import { CopyText, Icon } from './ui.tsx'

const formats = ['claude', 'vscode', 'codex'] as const
type Row = McpImportItem & { selected: boolean; key: string }
function repeated(names: string[]) {
  return new Set(names.map(mcpNameKey)).size !== names.length
}

type DefinitionActions = {
  servers: McpServer[]
  open: (form: DefinitionForm) => void
  add: (definition: McpDefinition) => Promise<void>
  preview: (text: string, signal: AbortSignal) => Promise<McpImportPreview>
  apply: (items: (McpDefinition & { replaceId?: string })[]) => Promise<void>
  exportText: (body: McpRoutes['/mcp/export']['body']) => Promise<{ text: string }>
}

export function DefinitionToolbar({
  servers,
  open,
  add,
  preview,
  apply,
  exportText,
  ready,
  refresh,
}: DefinitionActions & { ready: boolean; refresh?: () => void }) {
  const tr = useT()
  const exportable = servers.filter((s) => !s.invalidDefinition)
  return (
    <div className="row wrap">
      <button
        type="button"
        className="primary mcp-add"
        disabled={!ready}
        onClick={() => open((target) => <ServerEditor target={target} servers={servers} save={add} />)}
      >
        <Plus />
        {tr('mcp.add')}
      </button>
      <button
        type="button"
        className="secondary"
        disabled={!ready}
        onClick={() =>
          open((target) => (
            <ImportServers
              target={target}
              servers={servers}
              open={open}
              previewText={preview}
              apply={apply}
            />
          ))
        }
      >
        <Upload />
        {tr('mcp.import')}
      </button>
      <button
        type="button"
        className="secondary"
        disabled={!ready || !exportable.length}
        onClick={() =>
          open((target) => (
            <ExportServers target={target} servers={exportable} exportText={exportText} />
          ))
        }
      >
        <Download />
        {tr('mcp.export')}
      </button>
      <span className="grow" />
      <Icon label={tr('mcp.refresh')} disabled={!refresh} onClick={() => refresh?.()}>
        <RefreshCw />
      </Icon>
    </div>
  )
}

function ImportServers({
  target,
  servers,
  open,
  previewText,
  apply,
}: Pick<DefinitionActions, 'servers' | 'open' | 'apply'> & {
  target: DefinitionTarget
  previewText: DefinitionActions['preview']
}) {
  const tr = useT()
  const { online, scope } = target
  const allowStdio = target.scope === 'global' || target.allowStdio
  const input = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [format, setFormat] = useState<McpFormat>()
  const [rows, setRows] = useState<Row[]>([])
  const [ready, setReady] = useState(false)
  const [reading, setReading] = useState(false)
  const [error, fail] = useState('')
  const operation = useRef<AbortController | null>(null)
  useEffect(() => () => operation.current?.abort(), [])
  const items = rows.flatMap(({ selected, config, conflictId, otherScopeId }) =>
    selected &&
    config &&
    (config.transport !== 'stdio' || allowStdio) &&
    !existing(config.name)?.invalidDefinition
      ? [{ config, replaceId: conflictId, otherScopeId }]
      : [],
  )
  const duplicate = repeated(items.map((item) => item.config.name))
  function update(row: Row, patch: Partial<Row>) {
    setRows((current) => current.map((x) => (x.key === row.key ? { ...x, ...patch } : x)))
  }
  function existing(name: string) {
    return servers.find(
      (s) => (s.scope ?? 'project') === scope && mcpNameKey(s.name) === mcpNameKey(name),
    )
  }
  function correct(row: Row, { config, otherScopeId }: McpDefinition) {
    const conflictId = existing(config.name)?.id
    update(row, { config, name: config.name, issues: [], conflictId, otherScopeId, selected: false })
  }
  async function preview() {
    if (!input.current || !file.current || reading) return
    const selected = file.current.files?.[0]
    const raw = input.current.value
    // Drop the source before waiting for the server. Only normalized definitions
    // can return to the review step, including after a failed preview.
    input.current.value = ''
    file.current.value = ''
    setReady(false)
    setReading(true)
    fail('')
    const controller = new AbortController()
    operation.current = controller
    try {
      if (selected && selected.size > 1024 * 1024) throw new Fault('too_large')
      const text = selected ? await selected.text() : raw
      if (new TextEncoder().encode(text).length > 1024 * 1024) throw new Fault('too_large')
      controller.signal.throwIfAborted()
      const result = await previewText(text, controller.signal)
      if (controller.signal.aborted) return
      if (!result.items.length) throw new Fault('invalid_mcp_config')
      // A replacement must show the exact definition that will be removed or shadowed.
      for (const { config, conflictId, otherScopeId } of result.items) {
        if (!config) continue
        if (!isMcpConfig(config)) throw new Fault('invalid_mcp_config')
        if (existing(config.name)?.invalidDefinition) continue
        if (
          existing(config.name)?.id !== conflictId ||
          counterpart(servers, config.name, scope)?.id !== otherScopeId
        )
          throw new Fault('stale_mcp')
      }
      setRows(
        result.items.map((item) => ({
          ...item,
          key: crypto.randomUUID(),
          selected:
            !!item.config &&
            !existing(item.config.name)?.invalidDefinition &&
            (item.config.transport !== 'stdio' || allowStdio) &&
            !item.conflictId &&
            !item.otherScopeId &&
            !item.issues.length,
        })),
      )
      setFormat(result.format)
    } catch (e) {
      if (!controller.signal.aborted)
        fail(
          scope === 'global'
            ? describeGlobalMcp(e)
            : describe(e instanceof Fault ? e : new Fault('invalid_mcp_config')),
        )
    } finally {
      setReading(false)
    }
  }
  return (
    <DefinitionModal
      target={target}
      medium
      title={tr('mcp.import')}
      submit={format ? tr('mcp.confirmImport', { count: items.length }) : undefined}
      disabled={!online || !items.length || items.length > 16 || duplicate}
      foot={
        format ? (
          <button
            type="button"
            onClick={() => {
              setFormat(undefined)
              setRows([])
            }}
          >
            {tr('mcp.restart')}
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={!ready || !online || reading}
            onClick={preview}
          >
            {tr(reading ? 'common.reading' : 'mcp.preview')}
          </button>
        )
      }
      onSubmit={
        format
          ? async () => {
              await apply(items)
            }
          : undefined
      }
    >
      {!format ? (
        <>
          {scope === 'global' && <p className="muted">{tr('mcp.globalHint')}</p>}
          <p className="muted">{tr('mcp.formats')}</p>
          <label className="field">
            {tr('mcp.paste')}
            <textarea
              className="mcp-source"
              ref={input}
              rows={6}
              data-focus
              autoComplete="off"
              spellCheck={false}
              disabled={reading}
              onChange={(e) => {
                if (file.current) file.current.value = ''
                setReady(!!e.target.value.trim())
              }}
            />
          </label>
          <label className="field">
            <span className="row">
              <FileUp />
              {tr('mcp.file')}
            </span>
            <input
              ref={file}
              type="file"
              accept=".json,.jsonc,.toml"
              disabled={reading}
              onChange={(e) => {
                if (input.current) input.current.value = ''
                setReady(!!e.target.files?.length)
              }}
            />
          </label>
          <small>{tr('mcp.importHelp')}</small>
          {error && (
            <p className="negative" role="alert">
              {error}
            </p>
          )}
        </>
      ) : (
        <>
          <strong tabIndex={-1} ref={focusStep}>
            {tr(format === 'claude' ? 'mcp.claude' : format === 'codex' ? 'mcp.codex' : 'mcp.vscode')}
          </strong>
          <p className="muted">{tr('mcp.reviewImport')}</p>
          {rows.map((row, index) => {
            const denied = row.config?.transport === 'stdio' && !allowStdio
            const other = row.config && counterpart(servers, row.config.name, scope)
            const conflict = row.config && existing(row.config.name)
            const blocked = conflict?.invalidDefinition
            const name = row.config?.name ?? row.name ?? tr('mcp.item', { index: index + 1 })
            return (
              <div className="setting mcp-stack" key={row.key}>
                <div className="row wrap">
                  <label className="row grow mcp-import-name">
                    <input
                      type="checkbox"
                      checked={row.selected}
                      disabled={!row.config || denied || blocked}
                      onChange={(e) => update(row, { selected: e.target.checked })}
                    />
                    {tr(
                      !row.config || blocked
                        ? 'mcp.fixFirst'
                        : row.conflictId
                          ? 'mcp.replace'
                          : 'mcp.include',
                    )}
                    <McpName name={name} />
                  </label>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() =>
                      open((destination) => (
                        <ServerEditor
                          target={destination}
                          servers={servers}
                          repair={{ name: row.name, config: row.config }}
                          save={async (definition) => correct(row, definition)}
                        />
                      ))
                    }
                  >
                    {tr('mcp.repair')}
                  </button>
                </div>
                {row.config && <Target server={row.config} />}
                {denied && <small role="alert">{tr('mcp.noShell')}</small>}
                {row.issues.map(({ code, field }) => (
                  <p key={code + '/' + field} className="mcp-warning">
                    {tr(`mcp.issue.${code}`)}
                    {field && (
                      <>
                        {' '}
                        · <bdi>{field}</bdi>
                      </>
                    )}
                  </p>
                ))}
                {conflict && (
                  <>
                    <p className="negative">
                      {tr(
                        blocked
                          ? 'mcp.blockedReplace'
                          : scope === 'global'
                            ? 'mcp.changeGlobal'
                            : 'mcp.changeProject',
                      )}
                    </p>
                    <Target server={conflict} />
                  </>
                )}
                {other && <OverrideNotice other={other} />}
              </div>
            )
          })}
          {items.length > 16 && (
            <p role="alert" className="negative">
              {tr('mcp.batchLimit')}
            </p>
          )}
          {duplicate && (
            <p role="alert" className="negative">
              {tr('mcp.duplicates')}
            </p>
          )}
        </>
      )}
    </DefinitionModal>
  )
}

function ExportServers({
  target,
  servers,
  exportText,
}: Pick<DefinitionActions, 'servers' | 'exportText'> & { target: DefinitionTarget }) {
  const tr = useT()
  const { online } = target
  const [selected, set] = useState(() =>
    servers.filter((s) => target.scope === 'global' || !s.shadowedBy),
  )
  const [format, choose] = useState<McpFormat>('claude')
  const [text, show] = useState('')
  const duplicate = repeated(selected.map((s) => s.name))
  function download() {
    const link = document.createElement('a')
    link.download = 'mcp-' + format + (format === 'codex' ? '.toml' : '.json')
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 0)
  }
  return (
    <DefinitionModal
      target={target}
      medium
      title={tr('mcp.export')}
      submit={text ? undefined : tr('mcp.preview')}
      disabled={!online || duplicate || !selected.length}
      foot={
        text ? (
          <button type="button" onClick={() => show('')}>
            {tr('mcp.back')}
          </button>
        ) : undefined
      }
      onSubmit={
        text
          ? undefined
          : async () => {
              const result = await exportText({
                format,
                ids: selected.map((s) => s.id),
              })
              show(result.text)
              return false
            }
      }
    >
      <p className="muted">{tr('mcp.exportHelp')}</p>
      {text ? (
        <>
          <div className="row wrap">
            <button type="button" className="primary" onClick={download} ref={focusStep}>
              <Download />
              {tr('mcp.download')}
            </button>
            <CopyText text={text} />
          </div>
          <pre className="mcp-target raw" dir="ltr">
            {text}
          </pre>
        </>
      ) : (
        <>
          <label className="field">
            {tr('mcp.format')}
            <select value={format} onChange={(e) => choose(e.target.value as McpFormat)}>
              {formats.map((f) => (
                <option key={f} value={f}>
                  {tr(`mcp.${f}`)}
                </option>
              ))}
            </select>
          </label>
          {servers.map((s) => (
            <label key={s.id} className="row">
              <input
                type="checkbox"
                checked={selected.includes(s)}
                onChange={(e) =>
                  set(e.target.checked ? [...selected, s] : selected.filter((item) => item !== s))
                }
              />
              <McpName name={s.name} />
              <small>{sourceOf(s)}</small>
            </label>
          ))}
          {duplicate && (
            <p className="negative" role="alert">
              {tr('mcp.duplicates')}
            </p>
          )}
        </>
      )}
    </DefinitionModal>
  )
}
