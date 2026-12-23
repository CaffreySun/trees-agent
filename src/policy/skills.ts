// A draft selects a source and directory. Only the final suffix identifies the
// file version, since the directory name itself may contain an @ sign.
export function skillLocation(id: string) {
  return id.replace(/@[0-9a-f]{16}$/, '')
}
