import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { json, reply } from './mcp-client-server.ts'

export const credentials = {
  code: 'synthetic-authorization-code',
  token: 'synthetic-oauth-access',
  next: 'synthetic-oauth-rotated',
  refresh: 'synthetic-oauth-refresh',
  rotated: 'synthetic-next-refresh',
  client: 'synthetic-static-client',
  secret: 'synthetic-client-secret',
}

export async function provider() {
  let base = ''
  let challenge = ''
  let redirect = ''
  const requests: {
    path: string
    method: string | undefined
    headers: IncomingHttpHeaders
    body: string
  }[] = []
  const options = {
    challenge: true,
    openid: false,
    pkce: true,
    iss: true,
    issuer: '',
    resource: '',
    tokenEndpoint: '',
    redirect: false,
    status: 200,
    expires: 0,
    refreshStatus: 200,
  }
  const server = createServer(async (req, res) => {
    const { pathname: path, searchParams: params } = new URL(req.url ?? '/', base)
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ path, method: req.method, headers: req.headers, body })
    const issuer = base + '/identity'
    const resource = base + '/mcp/'
    if (path === '/mcp/') {
      if (req.method === 'GET') {
        res
          .writeHead(
            401,
            options.challenge
              ? {
                  'WWW-Authenticate':
                    'Bearer resource_metadata="' + base + '/prm", scope="docs.read docs.list"',
                }
              : {},
          )
          .end()
      } else if (options.status !== 200) {
        res.writeHead(options.status, { location: '/elsewhere' }).end(credentials.token)
      } else {
        const request = JSON.parse(body)
        json(res, reply(request, { contents: [{ uri: 'docs://ready', text: 'ready' }] }))
      }
    } else if (path === '/prm' || path === '/.well-known/oauth-protected-resource') {
      json(res, {
        resource: options.resource || resource,
        authorization_servers: [issuer],
        scopes_supported: ['library'],
      })
    } else if (
      path ===
      (options.openid
        ? '/identity/.well-known/openid-configuration'
        : '/.well-known/oauth-authorization-server/identity')
    ) {
      json(res, {
        issuer: options.issuer || issuer,
        authorization_endpoint: base + '/authorize',
        registration_endpoint: base + '/register',
        token_endpoint: options.tokenEndpoint || base + '/token',
        revocation_endpoint: base + '/revoke',
        response_types_supported: ['code'],
        authorization_response_iss_parameter_supported: options.iss,
        token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
        ...(options.pkce && { code_challenge_methods_supported: ['S256'] }),
        ...(options.openid && {
          jwks_uri: base + '/jwks',
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
        }),
      })
    } else if (path === '/register') {
      json(res, { ...JSON.parse(body), client_id: 'synthetic-dynamic' })
    } else if (path === '/authorize') {
      challenge = params.get('code_challenge') ?? ''
      redirect = params.get('redirect_uri') ?? ''
      const callback = new URL(redirect)
      callback.searchParams.set('code', credentials.code)
      callback.searchParams.set('state', params.get('state') ?? '')
      if (options.iss) callback.searchParams.set('iss', issuer)
      res.writeHead(302, { location: callback.href }).end()
    } else if (path === '/token') {
      const form = new URLSearchParams(body)
      const refresh = form.get('grant_type') === 'refresh_token'
      const valid = refresh
        ? form.get('refresh_token') === credentials.refresh
        : form.get('code') === credentials.code &&
          form.get('redirect_uri') === redirect &&
          createHash('sha256')
            .update(form.get('code_verifier') ?? '')
            .digest('base64url') === challenge
      if (!valid || form.get('resource') !== resource) res.writeHead(400).end()
      else if (options.redirect) res.writeHead(307, { location: '/elsewhere' }).end()
      else if (refresh && options.refreshStatus !== 200)
        res.writeHead(options.refreshStatus).end(credentials.secret)
      else
        json(res, {
          token_type: 'Bearer',
          access_token: refresh ? credentials.next : credentials.token,
          refresh_token: refresh ? credentials.rotated : credentials.refresh,
          expires_in: refresh ? 3600 : options.expires,
        })
    } else if (path === '/revoke') {
      res.writeHead(200).end()
    } else res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('TCP')
  base = 'http://127.0.0.1:' + address.port
  return {
    base,
    issuer: base + '/identity',
    url: base + '/mcp/',
    options,
    requests,
    at: (path: string) => requests.filter((x) => x.path === path),
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
