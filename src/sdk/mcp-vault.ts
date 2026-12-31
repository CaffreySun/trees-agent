import { createCipheriv, createDecipheriv, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fingerprint, requireThat, TreesError } from '../core/ledger.ts'
import type { OAuthGrant } from './mcp-oauth.ts'
import type { McpBinding } from './mcp-runtime.ts'
import { readRegular, replacePrivateFile } from './regular-file.ts'

const unavailable = 'mcp_storage_unavailable'
const locked = 'mcp_locked'
const maxBytes = 1024 * 1024
const kinds = ['fields', 'oauth'] as const
type Records = {
  fields: { token?: string; secrets?: Record<string, string> }
  oauth: OAuthGrant
}
type Kind = keyof Records
type Snapshot = Partial<Record<Kind, string>>
export type Vault = { key: Buffer; salt: string; snapshot: Snapshot; records: Partial<Records> }

export function bindingKey(identity: string, target: McpBinding) {
  return fingerprint(['mcp-v1', identity, target.id, target.config])
}

let deriving = 0
async function derive(password: string, salt: string) {
  requireThat(password.trim() && password.isWellFormed() && password.length <= 1024, locked)
  // Bound memory consumption even if several windows request unlock together.
  requireThat(deriving < 2, 'mcp_busy')
  deriving++
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(
        password,
        Buffer.from(salt, 'base64url'),
        32,
        { N: 2 ** 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
        (error, key) => {
          if (error) reject(new TreesError(unavailable))
          else resolve(key)
        },
      )
    })
  } finally {
    deriving--
  }
}

function storage<T>(operation: () => T) {
  try {
    return operation()
  } catch (error) {
    if (error instanceof TreesError && error.code === locked) throw error
    throw new TreesError(unavailable)
  }
}

function directory(data: string, create = false) {
  const path = join(data, 'mcp-credentials')
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) {
    if (!create) return
    mkdirSync(path, { mode: 0o700 })
  }
  const folder = realpathSync.native(path)
  const info = statSync(folder)
  requireThat(
    info.isDirectory() &&
      (process.platform === 'win32' || ((info.mode & 0o022) === 0 && info.uid === process.getuid?.())),
    unavailable,
  )
  return folder
}
const prefix = (target: McpBinding) => fingerprint(['mcp-definition-v1', target.id, target.config]) + '-'

function erase(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return
  requireThat(info.isFile() && info.nlink === 1 && realpathSync(path) === path, unavailable)
  unlinkSync(path)
}

// Called only after retiring a global definition. Closed projects have no
// live store, so the on-disk prefix must be independent of project identity.
export function eraseDefinition(data: string, target: McpBinding, verify: () => void) {
  verify()
  const folder = storage(() => directory(data))
  if (!folder) return
  const identity = storage(() => {
    const info = statSync(folder, { bigint: true })
    return { dev: info.dev, ino: info.ino }
  })
  const start = prefix(target)
  for (const name of storage(() => readdirSync(folder))) {
    if (!name.startsWith(start) || !/^[a-f0-9]{64}-(fields|oauth)\.enc$/.test(name.slice(start.length)))
      continue
    verify()
    storage(() => {
      requireThat(directory(data) === folder, unavailable)
      const info = statSync(folder, { bigint: true })
      requireThat(
        info.isDirectory() && info.dev === identity.dev && info.ino === identity.ino,
        unavailable,
      )
      erase(join(folder, name))
    })
  }
}

