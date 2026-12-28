import { type Client, METHOD_NOT_FOUND, ProtocolError } from '@modelcontextprotocol/client'
import { requireThat, TreesError } from '../core/ledger.ts'
import type { McpCatalog, McpContent, McpSelection } from '../protocol/mcp.ts'
import {
  checkMcpName,
  checkParameters,
  checkResourceUri,
  parameterValues,
  resourceTemplate,
} from './mcp-parameters.ts'
import { invalid } from './mcp-transport.ts'

function checkText(value: string) {
  requireThat(!/(?![\t\r\n])[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(value), invalid)
}

export function mcpSummary({
  name,
  description,
  mimeType,
}: {
  name: string
  description?: string
  mimeType?: string
}) {
  checkMcpName(name)
  if (description !== undefined) checkText(description)
  if (mimeType !== undefined) checkMcpName(mimeType)
  return {
    name,
    ...(description !== undefined && { description }),
    ...(mimeType !== undefined && { mimeType }),
  }
}

// Some servers implement only one of the two list methods under resources.
// A failed page, authorization error or malformed response must still fail discovery.
async function resourceList<T>(request: Promise<T[]>) {
  try {
    return await request
  } catch (error) {
    if (error instanceof ProtocolError && error.code === METHOD_NOT_FOUND) return []
    throw error
  }
}

function distinct(keys: string[]) {
  requireThat(keys.length <= 256, 'mcp_limit')
  requireThat(new Set(keys).size === keys.length, invalid)
}

export async function discoverCatalog(sdk: Client, signal: AbortSignal): Promise<McpCatalog> {
  const capabilities = sdk.getServerCapabilities()
  const options = { signal, cacheMode: 'bypass' as const }
  const catalog: McpCatalog = { resources: [], templates: [], prompts: [] }
  if (capabilities?.resources) {
    const resources = await resourceList(sdk.listResources(undefined, options).then((r) => r.resources))
    distinct(resources.map((item) => item.uri))
    catalog.resources = resources.map((item) => {
      checkResourceUri(item.uri)
      return { ...mcpSummary(item), uri: item.uri }
    })
    const templates = await resourceList(
      sdk.listResourceTemplates(undefined, options).then((r) => r.resourceTemplates),
    )
    distinct(templates.map((item) => item.uriTemplate))
    catalog.templates = templates.map((item) => ({
      ...mcpSummary(item),
      uriTemplate: item.uriTemplate,
      arguments: resourceTemplate(item.uriTemplate).parameters,
    }))
  }
  if (capabilities?.prompts) {
    const { prompts } = await sdk.listPrompts(undefined, options)
    distinct(prompts.map((item) => item.name))
    catalog.prompts = prompts.map((item) => {
      const args = item.arguments ?? []
      checkParameters(args)
      return {
        ...mcpSummary(item),
        arguments: args.map((arg) => ({
          ...mcpSummary(arg),
          ...(arg.required !== undefined && { required: arg.required }),
        })),
      }
    })
  }
  requireThat(Buffer.byteLength(JSON.stringify(catalog)) <= 256 * 1024, 'mcp_limit')
  return catalog
}

function preview(parts: string[]) {
  const text = parts.join('\n\n')
  requireThat(Buffer.byteLength(text) <= 64 * 1024, 'mcp_content_too_large')
  requireThat(text.trim(), 'mcp_unsupported_content')
  checkText(text)
  return text
}

export async function readContent(
  sdk: Client,
  catalog: McpCatalog,
  selection: McpSelection,
  signal: AbortSignal,
): Promise<McpContent> {
  if (selection.kind === 'prompt') {
    const prompt = catalog.prompts.find((p) => p.name === selection.name)
    requireThat(prompt, 'stale_mcp')
    const args = parameterValues(prompt.arguments, selection.arguments)
    const { messages } = await sdk.getPrompt({ name: prompt.name, arguments: args }, { signal })
    // Render roles as plain text. Never create conversation turns or follow links.
    const parts = messages.map(({ role, content }) => {
      const label = messages.length > 1 ? '[' + role + ']\n' : ''
      if (content.type === 'text') return label + content.text
      if (content.type === 'resource' && 'text' in content.resource) {
        checkResourceUri(content.resource.uri)
        return label + content.resource.text
      }
      throw new TreesError('mcp_unsupported_content')
    })
    return { name: prompt.name, text: preview(parts) }
  }
  let name: string
  let uri: string
  if (selection.kind === 'template') {
    const template = catalog.templates.find((t) => t.uriTemplate === selection.uriTemplate)
    requireThat(template, 'stale_mcp')
    name = template.name
    uri = resourceTemplate(template.uriTemplate).expand(selection.arguments)
  } else {
    requireThat(selection.kind === 'resource', 'mcp_unavailable')
    const resource = catalog.resources.find((r) => r.uri === selection.uri)
    requireThat(resource, 'stale_mcp')
    name = resource.name
    uri = resource.uri
  }
  const { contents } = await sdk.readResource({ uri }, { signal, cacheMode: 'bypass' })
  const parts = contents.map((part) => {
    requireThat(part.uri === uri, invalid)
    requireThat('text' in part, 'mcp_unsupported_content')
    return part.text
  })
  return { name, uri, text: preview(parts) }
}
