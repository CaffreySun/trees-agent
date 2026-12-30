import { requireThat } from '../core/ledger.ts'
import type { ToolOutput } from '../core/runtime-tool.ts'
import { uniqueEdits } from '../policy/files.ts'

const lineLimit = 2000
const byteLimit = 50 * 1024

// A final newline terminates the last line, without starting an empty page.
function continuation(text: string, end: number, next: number) {
  if (end < 0 || end + 1 >= text.length) return ''
  let total = next
  for (let i = text.indexOf('\n', end + 1); i >= 0 && i + 1 < text.length; i = text.indexOf('\n', i + 1))
    total++
  return ' Next line is ' + next + ' of ' + total + '. Use offset=' + next + ' to continue.'
}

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
      const next = continuation(text, newline, offset + 1)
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
    if (newline + 1 === text.length) {
      if (bytes < byteLimit) end++
      break
    }
  }
  const next = offset + lines
  const more = continuation(text, end, next)
  const note = more ? '\n\n[Showing lines ' + offset + '-' + (next - 1) + '.' + more + ']' : ''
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
