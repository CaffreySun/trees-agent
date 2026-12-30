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
import { id, requireThat } from '../core/ledger.ts'
import { maxFileBytes } from '../policy/files.ts'

const flags = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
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
  try {
    check()
    renameSync(temp, path)
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}

export const digest = (content: Buffer | string) => createHash('sha256').update(content).digest('hex')

// Callers pass canonical paths. Validate the opened file as well as the path,
// without truncating it on open. Bound reads even if the file grows afterwards.
function verify(fd: number, path: string, limit: number) {
  const file = fstatSync(fd)
  const named = lstatSync(path)
  requireThat(file.isFile() && file.size <= limit, 'unsupported_file')
  requireThat(file.nlink === 1, 'linked_file')
  requireThat(
    file.dev === named.dev && file.ino === named.ino && realpathSync(path) === path,
    'file_changed',
  )
  return file
}
function bytes(fd: number, path: string, limit: number) {
  const file = verify(fd, path, limit)
  const contents = Buffer.alloc(file.size)
  let offset = 0
  while (offset < contents.length) {
    const size = readSync(fd, contents, offset, contents.length - offset, offset)
    requireThat(size, 'file_changed')
    offset += size
  }
  const after = verify(fd, path, limit)
  requireThat(after.size === file.size && after.ctimeMs === file.ctimeMs, 'file_changed')
  return contents
}
export function readRegular(path: string, limit = maxFileBytes) {
  requireThat(lstatSync(path).isFile(), 'unsupported_file')
  const fd = openSync(path, flags | constants.O_RDONLY)
  try {
    return bytes(fd, path, limit)
  } finally {
    closeSync(fd)
  }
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
      const original = verify(fd, path, maxFileBytes)
      staged = createFile(temp, content, { fd, stat: original })
      requireThat(
        digest(bytes(fd, path, maxFileBytes)) === before && fstatSync(fd).ctimeMs === original.ctimeMs,
        'file_changed',
      )
      const named = lstatSync(temp)
      requireThat(
        named.dev === staged.dev &&
          named.ino === staged.ino &&
          named.nlink === 1 &&
          named.ctimeMs === staged.ctimeMs,
        'file_changed',
      )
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
