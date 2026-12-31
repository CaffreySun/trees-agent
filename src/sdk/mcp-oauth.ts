import {
  checkResourceAllowed,
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  registerClient,
  selectClientAuthMethod,
  startAuthorization,
} from '@modelcontextprotocol/client'
import { requireThat, TreesError } from '../core/ledger.ts'
import { loopback } from '../policy/local-models.ts'
import { mcpEndpoint } from '../policy/mcp.ts'
import type { McpOAuthRequest } from '../protocol/mcp.ts'
import { requestOnce } from './mcp-http-request.ts'
import { oauthCallback } from './mcp-oauth-callback.ts'

const failed = 'mcp_oauth_failed'
type ServerMetadata = NonNullable<Awaited<ReturnType<typeof discoverAuthorizationServerMetadata>>>
type Registration = { client_id: string; client_secret?: string }
type Token = Awaited<ReturnType<typeof exchangeAuthorization>>
export type OAuthGrant = {
  resource: string
  metadata: Pick<
    ServerMetadata,
    | 'issuer'
    | 'token_endpoint'
    | 'authorization_endpoint'
    | 'response_types_supported'
    | 'token_endpoint_auth_methods_supported'
  >
  revocation?: string
  clientInformation: Registration
  token: string
  refresh?: string
  expires?: number
}

function endpoint(value: string, origin?: string) {
  requireThat(mcpEndpoint(value), failed)
  const url = new URL(value)
  requireThat(!origin || origin === url.origin, failed)
  return url
}

// Each SDK operation gets a fetcher scoped to its approved origin. Don't use
// the MCP request headers, even for metadata hosted by the same server.
function oauthFetch(origin: string, source: AbortSignal) {
  return async (url: string | URL, init?: RequestInit) => {
    const target = endpoint(String(url), origin)
    const signal = AbortSignal.any([source, AbortSignal.timeout(15_000)])
    const method = init?.method ?? 'GET'
    requireThat(method === 'POST' || method === 'GET', failed)
    const response = await requestOnce(
      target,
      method,
      Object.fromEntries(new Headers(init?.headers)),
      signal,
      init?.body?.toString(),
      { redirect: false },
    )
    try {
      const status = response.statusCode ?? 0
      requireThat(status >= 200 && (status < 300 || status >= 400), failed)
      if (status >= 400 || status === 204 || status === 205) return new Response(null, { status })
      const chunks: Buffer[] = []
      let length = 0
      for await (const chunk of response) {
        length += chunk.byteLength
        requireThat(length <= 128 * 1024, failed)
        chunks.push(chunk)
      }
      return new Response(Buffer.concat(chunks), { status })
    } finally {
      response.destroy()
    }
  }
}

async function discover(target: URL, signal: AbortSignal, expected?: string) {
  const probe = await requestOnce(
    target,
    'GET',
    { Accept: 'application/json, text/event-stream' },
    AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    undefined,
    { redirect: false },
  )
  const status = probe.statusCode ?? 0
  const header = probe.headers['www-authenticate']
  probe.destroy()
  requireThat(status >= 200 && (status < 300 || [401, 403, 404, 405].includes(status)), failed)
  const challenge = extractWWWAuthenticateParams(
    new Response(null, { headers: header ? { 'WWW-Authenticate': header } : {} }),
  )
  const resourceInfo = await discoverOAuthProtectedResourceMetadata(
    target,
    { resourceMetadataUrl: challenge.resourceMetadataUrl },
    oauthFetch(target.origin, signal),
  )
  const { resource, authorization_servers } = resourceInfo
  endpoint(resource, target.origin)
  requireThat(checkResourceAllowed({ requestedResource: target, configuredResource: resource }), failed)
  const issuer = expected ?? authorization_servers?.[0]
  requireThat(issuer && authorization_servers?.includes(issuer), failed)
  const authority = endpoint(issuer)
  requireThat(
    !loopback(authority) || (loopback(target) && target.hostname === authority.hostname),
    failed,
  )
  const fetchFn = oauthFetch(authority.origin, signal)
  const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn })
  // Check literal equality, including the trailing slash. The SDK accepts
  // a missing trailing slash and permits an absent PKCE capability.
  requireThat(
    metadata?.issuer === issuer &&
      metadata.code_challenge_methods_supported?.includes('S256') &&
      metadata.response_types_supported.includes('code'),
    failed,
  )
  endpoint(metadata.authorization_endpoint, authority.origin)
  endpoint(metadata.token_endpoint, authority.origin)
  return {
    resource,
    metadata,
    fetchFn,
    scope: challenge.scope ?? resourceInfo.scopes_supported?.join(' '),
  }
}

function tokens(token: Token) {
  requireThat(
    token.token_type.toLowerCase() === 'bearer' &&
      token.access_token.length <= 8192 &&
      /^[\w.~+/-]+=*$/.test(token.access_token),
    failed,
  )
  requireThat(
    token.expires_in === undefined || (Number.isSafeInteger(token.expires_in) && token.expires_in >= 0),
    failed,
  )
  return {
    token: token.access_token,
    refresh: token.refresh_token,
    expires: token.expires_in === undefined ? undefined : Date.now() + token.expires_in * 1000,
  }
}

