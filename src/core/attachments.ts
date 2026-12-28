import type { Attachment } from './types.ts'

export const maxAttachmentBytes = 16 * 1024 * 1024
export const maxAttachments = 20

export function validAttachments(value: unknown): value is Attachment[] | undefined {
  if (value === undefined) return true
  if (!Array.isArray(value) || value.length > maxAttachments) return false
  const seen = new Set<string>()
  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      item.id.length > 128 ||
      seen.has(item.id) ||
      typeof item.name !== 'string' ||
      !item.name.length ||
      item.name.length > 300 ||
      typeof item.mime !== 'string' ||
      !item.mime.length ||
      item.mime.length > 128 ||
      !Number.isSafeInteger(item.size) ||
      item.size < 0 ||
      item.size > maxAttachmentBytes ||
      !['image', 'text', 'binary'].includes(item.kind)
    )
      return false
    seen.add(item.id)
  }
  return true
}

export function sameAttachments(a: Attachment[] = [], b: Attachment[] = []) {
  return (
    a.length === b.length &&
    a.every(
      (item, i) =>
        item.id === b[i].id &&
        item.name === b[i].name &&
        item.mime === b[i].mime &&
        item.size === b[i].size &&
        item.kind === b[i].kind,
    )
  )
}
