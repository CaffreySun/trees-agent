import { ExternalLink } from 'lucide-react'
import { type RefObject, useLayoutEffect, useRef, useState } from 'react'
import { mcpEndpoint, mcpNpx } from '../policy/mcp.ts'
import type { McpRemember, McpServer, McpView, ProjectMcpChange } from '../protocol/mcp.ts'
import { describe, Fault } from './client.ts'
import { useT } from './i18n.tsx'
import { mcpPost, mcpView } from './McpProject.ts'
import { focusStep, mcpFault, mcpProblem, sourceOf, Target } from './McpShared.tsx'
import { Modal, useDialogs, useProjectSettings } from './ui.tsx'

type InputRef = RefObject<HTMLInputElement | null>
function take(ref: InputRef) {
  const value = ref.current?.value ?? ''
  if (ref.current) ref.current.value = ''
  return value
}
function remember(ref: InputRef): McpRemember {
  return ref.current ? { remember: true, passphrase: take(ref) } : {}
}
function Passphrase({ input }: { input: InputRef }) {
  const tr = useT()
  return (
    <label className="field">
      {tr('mcp.passphrase')}
      <input type="password" required autoComplete="off" ref={input} />
      <small>{tr('mcp.phraseHint')}</small>
    </label>
  )
}
function Remember({ input }: { input: InputRef }) {
  const tr = useT()
  const [enabled, set] = useState(false)
  return (
    <>
      <label className="row">
        <input type="checkbox" checked={enabled} onChange={(e) => set(e.target.checked)} />
        {tr('mcp.remember')}
      </label>
      {enabled && <Passphrase input={input} />}
    </>
  )
}

export function changeTarget(server: McpServer) {
  return {
    id: server.id,
    confirmed: true as const,
    ...(server.revision && { revision: server.revision }),
  }
}

type Confirm = 'test' | 'enable' | 'remove' | 'unlock' | 'forget' | 'logout'
const prompts = {
  test: ['mcp.test', 'mcp.confirmTest', 'mcp.testHint'],
  enable: ['mcp.enable', 'mcp.confirmEnable', 'mcp.enableHint'],
  remove: ['mcp.remove', 'mcp.confirmRemove', 'mcp.removeHint'],
  unlock: ['mcp.unlock', 'mcp.unlock', 'mcp.unlockHint'],
  logout: ['mcp.logout', 'mcp.logout', 'mcp.logoutHint'],
  forget: ['mcp.forget', 'mcp.forget', 'mcp.forgetHint'],
} as const
export function ConfirmServer({
  server,
  kind,
  run,
  save,
}: {
  server: McpServer
  kind: Confirm
  run: (action: ProjectMcpChange) => void
  save: (action: ProjectMcpChange) => Promise<void>
}) {
  const tr = useT()
  const { space, online } = useProjectSettings()
  const token = useRef<HTMLInputElement>(null)
  const passphrase = useRef<HTMLInputElement>(null)
  const slots = useRef<HTMLDivElement>(null)
  const local = server.transport === 'stdio'
  const connect = kind === 'enable' || kind === 'test'
  const stored = server.auth?.remembered
  const oauth = server.auth?.oauth?.status === 'authorized'
  const bearer = !local && !oauth && server.bearer?.kind !== 'env' && server.bearer?.kind !== 'literal'
  const secrets = Object.entries((local ? server.env : server.headers) ?? {}).filter(
    ([, value]) => value.kind === 'secret',
  )
  const [title, submit, hint] = prompts[kind]
  const blockedConnect = connect && (space.readOnly || (local && !space.allowShell))
  return (
    <Modal
      title={tr(title)}
      submit={tr(submit)}
      danger={kind === 'remove' || kind === 'forget' || kind === 'logout'}
      disabled={!online || !space.trusted || blockedConnect}
      onSubmit={async () => {
        const target = changeTarget(server)
        if (kind === 'remove') return save({ kind, ...target })
        if (kind === 'test' || kind === 'enable') {
          const value = take(token).trim()
          const fields = Array.from(slots.current?.querySelectorAll('input') ?? []).flatMap(
            (input, i) => {
              const secret = input.value
              input.value = ''
              return secret ? [[secrets[i][0], secret]] : []
            },
          )
          run({
            kind,
            ...target,
            ...(value && { token: value }),
            ...(fields.length && { secrets: Object.fromEntries(fields) }),
            ...remember(passphrase),
          })
          return
        }
        if (!target.revision) throw new Fault('stale_mcp')
        if (kind === 'unlock')
          return save({ kind, ...target, revision: target.revision, passphrase: take(passphrase) })
        await save({ kind, ...target, revision: target.revision })
      }}
    >
      <p className="path">{space.root}</p>
      <strong>{sourceOf(server)}</strong>
      <Target server={server} />
      <p>{tr(hint)}</p>
      {connect && space.readOnly && <p className="negative">{tr('mcp.readOnly')}</p>}
      {connect && local && !space.allowShell && <p>{tr('mcp.noShell')}</p>}
      {kind === 'unlock' && <Passphrase input={passphrase} />}
      {connect && (
        <>
          {local && <p className="negative">{tr('mcp.localRisk')}</p>}
          {local && mcpNpx(server.command) && <p className="negative">{tr('mcp.npx')}</p>}
          <p className="muted">{tr('mcp.risk')}</p>
          {stored && !stored.locked && <p>{tr('mcp.usingSaved')}</p>}
          {oauth && <p>{tr('mcp.oauthActive')}</p>}
          {bearer && (
            <>
              <label className="field">
                {tr(server.bearer ? 'mcp.bearer' : 'mcp.token')}
                <input
                  type="password"
                  autoComplete="off"
                  ref={token}
                  required={!!server.bearer && !stored}
                />
              </label>
              <small>{tr('mcp.tokenHint')}</small>
            </>
          )}
          {!!secrets.length && (
            <div ref={slots} className="mcp-stack">
              {secrets.map(([name]) => (
                <label key={name} className="field">
                  {tr('mcp.provide', { name })}
                  <input type="password" autoComplete="off" required={!stored} />
                </label>
              ))}
            </div>
          )}
          {(bearer || !!secrets.length) && server.revision && <Remember input={passphrase} />}
        </>
      )}
    </Modal>
  )
}

