import { requireThat, TreesError } from '../core/ledger.ts'
import { sensitiveMcpField } from '../policy/mcp.ts'
import type { McpAuthView, McpCredentials, McpReference } from '../protocol/mcp.ts'
import { echoGuard, validHeaders, validToken } from './mcp-http-auth.ts'
import { login, type OAuthGrant, oauthFailure, renew, revoke, verifyGrant } from './mcp-oauth.ts'
import type { McpBinding, McpCredentialStore, McpRuntime } from './mcp-runtime.ts'
import { bindingKey, credentialFiles, eraseDefinition, type Vault } from './mcp-vault.ts'

export async function forgetRemovedMcpTarget(
  options: { data: string; verify: () => void },
  target: McpBinding,
) {
  try {
    eraseDefinition(options.data, target, options.verify)
  } catch {
    throw new TreesError('mcp_storage_unavailable')
  }
}

const missing = 'mcp_secret_required'
const invalid = 'invalid_mcp_config'
type State = {
  lifetime: AbortController
  vault?: Vault
  status?: McpAuthView['oauth']
  grant?: OAuthGrant
  refresh?: Promise<OAuthGrant>
  busy?: boolean
}

// A switch like "0" occurs in every JSON-RPC version. Only exempt known
// stdio settings with ordinary values, never secrets aliased to those names.
function ordinarySetting(key: string, value: string) {
  if (/^(?:HEADLESS|DEBUG|VERBOSE|CI|NO_COLOR|FORCE_COLOR)$/i.test(key))
    return /^(?:0|1|true|false)$/i.test(value)
  return (
    /^(?:LANG|LANGUAGE|LOCALE|LC_ALL|LC_MESSAGES)$/i.test(key) &&
    /^(?:C|POSIX|[a-z]{2,3}(?:[-_][a-z]{2})?)(?:\.UTF-?8)?$/i.test(value)
  )
}

function fields({ config }: McpBinding, input: McpCredentials, state: State) {
  const stored = state.vault?.records.fields
  const secrets = { ...stored?.secrets, ...input.secrets }
  const declared = config.transport === 'stdio' ? config.env : config.headers
  const resolved: Record<string, string> = Object.create(null)
  const guard = echoGuard()
  function read(ref: McpReference, value?: string, key?: string) {
    if (ref.kind === 'env')
      value = Object.hasOwn(process.env, ref.name) ? process.env[ref.name] : undefined
    requireThat(value && value.length <= 8192 && value.isWellFormed() && !value.includes('\0'), missing)
    const ordinary =
      config.transport === 'stdio' &&
      key &&
      ref.kind === 'env' &&
      !sensitiveMcpField(ref.name) &&
      ordinarySetting(key, value)
    if (!ordinary) guard.add(value)
    return value
  }
  for (const key of Object.keys(secrets)) {
    requireThat(declared && Object.hasOwn(declared, key) && declared[key].kind === 'secret', invalid)
  }
  for (const [key, ref] of Object.entries(declared ?? {})) {
    resolved[key] =
      ref.kind === 'literal'
        ? ref.value
        : read(ref, Object.hasOwn(secrets, key) ? secrets[key] : undefined, key)
  }
  const runtime: McpRuntime = { checkEcho: guard.check }
  const token = input.token ?? stored?.token
  if (config.transport === 'stdio') {
    requireThat(token === undefined, invalid)
    runtime.env = resolved
  } else {
    runtime.headers = validHeaders(resolved)
    if (state.grant) requireThat(token === undefined && config.bearer?.kind !== 'env', invalid)
    else if (config.bearer) {
      requireThat(config.bearer.kind !== 'env' || token === undefined, invalid)
      runtime.token = validToken(read(config.bearer, token))
    } else if (token !== undefined) {
      runtime.token = validToken(token)
      guard.add(runtime.token)
    }
  }
  return { runtime, guard, values: { token, secrets } }
}

