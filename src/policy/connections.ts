import { requireThat } from '../core/ledger.ts'
import { loopback, modelEndpoint } from './local-models.ts'
import { customLevels, type Protocol } from './reasoning.ts'
import { maxInterval, maxRetries, type RetrySettings } from './retry.ts'

export const reasoningProtocols = [...Object.keys(customLevels), 'default'] as (Protocol | 'default')[]
export interface Connection {
  reasoning?: Protocol | 'default'
  preset?: string
  keyless?: true
  provider: string
  model: string
  baseUrl: string
  apiKey: string
  contextWindow?: number
  maxBatchBytes?: number
  maxTokens: number
}
export type Profile = Omit<Connection, 'apiKey'> & {
  id: string
  apiKey?: string
  credentialRef?: string
}

export function endpoint(value: string) {
  const address = modelEndpoint(value, true)
  requireThat(address, 'invalid_endpoint')
  return address
}

export function validateProfile(p: Profile) {
  requireThat(
    p &&
      [p.id, p.provider, p.model].every(
        (x) =>
          typeof x === 'string' &&
          x.trim() &&
          x.length <= 256 &&
          !/[\r\n\u202a-\u202e\u2066-\u2069]/.test(x),
      ),
    'invalid_connection',
  )
  const address = endpoint(p.baseUrl)
  if (p.keyless !== undefined)
    requireThat(
      p.keyless === true &&
        !p.preset &&
        p.apiKey === undefined &&
        p.credentialRef === undefined &&
        loopback(new URL(address)),
      'invalid_keyless',
    )
  requireThat(
    p.reasoning === undefined || reasoningProtocols.includes(p.reasoning),
    'invalid_connection',
  )
  requireThat(
    p.preset === undefined || (typeof p.preset === 'string' && p.preset.length > 0),
    'invalid_preset',
  )
  for (const n of [p.maxTokens, p.contextWindow, p.maxBatchBytes]) {
    if (n !== undefined) requireThat(Number.isSafeInteger(n) && n > 0, 'invalid_limit')
  }
  requireThat(p.maxTokens && (!p.contextWindow || p.contextWindow > p.maxTokens), 'invalid_limit')
}

interface Planned {
  profile: Profile
  override?: Profile
}
// Resolve every destination and duplicate before asking a host for any secrets.
export function planConnections(saved: unknown, supplied: readonly Profile[]) {
  requireThat(Array.isArray(saved), 'invalid_connections')
  const plan = new Map<string, Planned>()
  for (const p of saved as Profile[]) {
    requireThat(
      p &&
        !Object.hasOwn(p, 'apiKey') &&
        (p.keyless === true || (typeof p.credentialRef === 'string' && p.credentialRef.trim())),
      'use_credential_reference',
    )
    validateProfile(p)
    requireThat(!plan.has(p.id), 'connection_exists')
    plan.set(p.id, { profile: { ...p } })
  }
  const ids = new Set<string>()
  for (const p of supplied) {
    validateProfile(p)
    requireThat(!ids.has(p.id), 'connection_exists')
    ids.add(p.id)
    const old = plan.get(p.id)
    if (old) {
      requireThat(
        old.profile.model === p.model &&
          old.profile.keyless === p.keyless &&
          old.profile.preset === p.preset &&
          old.profile.reasoning === p.reasoning &&
          endpoint(old.profile.baseUrl) === endpoint(p.baseUrl),
        'connection_exists',
      )
      old.override = { ...p }
    } else plan.set(p.id, { profile: { ...p } })
  }
  const scopes = new Map<string, string>()
  for (const { profile, override } of plan.values()) {
    for (const p of [profile, override]) {
      if (!p?.credentialRef) continue
      // A preset connection may point at a proxy while sharing its key with
      // other models from the same preset; custom gateways stay bound to a URL.
      const target = JSON.stringify(p.preset ? ['preset', p.preset] : ['url', endpoint(p.baseUrl)])
      requireThat(
        !scopes.has(p.credentialRef) || scopes.get(p.credentialRef) === target,
        'credential_scope',
      )
      scopes.set(p.credentialRef, target)
    }
  }
  return [...plan.values()]
}

export function selectDefault(
  known: ReadonlySet<string>,
  defaults: { project?: unknown; global?: unknown; host?: string },
) {
  const source = defaults.project === undefined ? 'global' : 'project'
  const value =
    source === 'project'
      ? defaults.project
      : defaults.global !== undefined
        ? defaults.global
        : (defaults.host ?? known.values().next().value)
  const model = typeof value === 'string' ? value : undefined
  return {
    source,
    model,
    missingDefault: value !== undefined && (model === undefined || !known.has(model)),
  } as const
}

export function checkedRetry(input: unknown): RetrySettings {
  const { count, interval } = (input ?? {}) as Partial<RetrySettings>
  requireThat(
    typeof count === 'number' &&
      Number.isInteger(count) &&
      count >= 0 &&
      count <= maxRetries &&
      typeof interval === 'number' &&
      Number.isInteger(interval) &&
      interval >= 1 &&
      interval <= maxInterval,
    'invalid_retry',
  )
  return { count, interval }
}
