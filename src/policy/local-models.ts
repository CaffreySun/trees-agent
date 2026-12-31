export const localServices = [
  { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'lm-studio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
] as const
export function loopback(url: URL) {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
}

// The user chooses the model service. Only check that the address is a plain,
// bounded HTTP(S) URL. Fragments are never sent with a request, so drop them.
export function modelEndpoint(value: string) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value) ||
    value.includes('\\') ||
    !/^https?:\/\//i.test(value)
  )
    return undefined
  const url = URL.parse(value)
  if (!url || !url.hostname || (url.protocol !== 'http:' && url.protocol !== 'https:')) return undefined
  url.hash = ''
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url.href.replace(/\/+$/, '')
}

// Keep manually configured API prefixes intact. Existing SDK endpoints may use the root itself.
export function customBaseUrl(value: string) {
  const address = modelEndpoint(value)
  if (!address) return undefined
  const url = new URL(address)
  if (url.pathname !== '/') return address
  url.pathname = '/v1'
  return url.href
}

// Append an API path while keeping the endpoint's query string.
export function endpointPath(baseUrl: string, path: string) {
  const [target, query] = path.split('?')
  const url = new URL(baseUrl)
  url.hash = ''
  url.pathname = url.pathname.replace(/\/+$/, '') + target
  if (query !== undefined) {
    const params = new URLSearchParams(url.search)
    for (const [name, value] of new URLSearchParams(query)) params.append(name, value)
    url.search = params.toString()
  }
  return url.href
}
