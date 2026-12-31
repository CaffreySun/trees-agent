import {
  type JSONRPCMessage,
  METHOD_NOT_FOUND,
  parseJSONRPCMessage,
  type Transport,
  type TransportSendOptions,
} from '@modelcontextprotocol/client'
import { requireThat, TreesError } from '../core/ledger.ts'

export const maxMessageBytes = 1024 * 1024
export const maxConcurrent = 32
export const invalid = 'mcp_invalid_response'
const lists = new Set(['tools/list', 'resources/list', 'resources/templates/list', 'prompts/list'])

export function clipDetail(text: string, limit = 2048) {
  const clean = [...text.replace(/\r\n?/g, '\n')]
    .filter((char) => {
      const code = char.charCodeAt(0)
      return code === 9 || code === 10 || (code >= 32 && code !== 127)
    })
    .join('')
    .trim()
  if (clean.length <= limit) return clean
  return clean.slice(0, limit - 1) + '…'
}

export function joinDetail(...parts: (string | undefined)[]) {
  const text = clipDetail(parts.filter((part): part is string => !!part).join('\n'))
  return text || undefined
}

export function failureDetail(error: unknown) {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return text ? clipDetail(text) : undefined
}

export function httpDetail(status: number, location?: string | string[]) {
  const raw = Array.isArray(location) ? location[0] : location
  const value = raw ? clipDetail(raw, 300) : ''
  return `HTTP ${status}${value ? ' → ' + value : ''}`
}

export function encode(message: JSONRPCMessage) {
  const body = JSON.stringify(message)
  requireThat(Buffer.byteLength(body) <= maxMessageBytes, 'mcp_call_failed')
  return body
}

// Bound the work on untrusted data before it reaches schema validation or a model.
export function decode(text: string) {
  try {
    const raw = JSON.parse(text)
    let nodes = 0
    function visit(value: unknown, depth: number) {
      requireThat(depth <= 48 && ++nodes <= 50000, invalid)
      if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          requireThat(key !== '__proto__', invalid)
          visit(child, depth + 1)
        }
      }
    }
    visit(raw, 0)
    return parseJSONRPCMessage(raw)
  } catch {
    throw new TreesError(invalid)
  }
}

export abstract class McpTransport implements Transport {
  readonly legacySse: boolean = false
  onmessage?: Transport['onmessage']
  onclose?: Transport['onclose']
  onerror?: Transport['onerror']
  failure?: TreesError
  protected closing?: Promise<void>
  protected version?: string
  private pages = new Map<string, { bytes: number; cursors: Set<string> }>()

  abstract start(): Promise<void>
  abstract send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void>
  protected abstract dispose(): Promise<void>

  setProtocolVersion(version: string) {
    this.version = version
  }

  // One discovery may walk several independent lists. A subsequent refresh
  // can legitimately return exactly the same opaque cursors as the first walk.
  beginDiscovery() {
    this.pages.clear()
  }

  protected deliver(message: JSONRPCMessage, method: string) {
    if (lists.has(method) && !('method' in message)) {
      const walk = this.pages.get(method) ?? { bytes: 0, cursors: new Set<string>() }
      this.pages.set(method, walk)
      walk.bytes += Buffer.byteLength(JSON.stringify(message))
      requireThat(walk.bytes <= 2 * maxMessageBytes, invalid)
      // A method missing part way through a walk cannot mean an empty list.
      if ('error' in message && message.error.code === METHOD_NOT_FOUND)
        requireThat(!walk.cursors.size, invalid)
      if ('result' in message && typeof message.result.nextCursor === 'string') {
        const cursor = message.result.nextCursor
        requireThat(!walk.cursors.has(cursor), invalid)
        walk.cursors.add(cursor)
      }
    }
    this.onmessage?.(message)
  }

  protected lost(code = 'mcp_disconnected', detail?: string) {
    if (this.closing) return
    this.failure = new TreesError(code, detail)
    void this.close()
  }

  close() {
    if (!this.closing) {
      this.pages.clear()
      this.closing = this.dispose().catch(() => {})
      this.onclose?.()
    }
    return this.closing
  }
}
