import {
  Download,
  FileText,
  Image as ImageIcon,
  LoaderCircle,
  Paperclip,
  RotateCcw,
  X,
} from 'lucide-react'
import { type ClipboardEvent, type DragEvent, useEffect, useReducer, useRef, useState } from 'react'
import { maxAttachments } from '../core/attachments.ts'
import type { Attachment, AttachmentKind, Input } from '../core/index.ts'
import { attachmentBlob, describe, uploadAttachment } from './client.ts'
import { useT } from './i18n.tsx'
import { t } from './locale.ts'
import {
  type AttachmentChange,
  type AttachmentFields,
  failedFiles,
  type LocalFile,
  type LocalTarget,
  orderedAttachments,
  outgoing,
  updateAttachments,
} from './state/input.ts'
import type { Space } from './types.ts'
import { Icon, Modal, TextArea, useDialogs, useSite } from './ui.tsx'

export function messageSize({ text, attachments }: Input) {
  const chars = t('composer.chars', { count: Array.from(text).length })
  if (!attachments?.length) return chars
  const files = t('composer.attachments.count', { count: attachments.length })
  return text.trim() ? chars + ' · ' + files : files
}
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
// to the stored attachment does not flash a loading placeholder. Dialog drafts
// release their URLs on close. Persistent drafts keep them until tab unload.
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
function DownloadAttachment({ space, file }: { space: Space; file: Attachment }) {
  const tr = useT()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  async function download() {
    setBusy(true)
    fail('')
    try {
      const blob = await attachmentBlob(space, file.id)
      const link = document.createElement('a')
      link.download = file.name
      link.href = URL.createObjectURL(blob.slice(0, blob.size, 'application/octet-stream'))
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    } catch (error) {
      fail(describe(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Icon
        label={tr('composer.attachments.download', { name: file.name })}
        onClick={download}
        disabled={busy}
      >
        {busy ? <LoaderCircle className="spin" /> : <Download />}
      </Icon>
      {error && (
        <small role="alert" className="negative">
          {error}
        </small>
      )}
    </>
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
            {onRemoveAttachment ? (
              <Icon
                label={tr('composer.attachments.remove', { name: attachment.name })}
                onClick={() => onRemoveAttachment(attachment.id)}
              >
                <X />
              </Icon>
            ) : (
              <DownloadAttachment space={space ?? active} file={attachment} />
            )}
          </li>
        )
      })}
    </ul>
  )
}
export function useAttachmentInput(space: Space, current: AttachmentFields, branch?: string) {
  const { dispatch, notify } = useSite()
  const target: LocalTarget = branch ? { branch } : { workspace: space.id }
  return useFiles(space, current, (change) => dispatch({ ...change, target }), notify)
}

function useFiles(
  space: Space,
  current: AttachmentFields,
  dispatch: (change: AttachmentChange) => void,
  notify: (message: string) => void,
  temporary?: Map<string, string>,
) {
  const tr = useT()
  const [dragging, setDragging] = useState(false)
  const existing = (current.files?.length ?? 0) + (current.attachments?.length ?? 0)
  async function send(local: LocalFile) {
    try {
      const attachment = await uploadAttachment(space, local.file)
      if (local.preview && (!temporary || temporary.has(local.preview))) {
        const key = space.id + '/' + attachment.id
        localPreviews.set(key, local.preview)
        temporary?.set(local.preview, key)
      }
      dispatch({ type: 'uploaded', key: local.key, attachment })
    } catch (error) {
      dispatch({ type: 'upload-failed', key: local.key, error: describe(error) })
    }
  }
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
    dispatch({ type: 'attach', files: local })
    for (const item of local) {
      if (item.preview) temporary?.set(item.preview, '')
      void send(item)
    }
  }
  function retry(key: string) {
    const file = current.files?.find((x) => x.key === key)
    if (!file) return
    dispatch({ type: 'upload-retry', key })
    void send({ ...file, status: 'uploading', error: undefined })
  }
  function remove(key: string) {
    const file = current.files?.find((x) => x.key === key)
    if (file?.preview) {
      temporary?.delete(file.preview)
      URL.revokeObjectURL(file.preview)
    }
    dispatch({ type: 'remove-file', key })
  }
  function removeAttachment(id: string) {
    dispatch({ type: 'remove-attachment', id })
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

// A branch dialog owns its draft. Closing it also discards late upload results,
// without writing to the composer or the workspace's first-message draft.
export function useDialogMessage(space: Space, initial = '') {
  const [text, setText] = useState(initial)
  const [fields, dispatch] = useReducer(updateAttachments<AttachmentFields>, {})
  const [warning, warn] = useState('')
  const [previews] = useState(() => new Map<string, string>())
  useEffect(
    () => () => {
      for (const [url, key] of previews) {
        if (key) localPreviews.delete(key)
        URL.revokeObjectURL(url)
      }
      previews.clear()
    },
    [previews],
  )
  const attach = useFiles(
    space,
    fields,
    (change) => {
      if (change.type === 'remove-file' || change.type === 'remove-attachment') warn('')
      dispatch(change)
    },
    warn,
    previews,
  )
  return {
    input: outgoing({ text, ...fields }),
    blocked: !!fields.files?.length,
    fields,
    setText,
    attach,
    warning,
  }
}

export function MessageField({
  draft,
  label,
  placeholder,
}: {
  draft: ReturnType<typeof useDialogMessage>
  label: string
  placeholder: string
}) {
  const tr = useT()
  const picker = useRef<HTMLInputElement>(null)
  const { attach, fields, input, setText, warning } = draft
  return (
    <div className={'field attachment-field' + (attach.dragging ? ' dragging' : '')} {...attach.pass}>
      <TextArea label={label} value={input.text} set={setText} placeholder={placeholder} />
      <div className="row wrap">
        <input
          hidden
          type="file"
          multiple
          ref={picker}
          onChange={(e) => {
            attach.add(e.currentTarget.files)
            e.currentTarget.value = ''
          }}
        />
        <button type="button" className="secondary" onClick={() => picker.current?.click()}>
          <Paperclip />
          {tr('composer.attachments.add')}
        </button>
        <small>{tr(attach.dragging ? 'composer.drop' : 'composer.attachments.hint')}</small>
      </div>
      {warning && <small role="alert">{warning}</small>}
      <AttachmentItems
        {...fields}
        onRetry={attach.retry}
        onRemove={attach.remove}
        onRemoveAttachment={attach.removeAttachment}
      />
      {failedFiles(fields) && (
        <small role="alert" className="negative">
          {tr('error.attachment_failed')}
        </small>
      )}
    </div>
  )
}
