// Import keeps a snapshot. Its content identifies the version. Only an explicit
// update names an existing plugin and retains its identity across package names.
export type PluginVersion = {
  version: string
  name: string
  source: string
  entry: string
  installedAt: number
  usedBy: number
}

export type PluginPackage = {
  id: string
  scope: 'global' | 'project'
  versions: PluginVersion[]
}

export type PluginLibrary = { revision: string; packages: PluginPackage[] }

// enabled is the project's saved choice. Only a live instance can receive work.
export type PluginBinding = {
  id: string
  version: string
  enabled: boolean
  commands: boolean
  tools: boolean
  instance?: string
  error?: string
}

export type ProjectPlugins = PluginLibrary & {
  allowed: boolean
  discovered: string[]
  bindings: PluginBinding[]
  warnings: string[]
}

type PackageChange =
  | { kind: 'import'; source: string; id?: string }
  | { kind: 'remove'; id: string; version: string }

export type GlobalPluginChange = {
  scope: 'global'
  revision: string
  confirmed: true
} & PackageChange

// A project may import or remove only private packages. It can select an
// installed version of either scope without changing another project's choice.
export type ProjectPluginChange = {
  scope: 'project'
  revision: string
  confirmed: true
} & (
  | PackageChange
  | { kind: 'enable'; id: string; version: string }
  | { kind: 'disable' | 'reload'; id: string }
  | { kind: 'switches'; id: string; commands: boolean; tools: boolean }
)