// One salt per binding. Separate authenticated records let logout erase OAuth
// while the user-entered fields stay locked. Never persist a decryption key.
export function credentialFiles(data: string, target: McpBinding, binding: string, verify: () => void) {
  const start = prefix(target)
  const filename = (kind: Kind) => start + binding + '-' + kind + '.enc'
  const aad = (kind: Kind) => Buffer.from('trees-mcp-v1/' + binding + '/' + kind)
  let root: { folder: string; dev: bigint; ino: bigint } | undefined
  const locate = (create = false) => {
    const folder = directory(data, create)
    if (folder === undefined) return undefined
    const info = statSync(folder, { bigint: true })
    root ??= { folder, dev: info.dev, ino: info.ino }
    requireThat(
      info.isDirectory() && folder === root.folder && info.dev === root.dev && info.ino === root.ino,
      unavailable,
    )
    return folder
  }
  const has = (kind: Kind) =>
    storage(() => {
      const folder = locate()
      return folder !== undefined && !!lstatSync(join(folder, filename(kind)), { throwIfNoEntry: false })
    })
  const read = (kind: Kind) =>
    storage(() => {
      const folder = locate()
      if (folder === undefined) return undefined
      const path = join(folder, filename(kind))
      return lstatSync(path, { throwIfNoEntry: false })
        ? readRegular(path, maxBytes).toString('utf8')
        : undefined
    })
  function unchanged(snapshot: Snapshot) {
    verify()
    for (const kind of kinds) requireThat(snapshot[kind] === read(kind), locked)
  }
  function decrypt(kind: Kind, record: string, key: Buffer, salt: string) {
    const [version, stored, iv, tag, ciphertext, ...extra] = record.trimEnd().split('.')
    requireThat(
      version === '1' &&
        stored === salt &&
        !extra.length &&
        ciphertext &&
        /^[\w-]{16}$/.test(iv) &&
        /^[\w-]{22}$/.test(tag),
      unavailable,
    )
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), {
      authTagLength: 16,
    })
    decipher.setAAD(aad(kind))
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    const bytes = decipher.update(ciphertext, 'base64url')
    try {
      return JSON.parse(Buffer.concat([bytes, decipher.final()]).toString('utf8'))
    } catch {
      throw new TreesError(locked)
    } finally {
      bytes.fill(0)
    }
  }
  return {
    remembered: () => kinds.some(has),
    unchanged,
    async open(password: string, check: () => void, previous?: Vault): Promise<Vault> {
      verify()
      const snapshot = { fields: read('fields'), oauth: read('oauth') }
      const stored = snapshot.fields ?? snapshot.oauth
      const salt = stored === undefined ? randomBytes(16).toString('base64url') : stored.split('.')[1]
      requireThat(/^[\w-]{22}$/.test(salt), unavailable)
      const key = await derive(password, salt)
      try {
        check()
        unchanged(snapshot)
        if (previous) {
          unchanged(previous.snapshot)
          requireThat(timingSafeEqual(previous.key, key), locked)
          key.fill(0)
          return previous
        }
        const records: Partial<Records> = {}
        for (const kind of kinds) {
          const record = snapshot[kind]
          if (record !== undefined) records[kind] = storage(() => decrypt(kind, record, key, salt))
        }
        return { key, salt, snapshot, records }
      } catch (error) {
        key.fill(0)
        throw error
      }
    },
    save<K extends Kind>(vault: Vault, kind: K, value: Records[K]) {
      const { salt, key, snapshot } = vault
      unchanged(snapshot)
      const text = storage(() => {
        const iv = randomBytes(12)
        const cipher = createCipheriv('aes-256-gcm', key, iv)
        cipher.setAAD(aad(kind))
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
        return [
          '1',
          salt,
          iv.toString('base64url'),
          cipher.getAuthTag().toString('base64url'),
          encrypted.toString('base64url'),
        ].join('.')
      })
      requireThat(text.length + 1 <= maxBytes, unavailable)
      storage(() => {
        const folder = locate(true)
        requireThat(folder, unavailable)
        replacePrivateFile(join(folder, filename(kind)), text, () => unchanged(snapshot))
      })
      snapshot[kind] = text + '\n'
      vault.records[kind] = value
    },
    remove(kind: Kind) {
      verify()
      if (has(kind))
        storage(() => {
          const folder = locate()
          requireThat(folder, unavailable)
          erase(join(folder, filename(kind)))
        })
    },
  }
}
