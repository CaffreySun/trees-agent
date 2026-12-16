import { requireThat, TreesError } from '../core/ledger.ts'
import { localServices } from '../policy/local-models.ts'

// Discovery is opt-in and never accepts a URL, a workspace payload or a credential.
export async function localModels(service: string, fetcher: typeof fetch, stop: AbortSignal) {
  const local = localServices.find((x) => x.id === service)
  requireThat(local, 'invalid_local_service')
  const signal = AbortSignal.any([stop, AbortSignal.timeout(5000)])
  try {
    const res = await fetcher(local.baseUrl + '/models', {
      method: 'GET',
      signal,
      redirect: 'error',
      credentials: 'omit',
      headers: { accept: 'application/json' },
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw new TreesError([401, 403].includes(res.status) ? 'unauthorized' : 'local_unavailable')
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
    if (e instanceof TreesError) throw e
    throw new TreesError('local_unavailable')
  }
}
