import { modelEndpoint } from './local-models.ts'

export function mcpEndpoint(value: string): boolean {
  // Parsing a URL drops empty userinfo and normalizes extra slashes.
  return (
    value.length <= 2048 &&
    /^https?:\/\/[^/@]+(?:\/|$)/i.test(value) &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value) &&
    !!modelEndpoint(value)
  )
}

export function mcpName(value: string): boolean {
  return (
    value === value.trim() &&
    !/\p{Default_Ignorable_Code_Point}/u.test(value) &&
    /^[\p{L}\p{N}_. -]{1,48}$/u.test(value.normalize())
  )
}

export function mcpNameKey(value: string): string {
  return value.normalize().toLowerCase()
}

// Names and arguments are stored in plain text. Catch explicit credential flags,
// assignments, headers and URL userinfo without rejecting filenames or token counts.
export function sensitiveArgument(value: string): boolean {
  return (
    /(?:^|[\s"'=])--?(?:[a-z0-9]+[-_])*(?:authorization|(?:access)?token|api[-_]?key|password|secret)(?=$|[\s"'=:])/i.test(
      value,
    ) ||
    /(?:^|[\s"'=?&_-])(?:authorization|(?:access)?token|api[-_]?key|password|secret)["']?\s*[:=]/i.test(
      value,
    ) ||
    /(?:^|[\s"'=])authorization(?:$|\s)|\bbearer\s+\S|:\/\/[^\s/]*@/i.test(value)
  )
}
