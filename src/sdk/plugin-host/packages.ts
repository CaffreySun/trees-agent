import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fingerprint, id, requireThat, TreesError } from '../../core/ledger.ts'
import type { PluginVersion } from '../../protocol/plugin-packages.ts'
import { warnLoosePermissions } from '../data-permissions.ts'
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
  const folder = realpathSync.native(path)
  requireThat(statSync(folder).isDirectory(), invalid)
  return folder
}

// Discovery inspects names only. No package or executable is read on project open.
export function discover(root: string) {
  const path = join(root, '.trees', 'plugins')
  if (!lstatSync(path, { throwIfNoEntry: false })) return []
  const folder = directory(path)
  return readdirSync(folder, { withFileTypes: true })
    .filter((item) => {
      if (!safePath(item.name) || item.name.startsWith('.')) return false
      let info: ReturnType<typeof statSync> | undefined
      try {
        info = statSync(join(folder, item.name), { throwIfNoEntry: false })
      } catch {
        // Ignore a broken or looping link.
      }
      return !!info && (info.isDirectory() || (info.isFile() && entryExtension.test(extname(item.name))))
    })
    .map((item) => join(folder, item.name))
    .sort()
}

const roots = new WeakMap<Location, { folder: string; dev: number; ino: number }>()
export function pluginDirectory(location: Location) {
  location.checkData()
  const path = join(location.data, 'plugins')
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
  const folder = directory(path)
  const info = statSync(folder)
  const known = roots.get(location)
  if (known) {
    requireThat(
      known.folder === folder && known.dev === info.dev && known.ino === info.ino,
      'unsafe_data_directory',
    )
  } else roots.set(location, { folder, dev: info.dev, ino: info.ino })
  warnLoosePermissions(folder, info.mode, info.uid)
  return folder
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
  if (npm) {
    requireThat(manifest.name === npm.name, invalid)
    if (exactSemver.test(npm.version)) requireThat(manifest.version === npm.version, invalid)
    else requireThat(typeof manifest.version === 'string' && manifest.version.trim(), invalid)
  }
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
      for (const child of readdirSync(source).sort()) copy(join(source, child), name + '/' + child)
      return
    }
    requireThat(info.isFile() && info.size <= remaining, invalid)
    const bytes = readRegular(source, remaining)
    remaining -= bytes.length
    writeFileSync(path, bytes, { mode: info.mode & 0o111 ? 0o700 : 0o600, flag: 'wx' })
    files.set(name, digest(bytes))
  }
  function copyRoot(source: string) {
    for (const name of readdirSync(directory(source)).sort()) copy(join(source, name), name)
  }
  function version(base: string, entry: string) {
    const name = base ? base + '/' + entry : entry
    requireThat(files.has(name), invalid)
    return fingerprint([base, entry, Array.from(files)])
  }
  return { copy, copyRoot, version, files }
}

const exactSemver =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([a-z0-9-]+(?:\.[a-z0-9-]+)*))?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i

function npmSource(source: string) {
  const spec = source.replace(/^npm:/, '')
  const match = /^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)(?:@(.+))?$/.exec(spec)
  requireThat(match && !match[1].endsWith('.') && !match[1].includes('./'), invalidSource)
  const name = match[1]
  const version = match[2]
  requireThat(
    typeof version === 'string' &&
      version.length <= 128 &&
      version === version.trim() &&
      !version.includes('--') &&
      /^[A-Za-z0-9*^~<>=|+ .-]+$/.test(version),
    invalidSource,
  )
  return { spec, name, args: [], version }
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

function local(source: string, target: string, storage: ReturnType<typeof snapshot>) {
  const file = resolve(source)
  const canonical = realpathSync.native(file)
  // Copying a directory that contains the staging target would recurse into
  // the copy itself. Other locations, including the data directory, are fine.
  requireThat(!inside(canonical, target), invalidSource)
  const info = statSync(canonical)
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
): Promise<Installed> {
  const key = id()
  const target = allocate(location, key)
  try {
    const storage = snapshot(target)
    const info = isAbsolute(source)
      ? local(source, target, storage)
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
