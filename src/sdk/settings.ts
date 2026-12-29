import type { Thinking } from '../core/index.ts'
import { requireThat } from '../core/ledger.ts'
import { createPi } from '../pi/index.ts'
import { localModels, modelList } from '../pi/local-catalog.ts'
import { providerCatalog } from '../pi/providers.ts'
import { customBaseUrl } from '../policy/local-models.ts'
import { preferences } from './appearance.ts'
import { openCatalogDatabase } from './catalog.ts'
import {
  type connectionScope,
  type ModelConfiguration,
  openGlobalConfiguration,
} from './configuration.ts'
import type { AppOptions } from './index.ts'
import { languagePreference } from './language.ts'
import { globalMcp } from './mcp-definitions.ts'
import { containsCredential, secret } from './model-settings.ts'
import { openPluginLibrary } from './plugin-host/index.ts'

export function settingsFor<T extends object>(
  config: ModelConfiguration<T>,
  {
    catalog,
    adapter,
    notify,
    verify,
    signal,
    fetcher = fetch,
  }: {
    catalog: ReturnType<typeof openCatalogDatabase>
    adapter: ReturnType<typeof createPi>
    notify: () => void
    verify: () => void
    signal: AbortSignal
    fetcher?: typeof fetch
  },
) {
  return {
    ...preferences(catalog, notify, verify),
    ...languagePreference(catalog, notify, verify),
    presets: providerCatalog,
    async localModels(service: string) {
      verify()
      return localModels(service, fetcher, signal)
    },
    async customModels(baseUrl: string, apiKey?: string) {
      verify()
      const address = customBaseUrl(baseUrl)
      requireThat(address, 'invalid_endpoint')
      const key = apiKey === undefined ? undefined : secret(apiKey)
      if (key && key.length >= 8) requireThat(!containsCredential(address, key), 'credential_in_profile')
      const models = await modelList(address, fetcher, signal, 'catalog_unavailable', key)
      verify()
      return key ? models.filter((id) => !containsCredential(id, key)) : models
    },
    async probe(id: string, version: string, thinking?: Thinking) {
      verify()
      requireThat(config.view(false).version === version, 'settings_changed')
      const result = await adapter.probe(id, thinking, signal)
      requireThat(config.view(false).version === version, 'settings_changed')
      return result
    },
    async addPreset(...args: Parameters<typeof config.addPreset>) {
      verify()
      const view = config.addPreset(...args)
      notify()
      return view
    },
    async forget(...args: Parameters<typeof config.forget>) {
      verify()
      const view = config.forget(...args)
      adapter.forgetContinuations()
      notify()
      return view
    },
    async setDefault(...args: Parameters<typeof config.setDefault>) {
      verify()
      const view = config.setDefault(...args)
      notify()
      return view
    },
    async supply(...args: Parameters<typeof config.supply>) {
      verify()
      const view = config.supply(...args)
      adapter.forgetContinuations()
      notify()
      return view
    },
    async setRetry(...args: Parameters<typeof config.setRetry>) {
      verify()
      const view = config.setRetry(...args)
      notify()
      return view
    },
    async editModel(...args: Parameters<typeof config.editModel>) {
      verify()
      const view = config.editModel(...args)
      adapter.forgetContinuations()
      notify()
      return view
    },
    async addConnection(...args: Parameters<typeof config.addConnection>) {
      verify()
      const view = config.addConnection(...args)
      notify()
      return view
    },
    async addConnections(...args: Parameters<typeof config.addConnections>) {
      verify()
      const view = config.addConnections(...args)
      notify()
      return view
    },
  }
}

// The service has model profiles and preferences, but no implicit project or file tools.
export async function openServiceSettings(
  options: Omit<AppOptions, 'workspace'>,
  profiles: ReturnType<typeof connectionScope>,
  notify: () => void,
) {
  const config = await openGlobalConfiguration(options, profiles)
  const stop = new AbortController()
  function verify() {
    requireThat(!stop.signal.aborted, 'closed')
    config.checkData()
  }
  const adapter = createPi({
    connection: config.connection,
    parallelism: options.parallelism,
    responseLimits: options.responseLimits,
    fetch: async (url, init) => {
      verify()
      return (options.fetch ?? fetch)(url, init)
    },
  })
  const catalog = openCatalogDatabase(config.data)
  const mcp = globalMcp(
    config.data,
    () => {
      verify()
      requireThat(!options.allowEffect, 'read_only')
    },
    notify,
  )
  return {
    newCatalog: catalog.created,
    plugins: openPluginLibrary({
      data: config.data,
      changed: notify,
      signal: stop.signal,
      checkData() {
        verify()
        requireThat(!options.allowEffect && !!options.plugins && options.trusted, 'plugin_not_allowed')
      },
    }),
    mcp,
    settings: settingsFor(config, {
      catalog,
      adapter,
      notify,
      verify,
      signal: stop.signal,
      fetcher: options.fetch,
    }),
    view: () => {
      verify()
      return config.view(false)
    },
    close() {
      stop.abort()
      mcp.close()
      catalog.close()
    },
  }
}

export type ServiceSettings = Awaited<ReturnType<typeof openServiceSettings>>
