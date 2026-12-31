import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fchmodSync,
  fchownSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { id, requireThat } from '../core/ledger.ts'
import { maxFileBytes } from '../policy/files.ts'

const flags = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
function checkSameFile(before: Stats, after: Stats | undefined, code: string, allowLinks = false) {
  requireThat(
    after?.isFile() &&
      (allowLinks || after.nlink === 1) &&
      after.dev === before.dev &&
      after.ino === before.ino &&
      after.size === before.size &&
      after.ctimeMs === before.ctimeMs &&
      after.mtimeMs === before.mtimeMs &&
      after.uid === before.uid &&
      after.mode === before.mode,
    code,
  )
}

export function checkUnchanged(
  path: string,
  before: Stats | undefined,
  code = 'file_changed',
  allowLinks = false,
) {
  const after = lstatSync(path, { throwIfNoEntry: false })
  if (!before) return requireThat(!after, code)
  checkSameFile(before, after, code, allowLinks)
}

function createPrivateFile(path: string, text: string) {
  writeFileSync(path, text, { mode: 0o600, flag: 'wx', flush: true })
}
export function replacePrivateFile(
  path: string,
  content: string,
  check: () => void,
  create = createPrivateFile,
) {
  const temp = path + '.' + id()
  create(temp, content + '\n')
  const staged = lstatSync(temp)
  try {
    check()
    checkUnchanged(temp, staged)
    renameSync(temp, path)
  } catch (error) {
    removeOwned(temp, staged)
    throw error
  }
}

export const digest = (content: Buffer | string) => createHash('sha256').update(content).digest('hex')

