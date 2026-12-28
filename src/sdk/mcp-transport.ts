import {
  type JSONRPCMessage,
  parseJSONRPCMessage,
  type Transport,
  type TransportSendOptions,
} from '@modelcontextprotocol/client'
import { requireThat, TreesError } from '../core/ledger.ts'

export const maxMessageBytes = 1024 * 1024
export const maxConcurrent = 32
export const invalid = 'mcp_invalid_response'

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
  onmessage?: Transport['onmessage']
  onclose?: Transport['onclose']
  onerror?: Transport['onerror']
  failure?: TreesError
  protected closing?: Promise<void>
  protected version?: string
  private discoveryBytes = 0
  private cursors = new Set<string>()

  abstract start(): Promise<void>
  abstract send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void>
  protected abstract dispose(): Promise<void>

  setProtocolVersion(version: string) {
    this.version = version
  }

  protected deliver(message: JSONRPCMessage, method: string) {
    if (method === 'tools/list') {
      this.discoveryBytes += Buffer.byteLength(JSON.stringify(message))
      requireThat(this.discoveryBytes <= 2 * maxMessageBytes, invalid)
      if ('result' in message && typeof message.result.nextCursor === 'string') {
        const cursor = message.result.nextCursor
        requireThat(!this.cursors.has(cursor), invalid)
        this.cursors.add(cursor)
      }
    }
    this.onmessage?.(message)
  }

  protected lost(code = 'mcp_disconnected') {
    if (this.closing) return
    this.failure = new TreesError(code)
    void this.close()
  }

  close() {
    if (!this.closing) {
      this.closing = this.dispose().catch(() => {})
      this.onclose?.()
    }
    return this.closing
  }
}
