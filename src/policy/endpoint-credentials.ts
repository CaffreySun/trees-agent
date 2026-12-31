// Node's fetch rejects a URL that includes credentials. Strip them from the
// address and return the matching Basic Authorization header value.
export function endpointCredentials(url: URL) {
  if (!url.username && !url.password) return undefined
  const decode = (value: string) => {
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  const credentials = decode(url.username) + ':' + decode(url.password)
  url.username = ''
  url.password = ''
  return 'Basic ' + Buffer.from(credentials).toString('base64')
}

// Keep the address as given unless it carries credentials.
export function endpointAuth(value: string) {
  const url = new URL(value)
  const authorization = endpointCredentials(url)
  return authorization ? { url: url.href, authorization } : { url: value }
}
