import { createHash } from 'node:crypto'
import { mkdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { maxAttachmentBytes } from '../core/attachments.ts'
import type { Attachment, AttachmentKind } from '../core/index.ts'
import { id as newId, requireThat, TreesError } from '../core/ledger.ts'
import { translate } from '../i18n/index.ts'
import type { Locale } from '../i18n/types.ts'
import { readRegular } from './regular-file.ts'

export { maxAttachmentBytes, maxAttachments } from '../core/attachments.ts'

const maxPromptChars = 200_000
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const textName =
  /\.(?:txt|md|markdown|csv|tsv|json|jsonl|log|ya?ml|xml|html?|css|js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|swift|sh|zsh|bash|sql|ini|toml|conf|cfg)$/i

export interface AttachmentMeta extends Attachment {
  sha256: string
  created: number
}
export interface AttachmentContent {
  info: Attachment
  data: Buffer
}
export interface PromptAttachment {
  name: string
  mime: string
  kind: AttachmentKind
  size: number
  base64?: string
  text?: string
  truncated?: boolean
}
function text(value: unknown, fallback: string) {
  return typeof value === 'string' ? value : fallback
}
export function cleanName(value: unknown, locale: Locale = 'zh-CN') {
  const raw = text(value, '')
  const base = raw.split(/[\\/]/).pop() ?? ''
  const cleaned = Array.from(base)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0
      return code >= 32 && code !== 127 && code !== 0x2028 && code !== 0x2029
    })
    .join('')
    .trim()
    .slice(0, 240)
  return cleaned || translate(locale, 'server.attachment.default')
}
function cleanMime(value: unknown) {
  const raw = text(value, '').trim().toLowerCase()
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(raw) && raw.length <= 128
    ? raw
    : 'application/octet-stream'
}
function imageMime(data: Buffer) {
  const png =
    data.length >= 8 &&
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  if (png) return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.length >= 6) {
    const head = data.subarray(0, 6).toString('latin1')
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('latin1') === 'RIFF' &&
    data.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp'
  // A declared image without a recognizable signature is treated as binary so a
  // provider is not asked to decode arbitrary bytes as an image.
  return undefined
}
function decodeText(data: Buffer) {
  if (data.includes(0)) return undefined
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return undefined
  }
}
const binaryName =
  /\.(?:zip|pdf|docx?|xlsx?|pptx?|bin|exe|dmg|tar|gz|7z|rar|mp[34]|mov|wav|woff2?|ttf|otf)$/i
function classify(name: string, mime: string, data: Buffer) {
  const image = imageMime(data)
  if (image) return { kind: 'image' as const, mime: image }
  const declared = mime.toLowerCase()
  const knownText =
    declared.startsWith('text/') ||
    /^application\/(?:json|xml|javascript|x-yaml|yaml|sql)/.test(declared) ||
    textName.test(name)
  const knownBinary =
    /^(?:image|audio|video)\//.test(declared) ||
    /^application\/(?:zip|pdf|gzip|x-tar|msword|vnd\.)/.test(declared) ||
    binaryName.test(name)
  const decoded = decodeText(data)
  if ((knownText && decoded !== undefined) || (decoded !== undefined && !knownBinary))
    return { kind: 'text' as const, mime }
  return {
    kind: 'binary' as const,
    mime: knownText ? 'application/octet-stream' : mime,
  }
}

