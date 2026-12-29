import { type Draft, fingerprint, id, requireThat, TreesError, type View } from './ledger.ts'
import type {
  Branch,
  Call,
  Item,
  PluginFork,
  PluginRevision,
  PluginState,
  PluginVersion,
  PluginWrite,
  Position,
  Rows,
} from './types.ts'

// Keep display-only data out of every model route, including direct queries
// of a call by ID and questions about an in-progress response.
export function modelCall(c: Call): Call {
  if (!c.pluginId && !c.checking) return c
  const { pluginId: _, snapshot: __, progress: ___, checking: _checking, ...call } = c
  return call
}
export function modelItem<T extends Item>(item: T): T {
  return item.calls?.some((c) => c.pluginId || c.checking)
    ? { ...item, calls: item.calls.map(modelCall) }
    : item
}

// Unopened sessions need only identity links, never the conversation or
// another plugin's value. The live ledger implements the same lookups.
type PluginRows = Pick<Rows, 'branches' | 'sources' | 'nodes' | 'executions'> & {
  records: Pick<Item, 'executionId'>
  pluginVersions: PluginRevision | Pick<PluginRevision, 'version' | 'pluginId' | 'previous'>
}
export interface PluginReader {
  get<K extends keyof PluginRows>(table: K, key: string): PluginRows[K]
}

// A position can pin a local edit even when the branch has no messages. Otherwise
// a response resolves through its shared execution until all its tools finish.
export function versionAt(s: PluginReader, pos: Position) {
  if (pos.pluginVersion || !pos.tip) return pos.pluginVersion
  const node = s.get('nodes', pos.tip)
  const execution = s.get('records', node.record).executionId
  return (execution && s.get('executions', execution).pluginVersion) ?? node.previousVersion
}

function* revisions(s: PluginReader, b: Branch, pluginId: string) {
  const pos = s.get('sources', b.source)
  requireThat(pos.branch === b.id && pos.tip === b.tip && !pos.bounds, 'corrupt_branch')
  const seen = new Set<string>()
  let key = versionAt(s, pos)
  while (key) {
    const row = s.get('pluginVersions', key)
    requireThat(row.version === key && !seen.has(key), 'corrupt_plugin_version')
    seen.add(key)
    if (row.pluginId === pluginId) {
      requireThat('value' in row, 'corrupt_plugin_version')
      yield row
    }
    key = row.previous
  }
}

export function pluginState(s: PluginReader, branch: string, pluginId: string): PluginState {
  const b = s.get('branches', branch)
  requireThat(b.id === branch, 'corrupt_branch')
  const latest = revisions(s, b, pluginId).next().value
  if (!latest) return { version: null }
  const { version, value, schema } = latest
  return { version, value: structuredClone(value), ...(schema !== undefined && { schema }) }
}

export function pluginVersions(s: View, branch: string, pluginId: string): PluginVersion[] {
  const result: PluginVersion[] = []
  for (const row of revisions(s, s.get('branches', branch), pluginId)) {
    // Tools in one response share a single fork point. Only local edits
    // introduce an additional point between conversation records.
    if (row.executionId) continue
    const { version, branch: writer, source, record, created } = row
    result.push({ version, branch: writer, source, record, created })
  }
  return result
}

export function localVersion(s: View, { branch, pluginId, version }: PluginFork) {
  const point = pluginVersions(s, branch, pluginId).find((item) => item.version === version)
  requireThat(point, 'stale_plugin_version')
  return point
}

// Storage must preserve the value exactly. Never let JSON silently remove a
// field, turn a non-finite number into null, or invoke an object's serializer.
export function checkPluginValue(value: unknown) {
  const path = new Set<object>()
  function check(item: unknown) {
    if (item === null || typeof item === 'boolean' || typeof item === 'string' || Number.isFinite(item))
      return
    requireThat(typeof item === 'object' && item && !path.has(item), 'invalid_plugin_state')
    if (Array.isArray(item)) {
      requireThat(item.length === Object.keys(item).length, 'invalid_plugin_state')
      path.add(item)
      for (const child of item) check(child)
    } else {
      const prototype = Object.getPrototypeOf(item)
      requireThat(prototype === Object.prototype || prototype === null, 'invalid_plugin_state')
      path.add(item)
      for (const child of Object.values(item)) check(child)
    }
    path.delete(item)
  }
  try {
    check(value)
  } catch {
    throw new TreesError('invalid_plugin_state')
  }
}

