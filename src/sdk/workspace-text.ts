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

export interface PageReader {
  push(text: string): void
  end(): ToolOutput
}

// Incremental equivalent of readPage for files that should not be loaded at
// once. Memory stays bounded by the page being returned plus line counters.
export function pageReader(offset: unknown = 1, limit: unknown = Number.MAX_SAFE_INTEGER): PageReader {
  requireThat(typeof offset === 'number' && Number.isSafeInteger(offset) && offset > 0, 'invalid_offset')
  requireThat(typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0, 'invalid_limit')
  const firstLine = offset
  const lineCount = limit
  const maxLines = Math.min(lineCount, lineLimit)
  let skip = firstLine - 1
  let totalChars = 0
  let newlines = 0
  let lastChar: string | undefined
  let bytes = 0
  let lines = 0
  const out: string[] = []
  let line = ''
  let lineBytes = 0
  let lineOverflow = false
  let lineTouched = false
  let pendingEnd: number | undefined
  let omitted = false
  let omittedNewline = false
  let omittedEnd: number | undefined
  let moreNext: number | undefined
  let done = false

  function push(chunk: string) {
    if (!chunk) return
    const base = totalChars
    for (let i = chunk.indexOf('\n'); i >= 0; i = chunk.indexOf('\n', i + 1)) newlines++
    totalChars += chunk.length
    lastChar = chunk[chunk.length - 1]
    if (done) return
    let pos = 0
    while (pos < chunk.length && !done) {
      if (skip > 0) {
        const newline = chunk.indexOf('\n', pos)
        if (newline < 0) {
          pos = chunk.length
          break
        }
        skip--
        pos = newline + 1
        continue
      }
      if (pendingEnd !== undefined) pendingEnd = undefined
      const newline = chunk.indexOf('\n', pos)
      const end = newline < 0 ? chunk.length : newline
      const piece = chunk.slice(pos, end)
      if (piece) lineTouched = true
      if (!lineOverflow && piece) {
        const pieceBytes = Buffer.byteLength(piece)
        const allowance = byteLimit - bytes - (lines > 0 ? 1 : 0)
        if (lineBytes + pieceBytes > allowance) {
          lineOverflow = true
          line = ''
        } else {
          lineBytes += pieceBytes
          line += piece
        }
      }
      if (newline < 0) {
        pos = chunk.length
        break
      }
      if (!lineOverflow) {
        const size = (lines > 0 ? 1 : 0) + lineBytes
        if (bytes + size > byteLimit) lineOverflow = true
      }
      const absAfter = base + newline + 1
      if (lineOverflow) {
        if (lines === 0) {
          omitted = true
          omittedNewline = true
          omittedEnd = absAfter
        } else moreNext = firstLine + lines
        done = true
        break
      }
      bytes += (lines > 0 ? 1 : 0) + lineBytes
      lines++
      out.push(line)
      line = ''
      lineBytes = 0
      lineTouched = false
      pendingEnd = absAfter
      pos = newline + 1
      if (lines >= maxLines) {
        done = true
        break
      }
    }
  }

  function end(): ToolOutput {
    requireThat(skip === 0, 'invalid_offset', 'Offset exceeds the last line (' + (newlines + 1) + ')')
    if (pendingEnd !== undefined) {
      if (totalChars > pendingEnd) {
        if (lines >= maxLines) moreNext = firstLine + lines
      } else if (bytes < byteLimit && out.length > 0) {
        out[out.length - 1] += '\n'
      }
      pendingEnd = undefined
    } else if (!done && lineTouched) {
      if (!lineOverflow) {
        const size = (lines > 0 ? 1 : 0) + lineBytes
        if (bytes + size > byteLimit) lineOverflow = true
      }
      if (lineOverflow) {
        if (lines === 0) omitted = true
        else moreNext = firstLine + lines
      } else {
        bytes += (lines > 0 ? 1 : 0) + lineBytes
        lines++
        out.push(line)
      }
    }
    const lineTotal = newlines + (totalChars > 0 && lastChar !== '\n' ? 1 : 0)
    if (omitted) {
      const next = firstLine + 1
      const more =
        omittedNewline && omittedEnd !== undefined && totalChars > omittedEnd
          ? ' Next line is ' + next + ' of ' + lineTotal + '. Use offset=' + next + ' to continue.'
          : ''
      return {
        content: [
          { type: 'text', text: '[Line ' + firstLine + ' exceeds 50 KiB and is omitted.' + more + ']' },
        ],
        details: { truncated: true },
      }
    }
    const next = firstLine + lines
    const more =
      moreNext === undefined
        ? ''
        : ' Next line is ' + moreNext + ' of ' + lineTotal + '. Use offset=' + moreNext + ' to continue.'
    const note = more ? '\n\n[Showing lines ' + firstLine + '-' + (next - 1) + '.' + more + ']' : ''
    return {
      content: [{ type: 'text', text: out.join('\n') + note }],
      details: more && lines < lineCount ? { truncated: true } : {},
    }
  }

  return { push, end }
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