// Callers pass canonical paths. Validate the opened file as well as the path,
// without truncating it on open. Bound reads even if the file grows afterwards.
function verify(fd: number, path: string, limit: number, allowLinks = false) {
  const file = fstatSync(fd)
  const named = lstatSync(path)
  requireThat(file.isFile() && file.size <= limit, 'unsupported_file')
  requireThat(allowLinks || file.nlink === 1, 'linked_file')
  requireThat(
    file.dev === named.dev && file.ino === named.ino && realpathSync(path) === path,
    'file_changed',
  )
  return file
}
function bytes(fd: number, path: string, limit: number, expected?: Stats, allowLinks = false) {
  const file = verify(fd, path, limit, allowLinks)
  if (expected) checkSameFile(expected, file, 'file_changed', allowLinks)
  const contents = Buffer.alloc(file.size)
  let offset = 0
  while (offset < contents.length) {
    const size = readSync(fd, contents, offset, contents.length - offset, offset)
    requireThat(size, 'file_changed')
    offset += size
  }
  const after = verify(fd, path, limit, allowLinks)
  requireThat(after.size === file.size && after.ctimeMs === file.ctimeMs, 'file_changed')
  return contents
}
export function readRegular(path: string, limit = maxFileBytes, expected?: Stats, allowLinks = false) {
  requireThat(lstatSync(path).isFile(), 'unsupported_file')
  const fd = openSync(path, flags | constants.O_RDONLY)
  try {
    return bytes(fd, path, limit, expected, allowLinks)
  } finally {
    closeSync(fd)
  }
}
// Stream content in fixed-size chunks so large files never need to fit in memory.
// Returns the SHA-256 digest used for version checks.
export function readRegularStream(
  path: string,
  limit: number,
  onText?: (text: string) => void,
  expected?: Stats,
  allowLinks = false,
) {
  requireThat(lstatSync(path).isFile(), 'unsupported_file')
  const fd = openSync(path, flags | constants.O_RDONLY)
  try {
    const file = verify(fd, path, limit, allowLinks)
    if (expected) checkSameFile(expected, file, 'file_changed', allowLinks)
    const hash = createHash('sha256')
    const decoder = onText ? new StringDecoder('utf8') : undefined
    const chunk = Buffer.allocUnsafe(64 * 1024)
    let offset = 0
    while (offset < file.size) {
      const size = readSync(fd, chunk, 0, Math.min(chunk.length, file.size - offset), offset)
      requireThat(size, 'file_changed')
      const piece = chunk.subarray(0, size)
      hash.update(piece)
      if (onText && decoder) {
        const text = decoder.write(piece)
        if (text) onText(text)
      }
      offset += size
    }
    if (onText && decoder) {
      const tail = decoder.end()
      if (tail) onText(tail)
    }
    const after = verify(fd, path, limit, allowLinks)
    requireThat(after.size === file.size && after.ctimeMs === file.ctimeMs, 'file_changed')
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}
export function digestRegular(path: string, limit = maxFileBytes, expected?: Stats, allowLinks = false) {
  return readRegularStream(path, limit, undefined, expected, allowLinks)
}
function removeOwned(path: string, file: Stats) {
  const named = lstatSync(path, { throwIfNoEntry: false })
  if (named && named.dev === file.dev && named.ino === file.ino) unlinkSync(path)
}
// Node's copyFile does not preserve ACLs and extended attributes. Pass only
// the verified source descriptor and a fixed name in a private staging folder.
const replacement = 'replacement'
function copyAttributes(source: number, fd: number, path: string) {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return
  const args =
    process.platform === 'darwin'
      ? ['-p', '/dev/fd/3', replacement]
      : ['--attributes-only', '--preserve=mode,ownership,xattr', '-T', '/proc/self/fd/3', replacement]
  const result = spawnSync('/bin/cp', args, {
    cwd: dirname(path),
    env: {},
    stdio: ['ignore', 'ignore', 'pipe', source],
  })
  requireThat(result.status === 0 && !result.stderr.length, 'file_attributes')
  verify(fd, path, maxFileBytes)
  // macOS cp also copied the bytes. Only truncate the staged file.
  if (process.platform === 'darwin') ftruncateSync(fd, 0)
}
function createFile(path: string, content: string, original?: { fd: number; stat: Stats }) {
  const fd = openSync(
    path,
    flags | constants.O_RDWR | constants.O_CREAT | constants.O_EXCL,
    original ? 0o600 : 0o666,
  )
  let created: Stats | undefined
  try {
    try {
      created = verify(fd, path, maxFileBytes)
      if (original) copyAttributes(original.fd, fd, path)
      writeFileSync(fd, content, 'utf8')
      requireThat(bytes(fd, path, maxFileBytes).equals(Buffer.from(content)), 'file_changed')
      if (original && process.platform !== 'win32') {
        const { uid, gid, mode } = original.stat
        const current = fstatSync(fd)
        if (uid !== current.uid || gid !== current.gid) fchownSync(fd, uid, gid)
        fchmodSync(fd, mode & 0o777)
        const saved = fstatSync(fd)
        requireThat(
          saved.uid === uid && saved.gid === gid && (saved.mode & 0o7777) === (mode & 0o777),
          'file_attributes',
        )
      }
      fsyncSync(fd)
      return verify(fd, path, maxFileBytes)
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if (created) removeOwned(path, created)
    throw error
  }
}
export function writeRegular(path: string, content: string, before: string | null) {
  if (before === null) {
    createFile(path, content)
    return
  }
  // Stage a complete replacement on the same filesystem. The original must
  // still be writable and match the branch's read immediately before rename.
  const folder = mkdtempSync(join(dirname(path), '.trees-'))
  const temp = join(folder, replacement)
  let staged: Stats | undefined
  try {
    const fd = openSync(path, flags | constants.O_RDWR)
    try {
      const original = verify(fd, path, maxFileBytes, true)
      staged = createFile(temp, content, { fd, stat: original })
      requireThat(
        digest(bytes(fd, path, maxFileBytes, undefined, true)) === before &&
          fstatSync(fd).ctimeMs === original.ctimeMs,
        'file_changed',
      )
      checkUnchanged(temp, staged)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, path)
  } catch (error) {
    if (staged) removeOwned(temp, staged)
    throw error
  } finally {
    try {
      rmdirSync(folder)
    } catch {
      // Never remove foreign contents or report a completed rename as failed.
    }
  }
}
