import { requireThat, TreesError } from '../core/ledger.ts'
import { endpointAuth } from '../policy/endpoint-credentials.ts'
import { endpointPath, localServices } from '../policy/local-models.ts'

// Built-in discovery only accepts a service ID and never uses credentials.
export async function localModels(service: string, fetcher: typeof fetch, stop: AbortSignal) {
  const local = localServices.find((x) => x.id === service)
  requireThat(local, 'invalid_local_service')
  return modelList(local.baseUrl, fetcher, stop, 'local_unavailable')
}

export async function modelList(
  baseUrl: string,
  fetcher: typeof fetch,
  stop: AbortSignal,
  unavailable: 'local_unavailable' | 'catalog_unavailable',
  apiKey?: string,
) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(5000)])
  try {
    const headers = new Headers({ accept: 'application/json' })
    if (apiKey) headers.set('authorization', 'Bearer ' + apiKey)
    const target = endpointAuth(endpointPath(baseUrl, '/models'))
    if (target.authorization) headers.set('authorization', target.authorization)
    const res = await fetcher(target.url, {
      method: 'GET',
      signal,
      redirect: 'error',
      credentials: 'omit',
      headers,
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw new TreesError([401, 403].includes(res.status) ? 'unauthorized' : unavailable)
    }
    requireThat(res.body, 'invalid_model_list')
    const data = Buffer.alloc(512 * 1024)
    let used = 0
    for await (const section of res.body) {
      requireThat(used + section.length <= data.length, 'invalid_model_list')
      data.set(section, used)
      used += section.length
    }
    let list: unknown
    try {
      list = JSON.parse(data.toString('utf8', 0, used))?.data
    } catch {
      throw new TreesError('invalid_model_list')
    }
    requireThat(Array.isArray(list), 'invalid_model_list')
    const models = new Set<string>()
    for (const entry of list) {
      const id = entry?.id
      if (
        typeof id === 'string' &&
        id.trim() === id &&
        id &&
        id.length <= 240 &&
        !/[\p{Cc}\p{Cf}]/u.test(id)
      )
        models.add(id)
      if (models.size >= 512) break
    }
    return [...models]
  } catch (e) {
    if (e instanceof TreesError && (e.code === 'unauthorized' || e.code === 'invalid_model_list'))
      throw new TreesError(e.code)
    throw new TreesError(unavailable)
  }
}
