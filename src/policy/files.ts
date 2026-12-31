import { requireThat } from '../core/ledger.ts'

// Upper bound for files written or edited by the file tools. Reads use the
// requested range instead of rejecting a larger file as a whole.
export const maxFileBytes = 16 * 1024 * 1024

export function checkRevision(file: {
  source: string | undefined
  before: string | null
  current: string | null
  path: string
}) {
  requireThat(
    file.before === (file.source ?? null) && file.current === file.before,
    'file_changed',
    file.path,
  )
}

export function uniqueEdits(text: string, edits: readonly { oldText: string }[] | undefined) {
  requireThat(
    edits?.length &&
      edits.every(({ oldText }) => {
        const start = text.indexOf(oldText)
        return !!oldText && start !== -1 && start === text.lastIndexOf(oldText)
      }),
    'non_unique_match',
  )
}