export function mcpCredentials({
  data,
  identity,
  verify,
}: {
  data: string
  identity: string
  verify: () => void
}): McpCredentialStore {
  const states = new Map<string, State>()
  let closed = false
  function binding(target: McpBinding) {
    const key = bindingKey(identity, target)
    return { key, files: credentialFiles(data, target, key, verify) }
  }
  function current(target: McpBinding, source: AbortSignal) {
    verify()
    requireThat(!closed && !source.aborted, 'mcp_cancelled')
    const { key, files } = binding(target)
    const state: State = states.get(key) ?? { lifetime: new AbortController() }
    requireThat(!state.busy, 'mcp_busy')
    states.set(key, state)
    const signal = AbortSignal.any([source, state.lifetime.signal])
    function check() {
      requireThat(
        !signal.aborted && states.get(key) === state && bindingKey(identity, target) === key,
        'mcp_cancelled',
      )
      verify()
    }
    check()
    if (state.vault) files.unchanged(state.vault.snapshot)
    return { state, files, signal, check }
  }
  function releaseKey(key: string) {
    const state = states.get(key)
    states.delete(key)
    state?.lifetime.abort()
    state?.vault?.key.fill(0)
    if (state) {
      state.vault = undefined
      state.grant = undefined
    }
  }
  return {
    view(target) {
      const { files, key } = binding(target)
      const state = states.get(key)
      const view: McpAuthView = {}
      if (files.remembered()) view.remembered = { locked: !state?.vault }
      if (state?.status) view.oauth = { ...state.status }
      return view
    },
    async unlock(target, password, source) {
      const { files, state, check } = current(target, source)
      requireThat(files.remembered(), 'mcp_locked')
      state.busy = true
      try {
        const vault = await files.open(password, check, state.vault)
        check()
        state.vault = vault
        if (vault.records.oauth) {
          state.grant = vault.records.oauth
          state.status = { status: 'authorized', remembered: true }
        }
      } finally {
        state.busy = false
      }
    },
    async resolve(target, input, source) {
      const { state, files, check, signal } = current(target, source)
      requireThat(state.vault || !files.remembered(), 'mcp_locked')
      requireThat(state.status?.status !== 'failed', 'mcp_oauth_failed')
      const { runtime, values, guard } = fields(target, input, state)
      if (state.grant) {
        requireThat(target.config.transport === 'http', invalid)
        state.busy = true
        try {
          await verifyGrant(target.config.url, state.grant, signal)
          check()
        } finally {
          state.busy = false
        }
      }
      if (input.remember) {
        requireThat(input.token !== undefined || Object.keys(input.secrets ?? {}).length > 0, missing)
        state.busy = true
        try {
          const vault = await files.open(input.passphrase, check, state.vault)
          check()
          files.save(vault, 'fields', values)
          state.vault = vault
        } finally {
          state.busy = false
        }
      }
      if (state.grant) {
        const lifetime = state.lifetime.signal
        const protect = (grant: OAuthGrant) => {
          guard.add(grant.token)
          guard.add(grant.refresh)
          guard.add(grant.clientInformation.client_secret)
        }
        protect(state.grant)
        runtime.getToken = async (signal) => {
          function active() {
            requireThat(!lifetime.aborted && !signal.aborted, 'mcp_cancelled')
            verify()
            if (state.vault) files.unchanged(state.vault.snapshot)
          }
          active()
          const grant = state.grant
          requireThat(grant, 'mcp_auth_failed')
          let next = grant
          if (grant.expires !== undefined && grant.expires <= Date.now()) {
            // Coalesce concurrent requests. A cancelled caller never sends,
            // but another request may still need the newly rotated token.
            state.refresh ??= renew(grant, lifetime)
              .then((updated) => {
                requireThat(!lifetime.aborted && state.grant === grant, 'mcp_cancelled')
                verify()
                if (state.vault?.records.oauth === grant) files.save(state.vault, 'oauth', updated)
                state.grant = updated
                return updated
              })
              .finally(() => {
                state.refresh = undefined
              })
            next = await state.refresh
            active()
            requireThat(next.expires === undefined || next.expires > Date.now(), 'mcp_auth_failed')
          }
          protect(next)
          return next.token
        }
      }
      check()
      return runtime
    },
    async authorize(target, input, source) {
      const { state, files, signal, check } = current(target, source)
      const { config } = target
      requireThat(config.transport === 'http' && input.id === target.id && input.confirmed, invalid)
      requireThat(state.vault || !files.remembered(), 'mcp_locked')
      requireThat(config.bearer?.kind !== 'env' && !state.vault?.records.fields?.token, invalid)
      const { flowId } = input
      const previous = state.status
      state.status = { status: 'pending', flowId }
      state.busy = true
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(300_000)])
      const ready = Promise.withResolvers<string>()
      const completion = (async () => {
        let vault: Vault | undefined
        try {
          if (input.remember) vault = await files.open(input.passphrase, check, state.vault)
          check()
          const grant = await login(config.url, input, timeout, check, ready.resolve)
          check()
          if (vault) {
            files.save(vault, 'oauth', grant)
            state.vault = vault
          } else if (state.vault?.records.oauth) {
            files.remove('oauth')
            delete state.vault.records.oauth
            delete state.vault.snapshot.oauth
            if (!state.vault.records.fields) {
              state.vault.key.fill(0)
              state.vault = undefined
            }
          }
          state.grant = grant
          state.status = { status: 'authorized', remembered: !!vault, flowId }
        } catch (error) {
          if (vault && vault !== state.vault) vault.key.fill(0)
          const failure = error instanceof TreesError && !timeout.aborted ? error : oauthFailure(timeout)
          state.status = signal.aborted
            ? previous?.status === 'authorized'
              ? previous
              : undefined
            : { status: 'failed', flowId, error: failure.code }
          ready.reject(failure)
          throw failure
        } finally {
          state.busy = false
        }
      })()
      // Failures before the browser URL is available reject authorize itself.
      void completion.catch(() => {})
      return { flowId, authorizationUrl: await ready.promise, completion }
    },
    release(target) {
      releaseKey(bindingKey(identity, target))
    },
    async logout(target) {
      const { files, key } = binding(target)
      const state = states.get(key)
      const grant = state?.grant
      releaseKey(key)
      files.remove('oauth')
      if (grant) await revoke(grant)
    },
    async forget(target) {
      const { files, key } = binding(target)
      releaseKey(key)
      files.remove('fields')
      files.remove('oauth')
    },
    async close() {
      closed = true
      for (const key of states.keys()) releaseKey(key)
    },
  }
}