function browserAddress(raw: string) {
  try {
    const url = new URL(raw)
    if (
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.hash &&
      mcpEndpoint(url.origin)
    )
      return url
  } catch {}
  throw new Fault('mcp_oauth_failed')
}

export function OAuth({ server, reload }: { server: McpServer; reload: () => void }) {
  const tr = useT()
  const { space, online } = useProjectSettings()
  const { close } = useDialogs()
  const [clientId, setClient] = useState('')
  const [issuer, setIssuer] = useState('')
  const [scopes, setScopes] = useState('')
  const [hasSecret, setSecret] = useState(false)
  const secret = useRef<HTMLInputElement>(null)
  const phrase = useRef<HTMLInputElement>(null)
  const [working, setWorking] = useState(false)
  const [error, fail] = useState('')
  const [origin, show] = useState('')
  const [revision, setRevision] = useState(server.revision)
  const address = useRef<URL | null>(null)
  const active = useRef<AbortController | null>(null)
  const valid = (!issuer || mcpEndpoint(issuer)) && (!hasSecret || !!(issuer && clientId.trim()))
  useLayoutEffect(() => () => active.current?.abort(), [])
  async function start() {
    if (!revision || !valid || active.current) return
    if (phrase.current && !phrase.current.reportValidity()) return
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    const id = server.id
    const flowId = crypto.randomUUID()
    let timer: number | undefined
    const cancel = () => {
      clearTimeout(timer)
      address.current = null
      void mcpPost(space, '/mcp', { kind: 'cancelOAuth', id, flowId, confirmed: true }).catch(() => {})
    }
    signal.addEventListener('abort', cancel, { once: true })
    function finish() {
      signal.removeEventListener('abort', cancel)
      active.current = null
      address.current = null
      setWorking(false)
      show('')
    }
    function statusOf(result: McpView) {
      const latest = result.servers.find((s) => s.id === id)
      const status = latest?.auth?.oauth
      if (!status || status.flowId !== flowId) return
      // Discovery and callback failures both advance the revision. Only the
      // same failed flow can supply a new revision for an explicit retry.
      if (status.status === 'failed') setRevision(latest?.revision)
      return status
    }
    async function check() {
      try {
        const result = await mcpView(space, signal)
        if (signal.aborted) return
        const status = statusOf(result)
        if (!status) {
          finish()
          fail(tr('error.stale_mcp'))
        } else if (status.status === 'pending') {
          fail('')
          timer = window.setTimeout(check, 1000)
          return
        } else {
          finish()
          if (status.status === 'authorized') close()
          else fail(mcpProblem(status.error))
        }
        reload()
      } catch (e) {
        if (signal.aborted) return
        fail(describe(e))
        timer = window.setTimeout(check, 2000)
      }
    }
    fail('')
    setWorking(true)
    const clientSecret = take(secret)
    setSecret(false)
    try {
      const result = await mcpPost(
        space,
        '/mcp/oauth',
        {
          id,
          revision,
          confirmed: true,
          flowId,
          ...(clientId.trim() && { clientId: clientId.trim() }),
          ...(issuer && { issuer }),
          ...(clientSecret && { clientSecret }),
          ...(scopes.trim() && { scopes: scopes.trim().split(/\s+/) }),
          ...remember(phrase),
        },
        signal,
      )
      if (signal.aborted) return
      if (result.flowId !== flowId) throw new Fault('stale_mcp')
      address.current = browserAddress(result.authorizationUrl)
      show(address.current.origin)
      void check()
    } catch (e) {
      if (signal.aborted) return
      if (e instanceof Fault && e.status) {
        const result = await mcpView(space, signal).catch(() => undefined)
        if (signal.aborted) return
        if (result) {
          statusOf(result)
          reload()
        }
      } else controller.abort()
      finish()
      fail(describe(mcpFault(e)))
    }
  }
  return (
    <Modal
      title={tr('mcp.oauth')}
      back={tr(working ? 'mcp.cancelOAuth' : 'common.cancel')}
      foot={
        working ? (
          <span role="status">{tr('mcp.oauthPending')}</span>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={!online || !valid || !revision}
            onClick={start}
            ref={error ? focusStep : undefined}
          >
            {tr('mcp.startOAuth')}
          </button>
        )
      }
    >
      <p className="path">{space.root}</p>
      <Target server={server} />
      {working ? (
        <div className="mcp-stack">
          <p ref={focusStep} tabIndex={-1} role="status">
            {tr(origin ? 'mcp.authorizeHelp' : 'mcp.discovering')}
          </p>
          {origin && (
            <>
              <p className="path">{origin}</p>
              <button
                ref={focusStep}
                type="button"
                className="primary"
                disabled={!online}
                onClick={() => {
                  if (address.current) window.open(address.current.href, '_blank', 'noopener,noreferrer')
                }}
              >
                <ExternalLink />
                {tr('mcp.openOAuth')}
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          <p>{tr('mcp.oauthHelp')}</p>
          <details open={!!(clientId || issuer || scopes)}>
            <summary>{tr('mcp.registered')}</summary>
            <div className="mcp-stack">
              <label className="field">
                {tr('mcp.clientId')}
                <input
                  autoComplete="off"
                  value={clientId}
                  onChange={(e) => {
                    setClient(e.target.value)
                    take(secret)
                    setSecret(false)
                  }}
                />
              </label>
              <label className="field">
                {tr('mcp.issuer')}
                <input
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  value={issuer}
                  onChange={(e) => {
                    setIssuer(e.target.value)
                    take(secret)
                    setSecret(false)
                  }}
                />
              </label>
              <small>{tr('mcp.issuerHelp')}</small>
              <label className="field">
                {tr('mcp.clientSecret')}
                <input
                  type="password"
                  autoComplete="off"
                  disabled={!clientId.trim() || !issuer || !mcpEndpoint(issuer)}
                  ref={secret}
                  onChange={(e) => setSecret(!!e.target.value)}
                />
              </label>
              <label className="field">
                {tr('mcp.scopes')}
                <input autoComplete="off" value={scopes} onChange={(e) => setScopes(e.target.value)} />
              </label>
            </div>
          </details>
          <Remember input={phrase} />
        </>
      )}
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </Modal>
  )
}