export function oauthFailure(signal: AbortSignal) {
  return new TreesError(
    !signal.aborted ? failed : signal.reason?.name === 'TimeoutError' ? 'mcp_timeout' : 'mcp_cancelled',
  )
}

export async function login(
  url: string,
  input: McpOAuthRequest,
  signal: AbortSignal,
  check: () => void,
  ready: (url: string) => void,
): Promise<OAuthGrant> {
  try {
    const target = endpoint(url)
    requireThat(!input.clientSecret || (input.clientId && input.issuer), failed)
    const {
      metadata,
      resource,
      fetchFn,
      scope: recommended,
    } = await discover(target, signal, input.issuer)
    const { issuer, authorization_endpoint, token_endpoint, token_endpoint_auth_methods_supported } =
      metadata
    const scope = input.scopes?.join(' ') || recommended
    requireThat(
      !scope ||
        (scope.length <= 2048 &&
          /^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/.test(scope)),
      failed,
    )
    let clientInformation: Registration = {
      client_id: input.clientId ?? '',
      client_secret: input.clientSecret,
    }
    let codeVerifier = ''
    const result = await oauthCallback(metadata, signal, async (redirectUrl, state) => {
      check()
      if (!input.clientId) {
        requireThat(metadata.registration_endpoint, failed)
        const info = await registerClient(issuer, {
          metadata,
          scope,
          fetchFn,
          clientMetadata: {
            client_name: 'Trees Agent',
            application_type: 'native',
            redirect_uris: [redirectUrl],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
          },
        })
        requireThat(info.redirect_uris.includes(redirectUrl), failed)
        clientInformation = { client_id: info.client_id, client_secret: info.client_secret }
      }
      requireThat(
        clientInformation.client_id.length > 0 && clientInformation.client_id.length <= 2048,
        failed,
      )
      const pkce = await startAuthorization(issuer, {
        clientInformation,
        metadata,
        resource,
        scope,
        state,
        redirectUrl,
      })
      codeVerifier = pkce.codeVerifier
      signal.throwIfAborted()
      check()
      ready(pkce.authorizationUrl.href)
    })
    signal.throwIfAborted()
    check()
    const response = await exchangeAuthorization(issuer, {
      metadata,
      resource,
      clientInformation,
      codeVerifier,
      fetchFn,
      ...result,
    })
    signal.throwIfAborted()
    const revoke = 'revocation_endpoint' in metadata ? metadata.revocation_endpoint : undefined
    return {
      resource,
      clientInformation,
      metadata: {
        issuer,
        authorization_endpoint,
        token_endpoint,
        token_endpoint_auth_methods_supported,
        response_types_supported: ['code'],
      },
      revocation:
        typeof revoke === 'string' &&
        mcpEndpoint(revoke) &&
        new URL(revoke).origin === new URL(issuer).origin
          ? revoke
          : undefined,
      ...tokens(response),
    }
  } catch {
    throw oauthFailure(signal)
  }
}

// A previously authorized URL can change owners between connections. Never
// send a saved token or refresh grant under changed issuer metadata.
export async function verifyGrant(url: string, grant: OAuthGrant, signal: AbortSignal) {
  try {
    const { resource, metadata } = await discover(endpoint(url), signal, grant.metadata.issuer)
    requireThat(
      resource === grant.resource && metadata.token_endpoint === grant.metadata.token_endpoint,
      failed,
    )
  } catch {
    throw oauthFailure(signal)
  }
}

export async function renew(grant: OAuthGrant, signal: AbortSignal) {
  try {
    const { metadata, clientInformation, resource, refresh } = grant
    requireThat(refresh, failed)
    const fetchFn = oauthFetch(endpoint(metadata.issuer).origin, signal)
    const response = await refreshAuthorization(metadata.issuer, {
      metadata,
      clientInformation,
      resource,
      refreshToken: refresh,
      fetchFn,
    })
    signal.throwIfAborted()
    return { ...grant, ...tokens(response) }
  } catch {
    throw oauthFailure(signal)
  }
}

// Local logout always takes effect even if the optional revocation server is offline.
export async function revoke({ metadata, clientInformation, revocation, token, refresh }: OAuthGrant) {
  if (!revocation) return
  const fetchFn = oauthFetch(endpoint(metadata.issuer).origin, AbortSignal.timeout(3000))
  const method = selectClientAuthMethod(
    clientInformation,
    metadata.token_endpoint_auth_methods_supported ?? [],
  )
  const { client_id, client_secret } = clientInformation
  const headers = new Headers({ 'Content-Type': 'application/x-www-form-urlencoded' })
  const params = new URLSearchParams()
  if (method === 'client_secret_basic')
    headers.set(
      'Authorization',
      'Basic ' + Buffer.from(client_id + ':' + client_secret).toString('base64'),
    )
  else {
    params.set('client_id', client_id)
    if (client_secret && method === 'client_secret_post') params.set('client_secret', client_secret)
  }
  for (const [hint, value] of Object.entries({ refresh_token: refresh, access_token: token })) {
    if (!value) continue
    params.set('token_type_hint', hint)
    params.set('token', value)
    await fetchFn(revocation, { method: 'POST', headers, body: params }).catch(() => {})
  }
}
