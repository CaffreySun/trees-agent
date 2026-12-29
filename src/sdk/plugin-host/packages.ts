import { lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fingerprint, id, requireThat, TreesError } from '../../core/ledger.ts'
import { permitsPath } from '../../policy/files.ts'
import { mcpNpxPackage } from '../../policy/mcp.ts'
import type { PluginVersion } from '../../protocol/plugin-packages.ts'
import { preparePackage } from '../mcp-transport-stdio.ts'
import { digest, readRegular } from '../regular-file.ts'
import { inside } from '../workspace-tools.ts'

export type Location = { data: string; checkData: () => void }
export type Installed = Omit<PluginVersion, 'usedBy'> & { key: string; base: string }
const entryExtension = /^\.[cm]?[jt]s$/
const assetExtension = /^\.(?:m?js|css|json|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|wasm)$/i
const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
const invalid = 'invalid_plugin_package'
const invalidSource = 'invalid_plugin_package_source'

function safePath(path: string) {
  return (
    path.length > 0 &&
    path.length <= 4096 &&
    !unsafe.test(path) &&
    !/[:\\]/.test(path) &&
    path.split('/').every((part) => part && !/[. ]$/.test(part))
  )
}

function directory(path: string) {
  const info = lstatSync(path)
  requireThat(info.isDirectory() && realpathSync.native(path) === path, invalid)
  return path
}

// Discovery inspects names only. No package or executable is read on project open.
export function discover(root: string) {
  const folder = join(root, '.trees', 'plugins')
  if (!lstatSync(folder, { throwIfNoEntry: false })) return []
  return readdirSync(directory(folder), { withFileTypes: true })
    .filter(
      (item) =>
        safePath(item.name) &&
        !item.name.startsWith('.') &&
        (item.isDirectory() || (item.isFile() && entryExtension.test(extname(item.name)))),
    )
    .map((item) => join(folder, item.name))
    .sort()
}

export function pluginDirectory(location: Location) {
  location.checkData()
  const folder = join(location.data, 'plugins')
  if (!lstatSync(folder, { throwIfNoEntry: false })) mkdirSync(folder, { mode: 0o700 })
  return directory(folder)
}

function allocate(location: Location, key: string) {
  const path = join(pluginDirectory(location), key)
  mkdirSync(path, { mode: 0o700 })
  return directory(path)
}

export function discard(location: Location, key: string) {
  requireThat(/^[a-f0-9-]{36}$/.test(key), invalid)
  const folder = join(pluginDirectory(location), key)
  if (lstatSync(folder, { throwIfNoEntry: false })) rmSync(directory(folder), { recursive: true })
}

function describe(path: string, fallback: string, npm?: { name: string; version: string }) {
  const file = join(path, 'package.json')
  const manifest = lstatSync(file, { throwIfNoEntry: false })
    ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readRegular(file, 1024 * 1024)))
    : {}
  requireThat(manifest && typeof manifest === 'object' && !Array.isArray(manifest), invalid)
  if (npm) requireThat(manifest.name === npm.name && manifest.version === npm.version, invalid)
  const name = manifest.name ?? fallback
  requireThat(
    typeof name === 'string' && name.trim() && !unsafe.test(name) && name.length <= 256,
    invalid,
  )
  const exports = manifest.exports?.['.'] ?? manifest.exports
  const main =
    manifest.main ??
    (typeof exports === 'string' ? exports : (exports?.import ?? exports?.default)) ??
    ['index.js', 'index.mjs', 'index.cjs', 'index.ts', 'index.mts', 'index.cts'].find((file) =>
      lstatSync(join(path, file), { throwIfNoEntry: false })?.isFile(),
    )
  requireThat(typeof main === 'string', invalid)
  const entry = main.replace(/^\.\//, '')
  requireThat(safePath(entry) && entryExtension.test(extname(entry)), invalid)
  return { name, entry }
}

// The digest covers entry selection, relative names and the bytes copied, including
// runtime dependencies and web assets. Never follow links or collect shell shims.
function snapshot(target: string) {
  const files = new Map<string, string>()
  let remaining = 256 * 1024 * 1024
  let count = 0
  function copy(source: string, name: string) {
    requireThat(safePath(name) && ++count <= 20_000 && name.split('/').length <= 64, invalid)
    const info = lstatSync(source)
    const path = join(target, name)
    if (info.isDirectory()) {
      directory(source)
      mkdirSync(path, { mode: 0o700 })
      for (const child of readdirSync(source).sort()) {
        if (child === '.bin' || child === '.package-lock.json' || !permitsPath(name + '/' + child))
          continue
        copy(join(source, child), name + '/' + child)
      }
      return
    }
    requireThat(info.isFile() && info.size <= remaining, invalid)
    const bytes = readRegular(source, remaining)
    remaining -= bytes.length
    writeFileSync(path, bytes, { mode: info.mode & 0o111 ? 0o700 : 0o600, flag: 'wx' })
    files.set(name, digest(bytes))
  }
  function copyRoot(source: string) {
    for (const name of readdirSync(directory(source)).sort()) {
      if (permitsPath(name)) copy(join(source, name), name)
    }
  }
  function version(base: string, entry: string) {
    const name = base ? base + '/' + entry : entry
    requireThat(files.has(name), invalid)
    return fingerprint([base, entry, Array.from(files)])
  }
  return { copy, copyRoot, version, files }
}

