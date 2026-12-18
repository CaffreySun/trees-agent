import { createHash } from 'node:crypto'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import type { Line, Turn } from '../core/index.ts'
import type { ChatModel } from './transcript.ts'

type Blocks = AssistantMessage['content']
type Entry = { branch: string; scope: string; content: Blocks; bytes: number }
// Keep provider-only blocks out of the tree, events, summaries and persistent storage.
// A live tool round can replay its original blocks to exactly the same connection.
export function continuation() {
  const cache = new Map<string, Entry>()
  let bytes = 0
  function forget(id: string) {
    bytes -= cache.get(id)?.bytes ?? 0
    cache.delete(id)
  }
  function clear(branch?: string) {
    for (const [id, item] of cache) if (!branch || branch === item.branch) forget(id)
  }
  function scopeFor(io: Pick<Turn, 'branch' | 'model' | 'thinking'>, model: ChatModel, key: string) {
    const scope = createHash('sha256')
      .update(
        JSON.stringify([
          io.branch,
          io.model,
          io.thinking,
          model.api,
          model.id,
          model.baseUrl,
          model.compat,
          model.thinkingLevelMap,
          key,
        ]),
      )
      .digest('hex')
    return {
      previous(line: Line) {
        if (!line.executionId || line.branch !== io.branch || line.interrupted) return
        const item = cache.get(line.executionId)
        if (item?.scope === scope) return structuredClone(item.content)
      },
      keep(id: string, content: Blocks) {
        const size = Buffer.byteLength(JSON.stringify(content))
        const limit = 8 * 1024 * 1024
        if (size > limit) return
        forget(id)
        while (cache.size >= 128 || bytes + size > limit) {
          const first = cache.keys().next().value
          if (!first) break
          forget(first)
        }
        cache.set(id, { branch: io.branch, scope, content: structuredClone(content), bytes: size })
        bytes += size
      },
    }
  }
  return { scopeFor, clear }
}
