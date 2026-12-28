import { ArrowLeft, ChevronRight, FileText, MessagesSquare, RefreshCw } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  McpContentRequest,
  McpPreview,
  McpPrompt,
  McpResource,
  McpResourceTemplate,
  McpSelection,
  McpServer,
} from '../protocol/mcp.ts'
import { describe, Fault } from './client.ts'
import { useT } from './i18n.tsx'
import { McpName, mcpLabel } from './McpName.tsx'
import { focusStep, mcpPost, mcpView, Pages } from './McpShared.tsx'
import { Icon, lookup, Modal, useDialogs, useSite, useTree } from './ui.tsx'

type Entry = { server: McpServer } & (
  | { kind: 'resource'; item: McpResource }
  | { kind: 'template'; item: McpResourceTemplate }
  | { kind: 'prompt'; item: McpPrompt }
)
const kinds = { resource: 'mcp.resources', template: 'mcp.templates', prompt: 'mcp.prompts' } as const
function entries(server: McpServer): Entry[] {
  const catalog = server.catalog
  if (!catalog) return []
  return [
    ...catalog.resources.map((item) => ({ server, kind: 'resource' as const, item })),
    ...catalog.templates.map((item) => ({ server, kind: 'template' as const, item })),
    ...catalog.prompts.map((item) => ({ server, kind: 'prompt' as const, item })),
  ]
}
function identifier(entry: Entry) {
  if (entry.kind === 'prompt') return entry.item.name
  return entry.kind === 'resource' ? entry.item.uri : entry.item.uriTemplate
}
function selection(entry: Entry, values: Record<string, string>): McpSelection {
  if (entry.kind === 'resource') return { kind: 'resource', uri: entry.item.uri }
  const args = Object.fromEntries(
    entry.item.arguments.flatMap(({ name }) =>
      Object.hasOwn(values, name) && values[name] ? [[name, values[name]]] : [],
    ),
  )
  return entry.kind === 'prompt'
    ? { kind: 'prompt', name: entry.item.name, arguments: args }
    : { kind: 'template', uriTemplate: entry.item.uriTemplate, arguments: args }
}
function matches(request: McpContentRequest, result: McpPreview) {
  return (
    result.id === request.id &&
    result.revision === request.revision &&
    result.sessionId === request.sessionId &&
    result.branch === request.branch &&
    result.requestId === request.requestId &&
    result.kind === request.selection.kind
  )
}

