import { z } from 'zod'
import type { PluginAction } from '../protocol/plugins.ts'
import type { App } from '../sdk/index.ts'
import { key, parse } from './validate.ts'

const target = { session: key.optional(), branch: key.optional() }
const common = {
  ...target,
  pluginId: key,
  instance: key,
  requestId: key,
  version: key.nullable().optional(),
}
const action: z.ZodType<PluginAction> = z.discriminatedUnion('kind', [
  z.strictObject({
    ...common,
    kind: z.literal('action'),
    view: key,
    action: key,
    data: z.unknown().optional(),
    message: z
      .strictObject({ record: key, source: key, selection: z.string().min(1).optional() })
      .optional(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal('command'),
    name: key,
    args: z.record(key, z.unknown()).optional(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal('reply'),
    token: key,
    value: z.unknown().optional(),
    cancelled: z.boolean().optional(),
  }),
  z.strictObject({ ...common, kind: z.literal('cancel') }),
  z.strictObject({ ...common, kind: z.literal('versions') }),
  z.strictObject({ ...common, kind: z.literal('fork'), from: key, name: key.optional() }),
  z.strictObject({ ...common, kind: z.literal('locate'), item: key }),
])

export function pluginRequest(plugins: App['plugins'], method: string, path: string, body: unknown) {
  if (method === 'GET' && path === '/v1/plugins') return plugins.view()
  if (method !== 'POST') return
  if (path === '/v1/plugins') return plugins.change(body)
  if (path === '/v1/plugins/views') return plugins.views(parse(z.strictObject(target), body))
  if (path === '/v1/plugins/action') return plugins.action(parse(action, body), true)
  if (path === '/v1/plugins/asset') {
    const asset = parse(
      z.strictObject({
        instance: key,
        path: z
          .string()
          .min(1)
          .max(4096)
          .regex(/\.(?:m?js|css)$/i),
      }),
      body,
    )
    return { text: plugins.asset(asset.instance, asset.path).toString('utf8') }
  }
}
