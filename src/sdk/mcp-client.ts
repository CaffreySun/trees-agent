import { Client, SdkError, SdkErrorCode, SdkHttpError, type Tool } from '@modelcontextprotocol/client'
import { fingerprint, requireThat, TreesError } from '../core/ledger.ts'
import type { McpCatalog, McpContent, McpSelection, McpTarget, McpToolSummary } from '../protocol/mcp.ts'
import { discoverCatalog, mcpSummary, readContent } from './mcp-content.ts'
import type { McpConnectOptions } from './mcp-runtime.ts'
import { httpDetail, invalid, McpTransport, maxConcurrent } from './mcp-transport.ts'
import { HttpTransport } from './mcp-transport-http.ts'
import { StdioTransport } from './mcp-transport-stdio.ts'

export type McpTool = McpToolSummary & { inputSchema: Record<string, unknown> }
export type McpClient = {
  tools: McpTool[]
  toolFingerprint(name: string): string
  catalog: McpCatalog
  refresh(signal: AbortSignal): Promise<void>
  read(selection: McpSelection, signal: AbortSignal): Promise<McpContent>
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

function sdkHttpDetail(error: SdkHttpError) {
  const rawLocation = error.data.location
  const statusText = error.data.statusText
  const fromStatus =
    typeof statusText === 'string' && statusText.startsWith('Location: ')
      ? statusText.slice('Location: '.length)
      : undefined
  const location =
    typeof rawLocation === 'string' || Array.isArray(rawLocation) ? rawLocation : fromStatus
  return httpDetail(error.status, location)
}

function failure(error: unknown, signal: AbortSignal, source: AbortSignal, fallback: string) {
  if (signal.aborted) {
    const reason = source.aborted ? source.reason : signal.reason
    return new TreesError(reason?.name === 'TimeoutError' ? 'mcp_timeout' : 'mcp_cancelled')
  }
  if (error instanceof TreesError) return error
  if (error instanceof SdkHttpError) {
    if (error.status === 401 || error.status === 403)
      return new TreesError('mcp_auth_failed', sdkHttpDetail(error))
    return new TreesError(fallback, sdkHttpDetail(error))
  }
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

// Extended targets must first be resolved and authorized by the project host.
function transportFor(target: McpTarget | McpTransport, token?: string) {
  if (target instanceof McpTransport) {
    requireThat(token === undefined, 'invalid_mcp_config')
    return target
  }
  if (target.transport === 'http') {
    requireThat(
      target.headers === undefined && target.bearer === undefined && target.legacySse === undefined,
      'invalid_mcp_config',
    )
    return new HttpTransport(target.url, token)
  }
  requireThat(
    target.cwd === undefined && target.env === undefined && token === undefined,
    'invalid_mcp_config',
  )
  return new StdioTransport(target.command, target.args)
}

async function discover(sdk: Client, transport: McpTransport, signal: AbortSignal) {
  transport.beginDiscovery()
  const definitions = new Map<string, { tool: Tool; fingerprint: string }>()
  const tools: McpTool[] = []
  if (sdk.getServerCapabilities()?.tools) {
    const page = await sdk.listTools(undefined, { signal, timeout: connectTimeout, cacheMode: 'bypass' })
    requireThat(page.tools.length <= 256, invalid)
    for (const definition of page.tools) {
      const { name, description, inputSchema, annotations } = definition
      requireThat(!definitions.has(name) && inputSchema.type === 'object', invalid)
      const tool = { ...mcpSummary({ name, description }), inputSchema: structuredClone(inputSchema) }
      // Bind policy to the entire SDK definition without publishing its extra
      // metadata or installing the server's output schema as a validator.
      definitions.set(name, { tool, fingerprint: fingerprint(definition) })
      const readOnlyHint = annotations?.readOnlyHint
      tools.push({ ...tool, ...(readOnlyHint !== undefined && { readOnlyHint }) })
    }
  }
  const catalog = await discoverCatalog(sdk, signal)
  return { definitions, tools, catalog }
}

export async function connectMcp(
  target: McpTarget | McpTransport,
  options: McpConnectOptions,
): Promise<McpClient> {
  const { signal: source, onDisconnect } = options
  const transport = transportFor(target, options.token)
  const stdio = transport instanceof StdioTransport
  const sdk = new Client(
    { name: 'trees-agent', version: '1.0' },
    {
      // Explicit two-endpoint SSE servers can silently ignore server/discover.
      versionNegotiation: transport.legacySse
        ? { mode: 'legacy' }
        : {
            mode: 'auto',
            probe: { timeoutMs: stdio ? 1500 : connectTimeout, maxRetries: 0 },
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
    if (unexpected) onDisconnect(transport.failure)
  }
  const discovery = deadline(source, connectTimeout)
  const { signal } = discovery
  const stop = () => {
    void transport.close()
  }
  signal.addEventListener('abort', stop, { once: true })
  let inventory: Awaited<ReturnType<typeof discover>>
  try {
    signal.throwIfAborted()
    await sdk.connect(transport, { signal, timeout: connectTimeout })
    inventory = await discover(sdk, transport, signal)
    signal.throwIfAborted()
    if (transport.failure) throw transport.failure
    connected = true
  } catch (error) {
    const reason = failure(transport.failure ?? error, signal, source, 'mcp_connection_failed')
    await transport.close()
    throw reason
  } finally {
    signal.removeEventListener('abort', stop)
    discovery.dispose()
  }

  let refreshing = false
  async function request<T>(source: AbortSignal, run: (signal: AbortSignal) => Promise<T>) {
    requireThat(connected, 'mcp_disconnected')
    requireThat(!refreshing, 'mcp_busy')
    requireThat(active < maxConcurrent, 'mcp_call_failed')
    const { signal, dispose } = deadline(source, callTimeout)
    active++
    try {
      signal.throwIfAborted()
      const result = await run(signal)
      signal.throwIfAborted()
      requireThat(connected, 'mcp_disconnected')
      return result
    } catch (error) {
      throw failure(transport.failure ?? error, signal, source, 'mcp_call_failed')
    } finally {
      active--
      dispose()
    }
  }

  return {
    get tools() {
      return structuredClone(inventory.tools)
    },
    toolFingerprint(name) {
      const entry = inventory.definitions.get(name)
      requireThat(entry, 'stale_mcp')
      return entry.fingerprint
    },
    get catalog() {
      return structuredClone(inventory.catalog)
    },
    async refresh(source) {
      requireThat(connected, 'mcp_disconnected')
      requireThat(!refreshing && active < maxConcurrent, 'mcp_busy')
      refreshing = true
      const { signal, dispose } = deadline(source, connectTimeout)
      try {
        signal.throwIfAborted()
        const next = await discover(sdk, transport, signal)
        signal.throwIfAborted()
        requireThat(connected, 'mcp_disconnected')
        inventory = next
      } catch (error) {
        throw failure(transport.failure ?? error, signal, source, 'mcp_connection_failed')
      } finally {
        refreshing = false
        dispose()
      }
    },
    read(selection, source) {
      return request(source, async (signal) => {
        const { catalog } = inventory
        const content = await readContent(sdk, catalog, selection, signal)
        requireThat(inventory.catalog === catalog, 'stale_mcp')
        return content
      })
    },
    call(name, args, source) {
      return request(source, async (signal) => {
        const toolDefinition = inventory.definitions.get(name)?.tool
        requireThat(toolDefinition, 'mcp_call_failed')
        const snapshot = structuredClone(args)
        if (!stdio && sdk.getProtocolEra() === 'modern')
          checkHeaderValues(toolDefinition.inputSchema, snapshot)
        // An explicit snapshot disables the SDK's automatic header-mismatch replay.
        const result = await sdk.callTool(
          { name, arguments: snapshot },
          { toolDefinition, signal, timeout: callTimeout },
        )
        signal.throwIfAborted()
        return resultText(result)
      })
    },
    async close() {
      connected = false
      await transport.close()
    },
  }
}
