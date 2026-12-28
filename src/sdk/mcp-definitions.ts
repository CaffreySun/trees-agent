import { fingerprint, requireThat } from '../core/ledger.ts'
import type { McpView } from '../protocol/mcp.ts'
import { exportMcpConfigs, parseMcpImport } from './mcp-config.ts'
import { type McpEntry, mcpSettings } from './mcp-settings.ts'
import { checked, checkedGlobalAction, exportRequest, importRequest } from './mcp-validation.ts'

// Resolve conflicts and export ids only against the manifest(s) the caller
// can see. In particular, global previews cannot reveal a local override.
export function definitionTransfers(
  settings: ReturnType<typeof mcpSettings>,
  readProject?: () => McpEntry[],
) {
  const list = readProject ?? settings.list
  return {
    preview(input: unknown) {
      const rows = list()
      const { scope, text } = checked(importRequest, input)
      requireThat(readProject || scope === 'global', 'invalid_mcp_config')
      const preview = parseMcpImport(text)
      for (const row of preview.items) {
        if (row.config) Object.assign(row, settings.conflicts(scope, row.config, rows))
      }
      return preview
    },
    export(input: unknown) {
      const rows = list()
      const { ids, format } = checked(exportRequest, input)
      const configs = ids.map((id) => {
        const row = rows.find((item) => item.id === id)
        requireThat(row, 'mcp_unavailable')
        requireThat(!row.invalidDefinition, 'invalid_mcp_config')
        return row.config
      })
      return { text: exportMcpConfigs(configs, format) }
    },
  }
}

export function globalMcp(data: string, verify: () => void, notify: () => void) {
  const settings = mcpSettings(data, verify, notify)
  const revision = (item: McpEntry) => fingerprint(['global', item.id, item.config])
  function view(): McpView {
    return {
      servers: settings.list().map((item) => ({
        ...structuredClone(item.config),
        id: item.id,
        scope: 'global',
        revision: revision(item),
        ...(item.invalidDefinition && { invalidDefinition: true }),
        status: 'disabled',
        tools: [],
      })),
    }
  }
  async function change(input: unknown) {
    verify()
    const action = checkedGlobalAction(input)
    if (action.kind === 'add' || action.kind === 'import') {
      await settings.apply('global', action.kind === 'add' ? [action] : action.items)
    } else {
      const item = settings.list().find((row) => row.id === action.id)
      requireThat(item, 'mcp_unavailable')
      requireThat(revision(item) === action.revision, 'stale_mcp')
      if (action.kind === 'edit') await settings.apply('global', [action], item.id)
      else await settings.remove(item)
    }
    return view()
  }
  return { view, change, ...definitionTransfers(settings), close: settings.close }
}
