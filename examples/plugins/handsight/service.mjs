import { realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'

export function resolveEntry(input) {
  const path = input.trim().replace(/^"(.+)"$/, '$1')
  if (!isAbsolute(path)) return
  try {
    const entry = realpathSync(statSync(path).isDirectory() ? join(path, 'dist', 'index.js') : path)
    if (statSync(entry).isFile()) return entry
  } catch {
    return undefined
  }
}

export function sameMemory(a, b) {
  return a?.id === b.id && a.timestamp === b.timestamp && a.type === b.type && a.content === b.content
}

export async function start(entry, home, project, signal, disconnected) {
  // Use the SDK in the installation the user just confirmed. This plugin
  // has no Trees imports and does not change Trees' shared MCP settings.
  const require = createRequire(entry)
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
  const client = new Client({ name: 'trees-handsight', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', new URL('./close.mjs', import.meta.url).href, entry],
    cwd: dirname(entry),
    env: { HOME: home, USERPROFILE: home, HINDSIGHT_DATA_DIR: home, HINDSIGHT_CONFIG_DIR: home },
    stderr: 'ignore',
  })
  async function call(name, args, signal) {
    signal.throwIfAborted()
    const result = await client.callTool({ name, arguments: args }, undefined, {
      signal,
      timeout: 10000,
    })
    const first = result.content?.[0]
    if (result.isError || first?.type !== 'text') throw Error(name)
    return first.text
  }
  function belongs(row) {
    return row?.project === project && Number.isSafeInteger(row.id) && typeof row.content === 'string'
  }
  async function get(id, signal) {
    const text = await call('get_memory_by_id', { id }, signal)
    if (text === '未找到记忆 ' + id) return
    const row = JSON.parse(text)
    if (row.id !== id || !belongs(row)) throw Error('Unexpected memory')
    return row
  }
  let stopped = false
  const session = {
    async list(query, limit, signal, offset = 0) {
      const args = { project, limit, offset }
      const text = query
        ? await call('search_memories', { ...args, query }, signal)
        : await call('get_memories', args, signal)
      const rows = JSON.parse(text)
      if (!Array.isArray(rows) || !rows.every(belongs)) throw Error('Unexpected memories')
      return rows
    },
    async add(type, content, signal) {
      const text = await call('add_memory', { project, type, content }, signal)
      // v0.3.0 returns the old ID for duplicates and can mask sensitive text.
      const match = /^记忆已添加 \(ID: (\d+)\)$/.exec(text.trim())
      if (!match) throw Error('Unconfirmed addition')
      const row = await get(Number(match[1]), signal)
      if (!row) throw Error('Unknown memory')
      return row
    },
    async change(row, content, signal) {
      const { id } = row
      const current = await get(id, signal)
      if (!sameMemory(current, row)) return
      if (content === undefined) {
        const text = await call('delete_memory', { id }, signal)
        if (text !== '记忆 ' + id + ' 已删除' || (await get(id, signal)))
          throw Error('Unconfirmed deletion')
        return true
      }
      const text = await call('update_memory', { id, content }, signal)
      if (text !== '记忆 ' + id + ' 已更新') throw Error('Unconfirmed edit')
      const updated = await get(id, signal)
      if (!updated) throw Error('Unknown memory')
      return updated
    },
    close: () => client.close(),
  }
  client.onclose = () => {
    stopped = true
    disconnected(session)
  }
  try {
    await client.connect(transport, { signal, timeout: 10000 })
    const info = client.getServerVersion()
    if (info?.name !== 'hindsight' || info.version !== '0.3.0') throw Error('Unsupported server')
    session.health = JSON.parse(await call('health_check', {}, signal))
    if (stopped || session.health.status !== 'ok') throw Error('Server unavailable')
    return session
  } catch (error) {
    await client.close()
    throw error
  }
}
