import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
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
export function writeRegular(path: string, content: string, before: string | null) {
  const access =
    before === null ? constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL : constants.O_RDWR
  const fd = openSync(path, flags | access)
  try {
    if (before !== null) requireThat(digest(bytes(fd, path, maxFileBytes)) === before, 'file_changed')
    verify(fd, path, maxFileBytes)
    // Positional reads do not advance the descriptor. Replace at offset zero
    // and remove any old suffix only after the new content has been written.
    writeFileSync(fd, content, 'utf8')
    ftruncateSync(fd, Buffer.byteLength(content))
  } finally {
    closeSync(fd)
  }
}
