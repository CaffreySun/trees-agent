// Preserve the selectable identifier. For ambiguous spacing, also show a
// reversible spelling that distinguishes a literal backslash from an escape.
export function mcpLabel(name: string) {
  if (!/ {2}|^ | $| · |[^\S ]|[\u2800\\"]/u.test(name)) return name
  return JSON.stringify(name).replace(
    /[\p{Z}\u2800]/gu,
    (space) => '\\u' + space.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}

export function McpName({ name }: { name: string }) {
  const label = mcpLabel(name)
  return (
    <span className="mcp-name">
      <bdi>{name}</bdi>
      {label !== name && <code dir="ltr">JSON {label}</code>}
    </span>
  )
}
