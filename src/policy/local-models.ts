export const localServices = [
  { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'lm-studio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
] as const
export function loopback(url: URL) {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
}

export function modelEndpoint(value: string, allowRemoteHttp = false) {
  const url = typeof value === 'string' && URL.parse(value)
  if (
    !url ||
    !(allowRemoteHttp
      ? url.protocol === 'https:' || url.protocol === 'http:'
      : url.protocol === 'https:' || (url.protocol === 'http:' && loopback(url))) ||
    url.username ||
    url.password ||
    !/^https?:\/\//i.test(value) ||
    /[?#\\\s]/.test(value)
  )
    return undefined
  return url.href.replace(/\/+$/, '')
}

// Keep manually configured API prefixes intact. Existing SDK endpoints may use the root itself.
export function customBaseUrl(value: string) {
  const address = modelEndpoint(value, true)
  if (!address) return undefined
  return new URL(address).pathname === '/' ? address + '/v1' : address
}
