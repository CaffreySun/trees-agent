import { z } from 'zod'
import { requireThat, TreesError } from '../core/ledger.ts'
import { type Locale, locales } from '../i18n/types.ts'
import { reasoningProtocols } from '../policy/connections.ts'
import type { App, Session } from '../sdk/index.ts'
import type { ServiceSettings } from '../sdk/settings.ts'
import { read } from './read.ts'
import { type Channel, channel } from './session.ts'
import { key, parse, thinking } from './validate.ts'

const secret = z.string().min(1).max(8192)
const version = z.number().int().positive()
const customModel = z.strictObject({
  id: key,
  model: key,
  reasoning: z.enum(reasoningProtocols).optional(),
  maxTokens: version,
  contextWindow: version.optional(),
  maxBatchBytes: version.optional(),
})
const customService = {
  confirmed: z.literal(true),
  provider: key,
  baseUrl: z.url(),
  keyless: z.literal(true).optional(),
  apiKey: secret.optional(),
}
const checked = { id: key, operationId: key, revision: version }
const change = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pin'), ...checked, branch: key.optional(), pinned: z.boolean() }),
  z.strictObject({ kind: z.literal('archive'), ...checked, guard: key }),
  z.strictObject({ kind: z.literal('delete'), ...checked, guard: key, confirmed: z.literal(true) }),
  z.strictObject({ kind: z.literal('restore'), ...checked }),
  z.strictObject({ kind: z.literal('rename'), ...checked, name: key }),
])
const theme = z.strictObject({
  theme: z.enum(['auto', 'light', 'dark']),
  text: z.strictObject({ font: z.enum(['system', 'sans', 'serif']), px: z.number() }),
  code: z.strictObject({ font: key, px: z.number() }),
})
export function settingsRequest(
  settings: App['settings'] | ServiceSettings['settings'],
  method: string,
  p: string,
  body: unknown,
) {
  if (p === '/v1/language') {
    if (method === 'GET') return settings.language()
    if (method === 'PUT')
      return settings.setLanguage(
        parse(
          z.strictObject({
            revision: z.number().nonnegative().int(),
            value: z.union([
              z.literal('auto'),
              z.literal('reset'),
              ...locales.map((code) => z.literal(code)),
            ]),
          }),
          body,
        ),
      )
  }
  if (p === '/v1/appearance') {
    if (method === 'GET') return settings.appearance()
    if (method === 'PUT')
      return settings.setAppearance(
        parse(
          z.strictObject({
            revision: z.number().nonnegative().int(),
            value: z.union([theme, z.literal('reset')]),
          }),
          body,
        ),
      )
  }
  if (p === '/v1/default' && method === 'PUT') {
    const { model, source, version } = parse(
      z.strictObject({ model: key.nullable(), source: z.enum(['global', 'project']), version: key }),
      body,
    )
    return settings.setDefault(model, source, version)
  }
  if (p === '/v1/presets') {
    if (method === 'GET') return settings.presets()
    if (method === 'POST') {
      const args = parse(
        z.strictObject({
          preset: key,
          models: z.array(key).min(1).max(128),
          remember: z.boolean(),
          confirmed: z.literal(true),
          version: key,
          apiKey: secret.optional(),
          existing: key.optional(),
        }),
        body,
      )
      return settings.addPreset(args)
    }
  }
  if (p === '/v1/credentials/forget' && method === 'POST') {
    const args = parse(z.strictObject({ id: key, version: key, confirmed: z.literal(true) }), body)
    return settings.forget(args.id, args.version)
  }
  if (p === '/v1/credentials' && method === 'POST') {
    const args = parse(
      z.strictObject({ id: key, apiKey: secret, version: key, confirmed: z.literal(true) }),
      body,
    )
    return settings.supply(args.id, args.apiKey, args.version)
  }
  if (p === '/v1/connections/local-models' && method === 'POST') {
    const args = parse(z.strictObject({ service: key, confirmed: z.literal(true) }), body)
    return settings.localModels(args.service)
  }
  if (p === '/v1/connections/models' && method === 'POST') {
    const args = parse(
      z.strictObject({
        baseUrl: z.string().min(1),
        apiKey: secret.optional(),
        confirmed: z.literal(true),
      }),
      body,
    )
    return settings.customModels(args.baseUrl, args.apiKey)
  }
  if (p === '/v1/connections/probe' && method === 'POST') {
    const args = parse(
      z.strictObject({
        id: key,
        version: key,
        thinking: thinking.optional(),
        confirmed: z.literal(true),
      }),
      body,
    )
    return settings.probe(args.id, args.version, args.thinking)
  }
  if (p === '/v1/retry' && method === 'PUT') {
    const { version, count, interval } = parse(
      z.strictObject({ version: key, count: z.number(), interval: z.number() }),
      body,
    )
    return settings.setRetry({ count, interval }, version)
  }
  if (p === '/v1/connections/model' && method === 'PUT') {
    const args = parse(
      customModel
        .omit({ model: true })
        .extend({ version: key, confirmed: z.literal(true), baseUrl: z.url().optional() }),
      body,
    )
    return settings.editModel(args)
  }
  if (p === '/v1/connections/batch' && method === 'POST') {
    const { confirmed: _, ...batch } = parse(
      z.strictObject({
        ...customService,
        version: key,
        remember: z.boolean(),
        models: z.array(customModel).min(1).max(128),
      }),
      body,
    )
    return settings.addConnections(batch)
  }
  if (p === '/v1/connections' && method === 'POST') {
    const {
      confirmed: _,
      remember,
      ...connection
    } = parse(
      z.strictObject({
        ...customService,
        ...customModel.shape,
        remember: z.boolean().optional(),
      }),
      body,
    )
    return settings.addConnection(connection, remember)
  }
}
export function router(app: App) {
  const channels = new Map<string, Promise<Channel>>()
  async function get(id: string, created?: Session) {
    const pending = channels.get(id)
    if (pending) {
      await created?.release()
      return pending
    }
    const current = (created ? Promise.resolve(created) : app.sessions.open(id)).then((session) =>
      channel(session),
    )
    channels.set(id, current)
    current.catch(() => {
      if (channels.get(id) === current) channels.delete(id)
    })
    return current
  }
  async function handle(method: string, url: URL, body: unknown, locale?: Locale) {
    const { pathname: p, searchParams: q } = url
    const sessions = app.sessions
    if (p === '/v1/browse' && method === 'GET') return app.browse(q.get('parent') ?? '.')
    const result = settingsRequest(app.settings, method, p, body)
    if (result !== undefined) return result
    if (p === '/v1/sessions') {
      if (method === 'GET')
        return sessions.list({
          term: q.get('term') ?? '',
          archived: q.get('archived') === 'true',
          cursor: q.get('cursor') ?? undefined,
          limit: Number(q.get('limit') ?? 100),
        })
      if (method === 'POST') {
        const session = await sessions.create(
          parse(
            z.strictObject({
              name: key,
              operationId: key,
              model: key.optional(),
              thinking: thinking.optional(),
            }),
            body,
          ),
          locale,
        )
        return (await get(session.id, session)).session.snapshot()
      }
    }
    const path = p.split('/').map(decodeURIComponent)
    if (path[2] === 'catalog' && path[3] === 'operations' && path.length === 5 && method === 'GET')
      return sessions.operation(path[4])
    if (path[2] !== 'sessions' || path.length < 5 || path.length > 6) throw new TreesError('not_found')
    const [, , , id, action, target] = path
    if (action === 'impact' && method === 'GET')
      return sessions.preview(id, parse(z.enum(['archive', 'delete']), q.get('action')))
    if (action === 'lifecycle' && method === 'POST') {
      const changeBody = parse(change, body)
      requireThat(changeBody.id === id, 'wrong_session')
      if (changeBody.kind === 'pin') return sessions.pin(changeBody)
      if (changeBody.kind === 'delete') {
        const removed = await sessions.delete(changeBody)
        const previous = channels.get(id)
        channels.delete(id)
        await (await previous)?.close()
        return removed
      }
      if (changeBody.kind === 'restore') return sessions.restore(changeBody)
      if (changeBody.kind === 'archive') return sessions.archive(changeBody)
      return sessions.rename(changeBody)
    }
    const bridge = await get(id),
      session = bridge.session
    if (method === 'POST') {
      if (action === 'read') return read(session, body, locale)
      if (action === 'commands') return bridge.command(body, locale)
      if (action === 'reconcile') {
        await session.reconcile()
        return session.snapshot()
      }
    }
    if (method === 'GET') {
      if (action === 'snapshot') return session.snapshot()
      if (action === 'operations' && target) return session.operation(target)
      if (action === 'deliveries' && target) return session.delivery(target)
    }
    throw new TreesError('not_found')
  }
  return {
    get,
    handle,
    async close() {
      await Promise.allSettled([...channels.values()].map(async (entry) => (await entry).close()))
      channels.clear()
    },
  }
}