export function attachmentStore(data: string, workspace: string, checkData: () => void) {
  const rawFolder = join(data, 'attachments', workspace)
  let identity: { dev: bigint; ino: bigint } | undefined
  function directory() {
    checkData()
    mkdirSync(rawFolder, { recursive: true, mode: 0o700 })
    const folder = realpathSync.native(rawFolder)
    const info = statSync(folder, { bigint: true })
    identity ??= { dev: info.dev, ino: info.ino }
    requireThat(
      info.isDirectory() &&
        info.dev === identity.dev &&
        info.ino === identity.ino &&
        (process.platform === 'win32' ||
          ((info.mode & 0o022n) === 0n && info.uid === BigInt(process.getuid?.() ?? -1))),
      'unsafe_data_directory',
    )
    return folder
  }
  function metaPath(folder: string, id: string) {
    requireThat(typeof id === 'string' && uuid.test(id), 'missing_attachment')
    return { meta: join(folder, id + '.json'), bin: join(folder, id + '.bin') }
  }
  function readMeta(meta: string, id: string): AttachmentMeta {
    try {
      const raw = JSON.parse(readRegular(meta, 64 * 1024).toString('utf8')) as Partial<AttachmentMeta>
      requireThat(
        raw &&
          typeof raw === 'object' &&
          raw.id === id &&
          typeof raw.name === 'string' &&
          raw.name.length > 0 &&
          typeof raw.mime === 'string' &&
          raw.mime.length > 0 &&
          Number.isSafeInteger(raw.size) &&
          (raw.size ?? -1) >= 0 &&
          (raw.size ?? 0) <= maxAttachmentBytes &&
          ['image', 'text', 'binary'].includes(String(raw.kind)) &&
          typeof raw.sha256 === 'string' &&
          /^[0-9a-f]{64}$/.test(raw.sha256) &&
          Number.isFinite(raw.created),
        'corrupt_attachment',
      )
      return raw as AttachmentMeta
    } catch (error) {
      if (error instanceof TreesError) throw error
      throw new TreesError('missing_attachment')
    }
  }
  function info(id: string) {
    const folder = directory()
    const meta = readMeta(metaPath(folder, id).meta, id)
    return {
      id: meta.id,
      name: meta.name,
      mime: meta.mime,
      size: meta.size,
      kind: meta.kind,
    } satisfies Attachment
  }
  function content(id: string): AttachmentContent {
    const folder = directory()
    const paths = metaPath(folder, id)
    const meta = readMeta(paths.meta, id)
    const data = readRegular(paths.bin, maxAttachmentBytes)
    requireThat(
      data.length === meta.size && createHash('sha256').update(data).digest('hex') === meta.sha256,
      'corrupt_attachment',
    )
    return {
      info: { id: meta.id, name: meta.name, mime: meta.mime, size: meta.size, kind: meta.kind },
      data,
    }
  }
  function create(input: { name?: unknown; mime?: unknown; data?: unknown }, locale: Locale = 'zh-CN') {
    const folder = directory()
    requireThat(input && Buffer.isBuffer(input.data), 'invalid_attachment')
    const data = input.data
    requireThat(data.length <= maxAttachmentBytes, 'attachment_too_large')
    const name = cleanName(input.name, locale)
    const declared = cleanMime(input.mime)
    const classified = classify(name, declared, data)
    const id = newId()
    const meta: AttachmentMeta = {
      id,
      name,
      mime: classified.mime,
      size: data.length,
      kind: classified.kind,
      sha256: createHash('sha256').update(data).digest('hex'),
      created: Date.now(),
    }
    const paths = metaPath(folder, id)
    writeFileSync(paths.bin, data, { flag: 'wx', mode: 0o600 })
    try {
      writeFileSync(paths.meta, JSON.stringify(meta), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      try {
        unlinkSync(paths.bin)
      } catch {}
      throw error
    }
    return {
      id: meta.id,
      name: meta.name,
      mime: meta.mime,
      size: meta.size,
      kind: meta.kind,
    } satisfies Attachment
  }
  function prompt(id: string): PromptAttachment | undefined {
    try {
      const { info, data } = content(id)
      if (info.kind === 'image') return { ...info, base64: data.toString('base64') }
      if (info.kind === 'text') {
        const decoded = decodeText(data)
        if (decoded === undefined) return { ...info, kind: 'binary' }
        const truncated = decoded.length > maxPromptChars
        return {
          ...info,
          text: truncated ? decoded.slice(0, maxPromptChars) : decoded,
          ...(truncated ? { truncated: true } : {}),
        }
      }
      return { ...info }
    } catch {
      return undefined
    }
  }
  return {
    folder: rawFolder,
    create,
    info,
    lookup: info,
    content,
    prompt,
  }
}
export type AttachmentStore = ReturnType<typeof attachmentStore>
