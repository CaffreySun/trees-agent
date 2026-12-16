type Edge = { from: string; to: string; messageId: string; state: string }
export function directions<T extends Edge>(links: T[]) {
  const result = new Map<
    string,
    { key: string; from: string; to: string; queued: number; written: number; links: T[] }
  >()
  const seen = new Set<string>()
  for (const link of links) {
    const { from, to, state, messageId } = link
    if (state === 'cancelled' || seen.has(messageId)) continue
    seen.add(messageId)
    const key = from + '/' + to
    const way = result.get(key) ?? { key, from, to, queued: 0, written: 0, links: [] as T[] }
    way.links.push(link)
    if (state === 'queued') way.queued++
    else way.written++
    result.set(key, way)
  }
  return [...result.values()]
}
type Item = { id: string; origin?: { branch: string; record: string | null } }
export type Coordinate = {
  id: string
  parent: string
  x: number
  y: number
  active: boolean
  depth: number
  children: string[]
}
export function geometry(branches: Item[], current: string) {
  const root: Coordinate = { id: '', parent: '', depth: 0, x: 38, y: 0, children: [], active: true }
  const index = new Map([['', root]])
  for (const x of branches) {
    const parent = x.origin?.record ? x.origin.branch : ''
    const item: Coordinate = { id: x.id, parent, depth: 0, x: 0, y: 0, active: false, children: [] }
    index.set(x.id, item)
  }
  for (const x of index.values()) if (x.id) (index.get(x.parent) ?? root).children.push(x.id)
  const nodes: Coordinate[] = []
  const todo = [root],
    visited = new Set<string>()
  let depth = 0
  while (todo.length) {
    const row = todo.pop()
    if (!row || visited.has(row.id)) continue
    visited.add(row.id)
    if (row.id) nodes.push(row)
    for (const key of [...row.children].reverse()) {
      const child = index.get(key)
      if (!child) continue
      child.depth = row.depth + 1
      depth = Math.max(depth, child.depth)
      child.x = child.depth * 220 + 38
      todo.push(child)
    }
  }
  let active = index.get(current)
  while (active && !active.active) {
    active.active = true
    active = index.get(active.parent)
  }
  const leaves = nodes.filter((row) => !row.children.length)
  leaves.forEach((row, i) => {
    row.y = i * 100 + 50
  })
  for (const row of [root, ...nodes].reverse()) {
    const first = index.get(row.children[0]),
      last = index.get(row.children.at(-1) ?? '')
    if (first && last) row.y = (first.y + last.y) / 2
  }
  return { nodes, root, index, width: depth * 220 + 240, height: Math.max(1, leaves.length) * 100 + 100 }
}
