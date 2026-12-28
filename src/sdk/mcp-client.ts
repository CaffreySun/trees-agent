import { Client, SdkError, SdkErrorCode, SdkHttpError, type Tool } from '@modelcontextprotocol/client'
import { requireThat, TreesError } from '../core/ledger.ts'
import type { McpTarget } from '../protocol/mcp.ts'
import { invalid, type McpTransport, maxConcurrent } from './mcp-transport.ts'
import { HttpTransport } from './mcp-transport-http.ts'
import { StdioTransport } from './mcp-transport-stdio.ts'

export type McpTool = { name: string; description?: string; inputSchema: Record<string, unknown> }
export type McpClient = {
  tools: McpTool[]
  call(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ text: string; isError?: boolean; truncated?: boolean }>
  close(): Promise<void>
}

const connectTimeout = 30000
const callTimeout = 120000
const maxTextBytes = 64 * 1024

// Do not send an abort reason supplied by the caller to a remote server.
function deadline(source: AbortSignal, timeout: number) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  if (source.aborted) cancel()
  else source.addEventListener('abort', cancel, { once: true })
  return {
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]),
    dispose: () => source.removeEventListener('abort', cancel),
  }
}

function failure(error: unknown, signal: AbortSignal, source: AbortSignal, fallback: string) {
  if (signal.aborted) {
    const reason = source.aborted ? source.reason : signal.reason
    return new TreesError(reason?.name === 'TimeoutError' ? 'mcp_timeout' : 'mcp_cancelled')
  }
  if (error instanceof TreesError) return error
  if (error instanceof SdkHttpError && (error.status === 401 || error.status === 403))
    return new TreesError('mcp_auth_failed')
  if (error instanceof SdkError) {
    if (error.cause instanceof TreesError) return error.cause
    switch (error.code) {
      case SdkErrorCode.RequestTimeout:
        return new TreesError('mcp_timeout')
      case SdkErrorCode.ConnectionClosed:
        return new TreesError('mcp_disconnected')
      case SdkErrorCode.InvalidResult:
      case SdkErrorCode.UnsupportedResultType:
      case SdkErrorCode.ListPaginationExceeded:
        return new TreesError(invalid)
    }
  }
  return new TreesError(fallback)
}

// The SDK mirrors annotated properties as UTF-8 HTTP fields. A lone surrogate
// survives JSON escaping but would become U+FFFD in the header.
function checkHeaderValues(schema: unknown, value: unknown) {
  if (!schema || typeof schema !== 'object') return
  if (typeof value === 'string' && 'x-mcp-header' in schema)
    requireThat(value.isWellFormed(), 'mcp_call_failed')
  if (!value || typeof value !== 'object' || !('properties' in schema)) return
  const { properties } = schema
  if (!properties || typeof properties !== 'object') return
  for (const [key, child] of Object.entries(properties)) {
    if (Object.hasOwn(value, key)) checkHeaderValues(child, Reflect.get(value, key))
  }
}

function resultText(result: Awaited<ReturnType<Client['callTool']>>) {
  const parts = result.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))
  if (result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent))
  const text = parts.join('\n')
  if (!text.trim() && result.content.some((block) => block.type !== 'text')) {
    return { text: 'Trees does not support MCP results with only non-text content.', isError: true }
  }
  const truncated = Buffer.byteLength(text) > maxTextBytes
  return {
    text: truncated
      ? new TextDecoder().decode(Buffer.from(text).subarray(0, maxTextBytes), { stream: true })
      : text,
    ...(result.isError && { isError: true }),
    ...(truncated && { truncated: true }),
  }
}

export async function connectMcp(
  target: McpTarget,
  options: { token?: string; signal: AbortSignal; onDisconnect: () => void },
): Promise<McpClient> {
  const { signal: source, onDisconnect } = options
  const transport: McpTransport =
    target.transport === 'http'
      ? new HttpTransport(target.url, options.token)
      : new StdioTransport(target.command, target.args)
  const sdk = new Client(
    { name: 'trees-agent', version: '1.0' },
    {
      versionNegotiation: {
        mode: 'auto',
        probe: { timeoutMs: target.transport === 'stdio' ? 1500 : connectTimeout, maxRetries: 0 },
      },
      listMaxPages: 16,
      inputRequired: { autoFulfill: false },
      logger: {},
    },
  )
  let connected = false
  let active = 0
  sdk.onclose = () => {
    const unexpected = connected && transport.failure
    connected = false
    if (unexpected) onDisconnect()
  }
  const discovery = deadline(source, connectTimeout)
  const { signal } = discovery
  const stop = () => {
    void transport.close()
  }
  signal.addEventListener('abort', stop, { once: true })
  const definitions = new Map<string, Tool>()
  try {
    signal.throwIfAborted()
    await sdk.connect(transport, { signal, timeout: connectTimeout })
    const { tools } = await sdk.listTools(undefined, {
      signal,
      timeout: connectTimeout,
      cacheMode: 'bypass',
    })
    signal.throwIfAborted()
    if (transport.failure) throw transport.failure
    requireThat(tools.length <= 256, invalid)
    for (const { name, description, inputSchema } of tools) {
      // Approval and execution must use the same identifier. Never normalize a server's name.
      requireThat(
        name.length > 0 &&
          name.length <= 128 &&
          name === name.trim() &&
          name.isWellFormed() &&
          !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(name),
        invalid,
      )
      requireThat(!definitions.has(name) && inputSchema.type === 'object', invalid)
      const tool = { name, ...(description !== undefined && { description }), inputSchema }
      definitions.set(name, tool)
    }
    connected = true
  } catch (error) {
    const reason = failure(transport.failure ?? error, signal, source, 'mcp_connection_failed')
    await transport.close()
    throw reason
  } finally {
    signal.removeEventListener('abort', stop)
    discovery.dispose()
  }

  return {
    tools: structuredClone([...definitions.values()]),
    async call(name, args, source) {
      const toolDefinition = definitions.get(name)
      requireThat(connected, 'mcp_disconnected')
      requireThat(toolDefinition && active < maxConcurrent, 'mcp_call_failed')
      const { signal, dispose } = deadline(source, callTimeout)
      active++
      try {
        signal.throwIfAborted()
        const snapshot = structuredClone(args)
        if (transport instanceof HttpTransport && sdk.getProtocolEra() === 'modern')
          checkHeaderValues(toolDefinition.inputSchema, snapshot)
        // An explicit snapshot disables the SDK's automatic header-mismatch replay.
        const result = await sdk.callTool(
          { name, arguments: snapshot },
          { toolDefinition, signal, timeout: callTimeout },
        )
        signal.throwIfAborted()
        return resultText(result)
      } catch (error) {
        throw failure(transport.failure ?? error, signal, source, 'mcp_call_failed')
      } finally {
        active--
        dispose()
      }
    },
    async close() {
      connected = false
      await transport.close()
    },
  }
}
