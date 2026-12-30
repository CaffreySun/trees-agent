import { requireThat } from '../core/ledger.ts'
import type { ToolOutput } from '../core/runtime-tool.ts'
import { uniqueEdits } from '../policy/files.ts'

const lineLimit = 2000
const byteLimit = 50 * 1024

// Keep only the selected range in memory, even for a file with millions of short lines.
export function readPage(
  text: string,
  offset: unknown = 1,
  limit: unknown = Number.MAX_SAFE_INTEGER,
): ToolOutput {
  requireThat(typeof offset === 'number' && Number.isSafeInteger(offset) && offset > 0, 'invalid_offset')
  requireThat(typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0, 'invalid_limit')
  let start = 0
  for (let line = 1; line < offset; line++) {
    const newline = text.indexOf('\n', start)
    requireThat(newline >= 0, 'invalid_offset', 'Offset exceeds the last line (' + line + ')')
    start = newline + 1
  }
  let end = start
  let bytes = 0
  let lines = 0
  while (lines < Math.min(limit, lineLimit)) {
    const from = lines ? end + 1 : start
    const newline = text.indexOf('\n', from)
    const to = newline < 0 ? text.length : newline
    const size = Buffer.byteLength(text.slice(end, to))
    if (bytes + size > byteLimit) {
      if (lines) break
      const next = newline < 0 ? '' : ' The next line starts at offset=' + (offset + 1) + '.'
      return {
        content: [
          { type: 'text', text: '[Line ' + offset + ' exceeds 50 KiB and is omitted.' + next + ']' },
        ],
        details: { truncated: true },
      }
    }
    lines++
    bytes += size
    end = to
    if (newline < 0) break
  }
  const more = end < text.length
  const next = offset + lines
  const note = more
    ? '\n\n[Showing lines ' + offset + '-' + (next - 1) + '. Use offset=' + next + ' to continue.]'
    : ''
  return {
    content: [{ type: 'text', text: text.slice(start, end) + note }],
    details: more && lines < limit ? { truncated: true } : {},
  }
}

export function applyEdits(text: string, edits: unknown) {
  requireThat(
    Array.isArray(edits) &&
      edits.every((edit) => typeof edit?.oldText === 'string' && typeof edit.newText === 'string'),
    'invalid_request',
  )
  const bom = text.startsWith('\ufeff') ? '\ufeff' : ''
  const original = text.slice(bom.length)
  uniqueEdits(original, edits)
  // Match every edit against the same original. An earlier replacement must
  // neither create a new match nor move the position of a later one.
  const ranges = edits
    .map(({ oldText, newText }) => {
      const start = original.indexOf(oldText)
      return { start, end: start + oldText.length, newText }
    })
    .sort((a, b) => a.start - b.start)
  const newline = original.match(/\r?\n/)?.[0] ?? '\n'
  const pieces = [bom]
  let cursor = 0
  for (const range of ranges) {
    requireThat(range.start >= cursor, 'overlapping_edits', 'Read the file and select disjoint regions')
    pieces.push(original.slice(cursor, range.start), range.newText.replace(/\r?\n/g, newline))
    cursor = range.end
  }
  pieces.push(original.slice(cursor))
  const result = pieces.join('')
  requireThat(result !== text, 'unchanged_edit')
  return result
}
