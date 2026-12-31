import { fingerprint, id, requireThat } from '../core/ledger.ts'
import { providerCatalog, resolveModel, windowReference } from '../pi/providers.ts'
import {
  type Connection,
  endpoint,
  type Profile,
  planConnections,
  validateProfile,
} from '../policy/connections.ts'
import type { Configuration } from './configuration.ts'

type PublicProfile = Omit<Profile, 'apiKey' | 'credentialRef'>
export type ModelEdit = Pick<
  Profile,
  'id' | 'reasoning' | 'maxTokens' | 'contextWindow' | 'maxBatchBytes'
> & { baseUrl?: string; version: string }
export interface CustomConnectionsRequest {
  version: string
  provider: string
  baseUrl: string
  apiKey?: string
  keyless?: true
  remember: boolean
  models: Pick<Profile, 'id' | 'model' | 'maxTokens' | 'contextWindow' | 'maxBatchBytes' | 'reasoning'>[]
}
export interface PresetRequest {
  preset: string
  models: string[]
  remember: boolean
  apiKey?: string
  existing?: string
  version: string
}

function describe(p: Profile) {
  const { id, provider, model, baseUrl, preset, reasoning, maxTokens, contextWindow, maxBatchBytes } = p
  return {
    id,
    provider,
    model,
    baseUrl: endpoint(baseUrl),
    keyless: p.keyless,
    preset,
    reasoning,
    maxTokens,
    contextWindow,
    maxBatchBytes,
  }
}
export function secret(value?: string) {
  const key = value?.trim()
  requireThat(key, 'no_credentials')
  requireThat(key.length <= 8192 && /^[!-~]+$/.test(key), 'invalid_credential')
  return key
}
export function containsCredential(value: string, key: string) {
  // Local gateways sometimes require a short placeholder shared by many valid model IDs.
  if (key.length < 8) return value === key || value === encodeURIComponent(key)
  return value.includes(key) || value.includes(encodeURIComponent(key))
}
function checkPublic(p: PublicProfile, key: string) {
  if (key.length < 8) return
  for (const value of [p.baseUrl, p.id, p.provider, p.model])
    requireThat(!containsCredential(value, key), 'credential_in_profile')
}
function reference() {
  return 'TREES_KEY_' + id().replaceAll('-', '')
}

