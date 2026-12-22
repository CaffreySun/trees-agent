import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fchmodSync,
  fchownSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { requireThat } from '../core/ledger.ts'
import { maxFileBytes } from '../policy/files.ts'

const flags = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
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
function createFile(path: string, content: string, original?: Stats) {
  const fd = openSync(
    path,
    flags | constants.O_RDWR | constants.O_CREAT | constants.O_EXCL,
    original ? 0o600 : 0o666,
  )
  let created: Stats | undefined
  try {
    try {
      created = verify(fd, path, maxFileBytes)
      writeFileSync(fd, content, 'utf8')
      requireThat(bytes(fd, path, maxFileBytes).equals(Buffer.from(content)), 'file_changed')
      if (original && process.platform !== 'win32') {
        if (original.uid !== created.uid || original.gid !== created.gid)
          fchownSync(fd, original.uid, original.gid)
        fchmodSync(fd, original.mode & 0o777)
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
  // Stage a complete replacement in the same directory. The original must
  // still be writable and match the branch's read immediately before rename.
  const temp = join(dirname(path), '.trees-' + randomUUID() + '.tmp')
  const fd = openSync(path, flags | constants.O_RDWR)
  let staged: Stats | undefined
  try {
    try {
      const original = verify(fd, path, maxFileBytes)
      staged = createFile(temp, content, original)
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
  }
}
