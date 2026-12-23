import { FileText, Image as ImageIcon, LoaderCircle, RotateCcw, X } from 'lucide-react'
import { type ClipboardEvent, type DragEvent, useEffect, useMemo, useState } from 'react'
import type { Attachment, AttachmentKind } from '../core/index.ts'
import { attachmentBlob, describe, uploadAttachment } from './client.ts'
import { useT } from './i18n.tsx'
import { type LocalFile, type LocalTarget, orderedAttachments } from './state/input.ts'
import type { Space } from './types.ts'
import { Icon, Modal, useDialogs, useSite } from './ui.tsx'

export const maxAttachments = 20
export function formatSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}
const textName =
  /\.(?:txt|md|markdown|csv|tsv|json|jsonl|log|ya?ml|xml|html?|css|js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|swift|sh|zsh|bash|sql|ini|toml|conf|cfg)$/i
const imageName = /\.(?:png|jpe?g|gif|webp)$/i
function kindOf(name: string, mime: string): AttachmentKind {
  if (mime.startsWith('image/') || imageName.test(name)) return 'image'
  if (
    mime.startsWith('text/') ||
    /^application\/(?:json|xml|javascript)/.test(mime) ||
    textName.test(name)
  )
    return 'text'
  return 'binary'
}
function filesFrom(data: DataTransfer | null) {
  if (!data) return []
  const files = Array.from(data.files ?? [])
  if (files.length) return files
  const result: File[] = []
  for (const item of Array.from(data.items ?? []))
    if (item.kind === 'file') {
      const file = item.getAsFile()
      if (file) result.push(file)
    }
  return result
}
function hasFiles(data: DataTransfer | null) {
  return !!data && (Array.from(data.types ?? []).includes('Files') || (data.files?.length ?? 0) > 0)
}
function Preview({ src, name }: { src: string; name: string }) {
  return (
    <Modal title={name} wide>
      <img className="attachment-full" src={src} alt={name} />
    </Modal>
  )
}
// Keep the preview of a just-uploaded image so switching it from the local draft
// to the stored attachment does not flash a loading placeholder. The URL lives
// for this browser tab and is released when the page unloads.
const localPreviews = new Map<string, string>()
function usePreview() {
  const { open } = useDialogs()
  return (src: string, name: string) => open(<Preview src={src} name={name} />)
}
function RemoteImage({
  space,
  attachment,
  preview,
}: {
  space: Space
  attachment: Attachment
  preview: (src: string, name: string) => void
}) {
  const tr = useT()
  const cached = localPreviews.get(space.id + '/' + attachment.id)
  const [src, setSrc] = useState(cached ?? '')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (cached) return
    let alive = true
    let url = ''
    setSrc('')
    setFailed(false)
    attachmentBlob(space, attachment.id).then(
      (blob) => {
        if (!alive) return
        url = URL.createObjectURL(blob)
        setSrc(url)
      },
      () => {
        if (alive) setFailed(true)
      },
    )
    return () => {
      alive = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [space, attachment.id, cached])
  if (src)
    return (
      <button
        type="button"
        className="attachment-thumb"
        aria-label={tr('composer.attachments.viewOriginal', { name: attachment.name })}
        title={tr('composer.attachments.viewOriginal', { name: attachment.name })}
        onClick={() => preview(src, attachment.name)}
      >
        <img src={src} alt={attachment.name} />
      </button>
    )
  return (
    <span
      className={'attachment-thumb' + (failed ? ' failed' : '')}
      title={
        failed ? tr('composer.attachments.previewFailed') : tr('composer.attachments.previewLoading')
      }
    >
      {failed ? <ImageIcon /> : <LoaderCircle className="spin" />}
    </span>
  )
}
function LocalThumb({
  file,
  preview,
}: {
  file: LocalFile
  preview: (src: string, name: string) => void
}) {
  const tr = useT()
  if (file.kind === 'image' && file.preview)
    return (
      <button
        type="button"
        className="attachment-thumb"
        aria-label={tr('composer.attachments.viewOriginal', { name: file.name })}
        title={tr('composer.attachments.viewOriginal', { name: file.name })}
        onClick={() => file.preview && preview(file.preview, file.name)}
      >
        <img src={file.preview} alt={file.name} />
      </button>
    )
  return (
    <span className="attachment-thumb file" aria-hidden="true">
      {file.kind === 'image' ? <ImageIcon /> : <FileText />}
    </span>
  )
}
export function AttachmentItems({
  space,
  files,
  attachments,
  onRetry,
  onRemove,
  onRemoveAttachment,
  label,
}: {
  space?: Space
  files?: LocalFile[]
  attachments?: Attachment[]
  onRetry?: (key: string) => void
  onRemove?: (key: string) => void
  onRemoveAttachment?: (id: string) => void
  label?: string
}) {
  const tr = useT()
  const preview = usePreview()
  const { space: active } = useSite()
  if (!files?.length && !attachments?.length) return null
  const heading = label ?? tr('common.attachment.default')
  return (
    <ul className="attachments" aria-label={heading}>
      {orderedAttachments({ files, attachments }).map((item) => {
        if ('key' in item) {
          const file = item
          return (
            <li
              className={'attachment-item' + (file.status === 'failed' ? ' failed' : '')}
              key={file.key}
              data-status={file.status}
            >
              <LocalThumb file={file} preview={preview} />
              <span className="attachment-meta">
                <b className="cut" title={file.name}>
                  {file.name}
                </b>
                <small className={file.status === 'failed' ? 'negative' : 'muted'}>
                  {file.status === 'failed'
                    ? tr('composer.attachments.uploadFailed', {
                        error: file.error || tr('composer.attachments.retryHint'),
                      })
                    : tr('composer.attachments.uploading', { size: formatSize(file.size) })}
                </small>
              </span>
              {file.status === 'failed' && onRetry && (
                <Icon
                  label={tr('composer.attachments.retry', { name: file.name })}
                  onClick={() => onRetry(file.key)}
                >
                  <RotateCcw />
                </Icon>
              )}
              {onRemove && (
                <Icon
                  label={tr('composer.attachments.remove', { name: file.name })}
                  onClick={() => onRemove(file.key)}
                >
                  <X />
                </Icon>
              )}
            </li>
          )
        }
        const attachment = item
        return (
          <li className="attachment-item" key={attachment.id}>
            {attachment.kind === 'image' ? (
              <RemoteImage space={space ?? active} attachment={attachment} preview={preview} />
            ) : (
              <span className="attachment-thumb file" aria-hidden="true">
                <FileText />
              </span>
            )}
            <span className="attachment-meta">
              <b className="cut" title={attachment.name}>
                {attachment.name}
              </b>
              <small className="muted">{formatSize(attachment.size)}</small>
            </span>
            {onRemoveAttachment && (
              <Icon
                label={tr('composer.attachments.remove', { name: attachment.name })}
                onClick={() => onRemoveAttachment(attachment.id)}
              >
                <X />
              </Icon>
            )}
          </li>
        )
      })}
    </ul>
  )
}
export function useAttachmentInput(
  space: Space,
  current: { files?: LocalFile[]; attachments?: Attachment[] },
  branch?: string,
) {
  const tr = useT()
  const { dispatch, notify } = useSite()
  const target: LocalTarget = branch ? { branch } : { workspace: space.id }
  const [dragging, setDragging] = useState(false)
  const existing = (current.files?.length ?? 0) + (current.attachments?.length ?? 0)
  const send = useMemo(
    () => async (local: LocalFile) => {
      try {
        const attachment = await uploadAttachment(space, local.file)
        if (local.preview) localPreviews.set(space.id + '/' + attachment.id, local.preview)
        dispatch({ type: 'uploaded', target, key: local.key, attachment })
      } catch (error) {
        dispatch({
          type: 'upload-failed',
          target,
          key: local.key,
          error: describe(error),
        })
      }
    },
    [space, dispatch, target],
  )
  function add(input: FileList | File[] | null | undefined) {
    const list = Array.from(input ?? [])
    if (!list.length) return
    const room = Math.max(0, maxAttachments - existing)
    if (!room) {
      notify(tr('composer.attachments.limit', { count: maxAttachments }))
      return
    }
    if (list.length > room)
      notify(tr('composer.attachments.limitPartial', { max: maxAttachments, count: room }))
    const local = list.slice(0, room).map((file): LocalFile => {
      const mime = file.type || 'application/octet-stream'
      const fallback = tr('common.attachment.default')
      const kind = kindOf(file.name || fallback, mime)
      return {
        key: crypto.randomUUID(),
        name: file.name || fallback,
        size: file.size,
        mime,
        kind,
        file,
        ...(kind === 'image' ? { preview: URL.createObjectURL(file) } : {}),
        status: 'uploading',
      }
    })
    if (!local.length) return
    dispatch({ type: 'attach', target, files: local })
    for (const item of local) void send(item)
  }
  function retry(key: string) {
    const file = current.files?.find((x) => x.key === key)
    if (!file) return
    dispatch({ type: 'upload-retry', target, key })
    void send({ ...file, status: 'uploading', error: undefined })
  }
  function remove(key: string) {
    const file = current.files?.find((x) => x.key === key)
    if (file?.preview) URL.revokeObjectURL(file.preview)
    dispatch({ type: 'remove-file', target, key })
  }
  function removeAttachment(id: string) {
    dispatch({ type: 'remove-attachment', target, id })
  }
  function onPaste(e: ClipboardEvent<HTMLElement>) {
    const files = filesFrom(e.clipboardData)
    if (!files.length) return
    e.preventDefault()
    add(files)
  }
  function onDragOver(e: DragEvent<HTMLElement>) {
    if (!hasFiles(e.dataTransfer)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setDragging(true)
  }
  function onDragLeave(e: DragEvent<HTMLElement>) {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragging(false)
  }
  function onDrop(e: DragEvent<HTMLElement>) {
    if (!hasFiles(e.dataTransfer)) return
    e.preventDefault()
    setDragging(false)
    add(filesFrom(e.dataTransfer))
  }
  return {
    add,
    retry,
    remove,
    removeAttachment,
    dragging,
    pass: { onPaste, onDragOver, onDragLeave, onDrop },
  }
}