export async function loadModels(saved: unknown, options: Omit<Configuration, 'workspace'>) {
  const plan = planConnections(saved, options.connections ?? [])
  // Validate the whole catalog before looking up even the first credential.
  for (const { profile } of plan) resolveModel(profile)
  const models = new Map<string, Connection>()
  const groups = new Map<string, string>()
  const temporary = new Set<string>()
  const supplied = new Set(options.connections?.map((p) => p.id))
  const members = (ref: string) => [...groups].filter(([, group]) => group === ref).map(([key]) => key)
  function bind(profile: PublicProfile, apiKey: string, ref: string) {
    checkPublic(profile, apiKey)
    const { id: key, ...data } = profile
    models.set(key, { ...data, apiKey })
    groups.set(key, ref)
  }
  const resolved = new Map<string, string | undefined>()
  async function resolveKey(profile: Profile) {
    if (options.trusted !== true) return
    if (profile.apiKey) return secret(profile.apiKey)
    const ref = profile.credentialRef
    if (!ref) return
    if (!resolved.has(ref)) resolved.set(ref, await options.credentials?.(ref))
    const key = resolved.get(ref)
    return key ? secret(key) : undefined
  }
  for (const { profile, override } of plan) {
    const preferred = override && (await resolveKey(override))
    const key = preferred ?? (await resolveKey(profile))
    bind(describe(profile), key ?? '', profile.credentialRef ?? reference())
  }
  function connection(key: string) {
    const found = models.get(key)
    requireThat(found, 'unknown_model', key)
    return { ...found }
  }
  // Keep the target stable across credential rotation. Neither credentials nor
  // raw URLs belong in a session. An unbound branch needs an explicit choice.
  function modelTarget(key: string) {
    const c = models.get(key)
    return c && fingerprint([c.baseUrl, c.model, c.preset, c.reasoning, !!c.keyless])
  }
  function list() {
    const leader = new Map<string, string>()
    for (const [key, ref] of groups) if (!leader.has(ref)) leader.set(ref, key)
    const counts = new Map<string, number>()
    for (const ref of groups.values()) counts.set(ref, (counts.get(ref) ?? 0) + 1)
    return [...models].map(([key, m]) => {
      const { levels, recommended, model, protocol } = resolveModel(m)
      const ref = groups.get(key) ?? ''
      return {
        ...describe({ id: key, ...m }),
        modelTarget: modelTarget(key),
        available: !!m.apiKey || !!(m.keyless && options.trusted),
        origin: new URL(m.baseUrl).origin,
        temporary: temporary.has(key),
        editable: !supplied.has(key),
        levels,
        protocol,
        recommended,
        group: leader.get(ref) ?? key,
        shared: counts.get(ref) ?? 1,
        api: model.api,
        contextWindow: model.contextWindow || undefined,
        windowReference: model.contextWindow ? undefined : windowReference(m.model),
      }
    })
  }
  function update(key: string, apiKey?: string) {
    const group = groups.get(key)
    requireThat(group, 'unknown_model')
    const value = apiKey === undefined ? '' : secret(apiKey)
    const keys = members(group)
    for (const k of keys) {
      const current = connection(k)
      requireThat(!current.keyless, 'invalid_keyless')
      checkPublic({ id: k, ...current }, value)
    }
    for (const k of keys) models.set(k, { ...connection(k), apiKey: value })
  }
  function edit(input: ModelEdit, save: (before: PublicProfile, after: PublicProfile) => void) {
    const { id, reasoning, maxTokens, contextWindow, maxBatchBytes, baseUrl } = input
    const current = connection(id)
    const group = groups.get(id)
    requireThat(group && !supplied.has(id), 'invalid_connection')
    requireThat(baseUrl === undefined || current.preset, 'invalid_connection')
    const before = describe({ id, ...current })
    const after = {
      ...before,
      ...(baseUrl !== undefined && { baseUrl: endpoint(baseUrl) }),
      reasoning,
      maxTokens,
      contextWindow,
      maxBatchBytes,
    }
    validateProfile(after)
    resolveModel(after)
    if (!temporary.has(id)) save(before, after)
    bind(after, current.apiKey, group)
  }
  function add(
    profiles: PublicProfile[],
    key: string | undefined,
    remember: boolean,
    save: (profiles: Profile[]) => void,
    group = reference(),
  ) {
    const keyless = profiles.every((p) => p.keyless)
    requireThat(!keyless || key === undefined, 'invalid_keyless')
    const value = keyless ? '' : secret(key)
    const ids = new Set<string>()
    const ready = profiles.map((p) => {
      validateProfile(p)
      checkPublic(p, value)
      resolveModel(p)
      requireThat(!ids.has(p.id) && !models.has(p.id), 'connection_exists')
      ids.add(p.id)
      const profile = describe(p)
      // URL normalization can expose a key that was absent from the raw text.
      if (profile.baseUrl !== p.baseUrl) checkPublic(profile, value)
      return profile
    })
    if (remember) save(ready.map((p) => (p.keyless ? p : { ...p, credentialRef: group })))
    for (const p of ready) {
      if (!remember) temporary.add(p.id)
      // Keyless profiles have no shared credential reference when loaded from disk.
      bind(p, value, p.keyless ? reference() : group)
    }
  }
  function addPreset(input: PresetRequest, save: (profiles: Profile[]) => void) {
    const preset = providerCatalog().find((p) => p.id === input.preset)
    requireThat(preset && input.models.length > 0, 'invalid_preset')
    let key = input.apiKey,
      ref: string | undefined
    if (input.existing !== undefined) {
      const known = connection(input.existing)
      requireThat(
        key === undefined &&
          known.preset === preset.id &&
          temporary.has(input.existing) !== input.remember,
        'invalid_preset',
      )
      ref = groups.get(input.existing)
      key = known.apiKey
    }
    const profiles = input.models.map((name) => {
      const model = preset.models.find((m) => m.model === name)
      requireThat(model, 'invalid_preset')
      return {
        id: preset.id + '/' + name,
        provider: preset.name,
        model: name,
        baseUrl: preset.baseUrl,
        preset: preset.id,
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
      }
    })
    add(profiles, key, input.remember, save, ref)
  }
  return { models, modelTarget, connection, list, temporary, update, edit, add, addPreset, revision: 0 }
}
