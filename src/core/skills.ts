// Selections are stable across edits. Only the final suffix identifies a file
// version, since the directory name itself may contain an @ sign.
export function skillLocation(id: string) {
  return id.replace(/@[0-9a-f]{16}$/, '')
}

// A draft can contain selections from before and after the same file changed.
// Each selected source must have exactly one captured ID and its own text.
export function validSkillSnapshot(
  ids: string[] | undefined,
  bodies: Record<string, string> | undefined,
  selected = ids,
) {
  if (ids === undefined) return bodies === undefined && !selected?.length
  if (!Array.isArray(ids) || !Array.isArray(selected)) return false
  if (!ids.length) return !selected.length && bodies === undefined
  if (!bodies || typeof bodies !== 'object' || Array.isArray(bodies)) return false
  if (Object.keys(bodies).length !== ids.length) return false
  const locations = new Set<string>()
  for (const key of selected) {
    if (typeof key !== 'string' || !key.length) return false
    locations.add(skillLocation(key))
  }
  return (
    ids.length === locations.size &&
    ids.every(
      (key) =>
        typeof key === 'string' &&
        key.length > 0 &&
        Object.hasOwn(bodies, key) &&
        typeof bodies[key] === 'string' &&
        locations.delete(skillLocation(key)),
    )
  )
}