export function McpBrowse({ branch, insert }: { branch: string; insert: (text: string) => void }) {
  const tr = useT()
  const { space, online, refresh } = useSite()
  const { branch: current, snapshot, writable } = useTree()
  const { close } = useDialogs()
  const [servers, setServers] = useState<McpServer[]>()
  const [filter, choose] = useState('')
  const [kind, show] = useState('')
  const [query, search] = useState('')
  const [entry, pick] = useState<Entry>()
  const [values, setValues] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<McpPreview>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [loadError, setLoadError] = useState('')
  const active = useRef<AbortController | null>(null)
  const content = useRef<HTMLDivElement>(null)
  const allowed = online && writable && space.trusted && !space.readOnly && current.id === branch
  const valid =
    entry && servers?.some((s) => s.id === entry.server.id && s.revision === entry.server.revision)
  const stale = !!entry && (!valid || !!loadError)
  const enabled = servers ?? []
  const list = enabled.filter((server) => !filter || server.id === filter).flatMap(entries)
  const term = query.toLowerCase().trim()
  const found = list.filter(
    (e) =>
      (!kind || kind === e.kind) &&
      [e.server.name, e.item.name, e.item.description, identifier(e)].some((v) =>
        v?.toLowerCase().includes(term),
      ),
  )
  useEffect(() => {
    if (!allowed) return
    const controller = new AbortController()
    const { signal } = controller
    mcpView(space, signal).then(
      (view) => {
        if (signal.aborted) return
        const available = view.servers.filter(
          (s) => s.status === 'enabled' && !s.shadowedBy && s.revision,
        )
        setServers(available)
        choose((old) => (available.some((s) => s.id === old) ? old : ''))
        setLoadError('')
      },
      (e) => {
        if (!signal.aborted) setLoadError(describe(e))
      },
    )
    return () => controller.abort()
  }, [allowed, space])
  useLayoutEffect(() => {
    if (!allowed || stale) {
      active.current?.abort()
      setPreview(undefined)
      setBusy(false)
    }
    return () => active.current?.abort()
  }, [allowed, stale])
  useLayoutEffect(() => {
    if (!entry && !preview) return
    const box = content.current
    box?.scrollTo(0, 0)
    box?.querySelector<HTMLElement>('[data-step]')?.focus()
  }, [entry, preview])

  function back() {
    active.current?.abort()
    setBusy(false)
    fail('')
    if (preview) setPreview(undefined)
    else {
      pick(undefined)
      setValues({})
    }
  }
  async function read() {
    if (!entry?.server.revision || busy || stale || !allowed) return
    const body: McpContentRequest = {
      id: entry.server.id,
      revision: entry.server.revision,
      sessionId: snapshot.sessionId,
      branch,
      requestId: crypto.randomUUID(),
      confirmed: true,
      selection: selection(entry, values),
    }
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    signal.addEventListener(
      'abort',
      () => {
        void mcpPost(space, '/mcp/cancel', { id: body.id, requestId: body.requestId }).catch(() => {})
      },
      { once: true },
    )
    setBusy(true)
    fail('')
    try {
      const result = await mcpPost(space, '/mcp/content', body, signal)
      if (signal.aborted) return
      if (!matches(body, result) || result.server !== entry.server.name) throw new Fault('stale_mcp')
      setPreview(result)
    } catch (e) {
      if (!signal.aborted) fail(describe(e))
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }
  async function confirm() {
    if (!preview || busy || !allowed || stale) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    fail('')
    try {
      const view = await mcpView(space, controller.signal)
      if (controller.signal.aborted) return
      if (
        !view.servers.some(
          (s) =>
            s.id === preview.id &&
            s.status === 'enabled' &&
            !s.shadowedBy &&
            s.revision === preview.revision,
        )
      ) {
        setPreview(undefined)
        setServers(view.servers.filter((s) => s.status === 'enabled' && !s.shadowedBy && s.revision))
        throw new Fault('stale_mcp')
      }
      const source = tr('mcp.source', { server: mcpLabel(preview.server), name: mcpLabel(preview.name) })
      insert([source, ...(preview.uri ? [preview.uri] : []), preview.text].join('\n'))
      close()
    } catch (e) {
      if (!controller.signal.aborted) fail(describe(e))
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }
  const args = entry && entry.kind !== 'resource' ? entry.item.arguments : []
  const missing = args.some(
    (arg) => arg.required && (!Object.hasOwn(values, arg.name) || !values[arg.name].trim()),
  )
  return (
    <Modal
      title={tr('mcp.browse')}
      medium
      contentRef={content}
      foot={
        entry &&
        allowed &&
        !stale && (
          <button
            type="button"
            className="primary"
            disabled={busy || missing}
            onClick={preview ? confirm : read}
          >
            {tr(busy ? 'common.processing' : preview ? 'mcp.insert' : 'mcp.preview')}
          </button>
        )
      }
    >
      <div className="row wrap">
        <strong className="grow">{tr('mcp.destination', { branch: lookup(snapshot, branch) })}</strong>
        {!entry && (
          <Icon label={tr('mcp.refresh')} disabled={!allowed} onClick={refresh}>
            <RefreshCw />
          </Icon>
        )}
      </div>
      {!allowed ? (
        <p role="alert">{tr('error.mcp_unavailable')}</p>
      ) : entry ? (
        <div className="mcp-stack">
          <div className="row wrap">
            <button type="button" onClick={back}>
              <ArrowLeft />
              {tr('mcp.back')}
            </button>
            <small>
              {tr(kinds[entry.kind])} · <McpName name={entry.server.name} />
            </small>
          </div>
          {stale ? (
            <p role="alert" className="negative">
              {loadError || tr('error.stale_mcp')}
            </p>
          ) : (
            <>
              <strong tabIndex={-1} data-step>
                <McpName name={preview?.name ?? entry.item.name} />
              </strong>
              {(preview?.uri || entry.kind !== 'prompt') && (
                <p className="path">{preview?.uri ?? identifier(entry)}</p>
              )}
              {preview ? (
                <>
                  <pre className="mcp-target raw" dir="auto">
                    {preview.text}
                  </pre>
                  <small>{tr('mcp.previewHelp')}</small>
                </>
              ) : (
                <>
                  {entry.item.description && <p className="raw">{entry.item.description}</p>}
                  {args.map((arg) => (
                    <label key={arg.name} className="field">
                      <span>
                        <bdi>{arg.name}</bdi> · {tr(arg.required ? 'mcp.required' : 'mcp.optionalArg')}
                      </span>
                      {arg.description && <small>{arg.description}</small>}
                      <input
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy}
                        required={arg.required}
                        value={Object.hasOwn(values, arg.name) ? values[arg.name] : ''}
                        onChange={(e) => setValues({ ...values, [arg.name]: e.target.value })}
                      />
                    </label>
                  ))}
                  <p className="muted">{tr('mcp.readHelp')}</p>
                </>
              )}
              {error && (
                <p className="negative" role="alert">
                  {error}
                </p>
              )}
            </>
          )}
        </div>
      ) : loadError ? (
        <p className="negative" role="alert">
          {loadError}
        </p>
      ) : !servers ? (
        <p role="status">{tr('common.loading')}</p>
      ) : !enabled.length ? (
        <p>{tr('mcp.enableFirst')}</p>
      ) : (
        <>
          <div className="row field-row">
            <label className="field grow">
              {tr('mcp.server')}
              <select value={filter} onChange={(e) => choose(e.target.value)}>
                <option value="">{tr('mcp.allServers')}</option>
                {enabled.map((s) => (
                  <option key={s.id} value={s.id}>
                    {mcpLabel(s.name)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field grow">
              {tr('mcp.category')}
              <select value={kind} onChange={(e) => show(e.target.value)}>
                <option value="">{tr('mcp.all')}</option>
                {Object.entries(kinds).map(([value, label]) => (
                  <option key={value} value={value}>
                    {tr(label)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <input
            ref={focusStep}
            type="search"
            autoComplete="off"
            value={query}
            onChange={(e) => search(e.target.value)}
            aria-label={tr('mcp.searchContent')}
            placeholder={tr('mcp.searchContent')}
          />
          {!found.length && <p role="status">{tr(list.length ? 'mcp.noResults' : 'mcp.noContent')}</p>}
          <Pages key={JSON.stringify([filter, kind, query])} items={found}>
            {(e) => (
              <button
                className="row mcp-entry"
                type="button"
                key={JSON.stringify([e.server.id, e.kind, identifier(e)])}
                onClick={() => pick(e)}
              >
                {e.kind === 'prompt' ? <MessagesSquare /> : <FileText />}
                <span className="grow">
                  <strong>
                    <McpName name={e.item.name} />
                  </strong>
                  <small>
                    {tr(kinds[e.kind])} · <McpName name={e.server.name} />
                  </small>
                  {e.kind !== 'prompt' && <small dir="ltr">{identifier(e)}</small>}
                </span>
                <ChevronRight />
              </button>
            )}
          </Pages>
        </>
      )}
    </Modal>
  )
}
