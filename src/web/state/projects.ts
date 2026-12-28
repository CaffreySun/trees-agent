// Use the shortest unambiguous trailing path, including the leading slash
// when a full path is also the suffix of another project's path.
export function projectLabels(paths: string[]) {
  const counts = new Map<string, number>()
  const options = paths.map((path) => {
    const parts = path.startsWith('/') ? path.split('/') : path.split(/[\\/]/)
    const labels: string[] = []
    for (let at = parts.length - 1; at >= 0; at--) {
      const label = parts.slice(at).join('/')
      if (!label) continue
      labels.push(label)
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    return labels
  })
  return options.map((list, i) => list.find((label) => counts.get(label) === 1) ?? paths[i])
}