function npmSource(source: string) {
  const spec = source.replace(/^npm:/, '')
  const pkg = mcpNpxPackage([spec])
  requireThat(pkg, invalidSource)
  const version = spec.slice(pkg.name.length + 1)
  const match =
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([a-z0-9-]+(?:\.[a-z0-9-]+)*))?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i.exec(
      version,
    )
  requireThat(match && !match[1]?.split('.').some((part) => /^0\d+$/.test(part)), invalidSource)
  return { ...pkg, version }
}

async function download(
  location: Location,
  source: string,
  target: string,
  storage: ReturnType<typeof snapshot>,
  signal: AbortSignal,
) {
  const pkg = npmSource(source)
  const key = id()
  const temp = allocate(location, key)
  try {
    try {
      await preparePackage(
        'npx',
        pkg.spec,
        temp,
        AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        {
          verify: location.checkData,
        },
      )
    } catch {
      throw new TreesError('plugin_install_failed')
    }
    location.checkData()
    signal.throwIfAborted()
    // Preserve the entire dependency tree, including hoisted peers. The package
    // root, not node_modules or the download cache, is the base for web assets.
    storage.copy(join(directory(temp), 'node_modules'), 'node_modules')
    const base = 'node_modules/' + pkg.name
    const info = describe(directory(join(target, base)), pkg.name, pkg)
    return { ...info, base, source: 'npm:' + pkg.spec }
  } finally {
    discard(location, key)
  }
}

function local(
  location: Location,
  source: string,
  target: string,
  storage: ReturnType<typeof snapshot>,
  root?: string,
) {
  const file = resolve(source)
  const canonical = realpathSync.native(file)
  const folder = root && join(root, '.trees', 'plugins')
  const candidate =
    folder &&
    inside(folder, file) &&
    file !== folder &&
    file === canonical &&
    permitsPath(relative(folder, file))
  requireThat(
    (candidate || (permitsPath(file) && permitsPath(canonical))) &&
      !inside(location.data, canonical) &&
      !inside(canonical, location.data),
    invalidSource,
  )
  const info = lstatSync(file)
  if (info.isDirectory()) {
    storage.copyRoot(canonical)
    return { ...describe(target, basename(canonical)), base: '', source: canonical }
  }
  requireThat(info.isFile() && entryExtension.test(extname(canonical)), invalid)
  const entry = 'plugin' + extname(canonical)
  storage.copy(canonical, entry)
  return { name: basename(canonical), entry, base: '', source: canonical }
}

export async function install(
  location: Location,
  source: string,
  signal: AbortSignal,
  root?: string,
): Promise<Installed> {
  const key = id()
  const target = allocate(location, key)
  try {
    const storage = snapshot(target)
    const info = isAbsolute(source)
      ? local(location, source, target, storage, root)
      : await download(location, source, target, storage, signal)
    return { ...info, key, version: storage.version(info.base, info.entry), installedAt: Date.now() }
  } catch (error) {
    discard(location, key)
    if (error instanceof TreesError) throw error
    throw new TreesError(invalid)
  }
}

// Each activation gets a fresh module graph, even for CommonJS and relative
// imports cached by Node. No files in the original project are run in place.
export function materialize(location: Location, item: Installed, instance: string) {
  const target = allocate(location, instance)
  try {
    const storage = snapshot(target)
    storage.copyRoot(join(pluginDirectory(location), item.key))
    requireThat(storage.version(item.base, item.entry) === item.version, 'plugin_changed')
    const path = join(target, item.base)
    return {
      entry: pathToFileURL(join(path, item.entry)).href,
      asset(pathname: string) {
        const name = pathname.replace(/^\.\//, '')
        requireThat(safePath(name) && assetExtension.test(extname(name)), 'invalid_plugin_asset')
        const expected = storage.files.get(item.base ? item.base + '/' + name : name)
        requireThat(expected, 'invalid_plugin_asset')
        const bytes = readRegular(join(path, name))
        requireThat(digest(bytes) === expected, 'plugin_changed')
        return bytes
      },
    }
  } catch {
    discard(location, instance)
    throw new TreesError('plugin_changed')
  }
}