function writable(s: View, b: Branch, write: PluginWrite) {
  const { executionId, callId, pluginId } = write
  if (executionId !== undefined || callId !== undefined) {
    requireThat(executionId && callId && executionId === b.active, 'inactive_execution')
    const execution = s.get('executions', executionId)
    requireThat(
      !execution.finished && execution.owner === b.id && execution.record,
      'inactive_execution',
    )
    const call = s.get('records', execution.record).calls?.find((c) => c.id === callId)
    requireThat(
      call?.pluginId === pluginId && call.state === 'running' && !call.checking,
      'inactive_execution',
    )
    return
  }
  requireThat(
    !b.active &&
      !b.automatic &&
      !b.queue.length &&
      !b.jobs?.some((key) => s.get('operations', key).phase === 'running') &&
      (b.stopped || b.paused || (!b.next && !b.continuing)),
    'branch_busy',
  )
}

export function savePluginState(d: Draft, write: PluginWrite, check?: () => void) {
  const { branch, pluginId, version, value, schema, executionId, callId } = write
  const b = d.get('branches', branch)
  requireThat(typeof pluginId === 'string' && pluginId.trim(), 'invalid_plugin_state')
  requireThat(schema === undefined || typeof schema === 'string', 'invalid_plugin_state')
  writable(d, b, write)
  const latest = revisions(d, b, pluginId).next().value
  requireThat((latest?.version ?? null) === version, 'stale_plugin_version')
  checkPluginValue(value)
  check?.()
  if (latest && latest.schema === schema && fingerprint(latest.value) === fingerprint(value))
    return { status: 'unchanged' as const, version: latest.version }

  const pos = d.get('sources', b.source)
  const key = id()
  const source = executionId ? b.source : id()
  const row: PluginRevision = {
    pluginId,
    version: key,
    previous: versionAt(d, pos),
    value,
    schema,
    created: Date.now(),
    branch,
    source,
    record: pos.tip ? d.get('nodes', pos.tip).record : null,
    ...(executionId && { executionId, callId }),
  }
  d.put('pluginVersions', key, row)
  if (executionId) d.edit('executions', executionId).pluginVersion = key
  else {
    d.put('sources', source, { ...pos, pluginVersion: key })
    d.edit('branches', branch).source = source
  }
  return { status: 'saved' as const, version: key }
}

export function validatePluginVersions(s: View) {
  const checked = new Set<string>()
  function validate(key?: string) {
    const trail = new Set<string>()
    while (key && !checked.has(key)) {
      const row = s.find('pluginVersions', key)
      requireThat(row?.version === key && !trail.has(key), 'corrupt_plugin_version')
      trail.add(key)
      key = row.previous
    }
    for (const id of trail) checked.add(id)
  }
  for (const v of s.all('pluginVersions')) {
    const pos = s.find('sources', v.source)
    requireThat(
      pos &&
        !pos.bounds &&
        pos.branch === v.branch &&
        (pos.tip ? s.get('nodes', pos.tip).record : null) === v.record &&
        v.pluginId &&
        v.value !== undefined,
      'corrupt_plugin_version',
    )
    if (v.executionId) {
      const e = s.get('executions', v.executionId)
      const call = v.record && s.get('records', v.record).calls?.find((c) => c.id === v.callId)
      requireThat(
        e.owner === v.branch && e.record === v.record && call && call.pluginId === v.pluginId,
        'corrupt_plugin_version',
      )
    } else requireThat(pos.pluginVersion === v.version, 'corrupt_plugin_version')
    validate(v.version)
  }
  for (const pos of s.all('sources')) validate(pos.pluginVersion)
  for (const node of s.all('nodes')) validate(node.previousVersion)
  for (const e of s.all('executions')) {
    if (e.pluginVersion)
      requireThat(
        s.find('pluginVersions', e.pluginVersion)?.executionId === e.id,
        'corrupt_plugin_version',
      )
  }
}
