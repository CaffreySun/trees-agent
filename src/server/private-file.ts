import { spawnSync } from 'node:child_process'
import { lstatSync, type Stats } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { requireThat } from '../core/ledger.ts'
import { warnLoosePermissions } from '../sdk/data-permissions.ts'
import { checkUnchanged, replacePrivateFile as replace } from '../sdk/regular-file.ts'

// Windows mode bits cannot express an owner-only file. Never interpolate paths
// or record contents into the script. Check and stage a save in one process.
const script = `
$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$sid = [Security.Principal.SecurityIdentifier]
function Assert-PrivateFile($acl, $newFile) {
  if (!$acl.GetOwner($sid).Equals($me)) { throw 'owner' }
  $ownerAccess = $false
  foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
    if ($rule.AccessControlType -ne 'Allow') { continue }
    $who = $rule.IdentityReference
    if ($who.Equals($me)) { $ownerAccess = $true; continue }
    # Existing files may also grant access to LocalSystem and Administrators.
    if ($newFile -or $who.Value -notin 'S-1-5-18', 'S-1-5-32-544') { throw 'access' }
  }
  if (!$ownerAccess) { throw 'missing owner access' }
}
if ($env:TREES_FILE) { Assert-PrivateFile ([IO.File]::GetAccessControl($env:TREES_FILE)) $false }
if (!$env:TREES_TEMP) { return }
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetOwner($me)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', 'Allow'))
$stream = [IO.FileStream]::new($env:TREES_TEMP, [IO.FileMode]::CreateNew,
  [Security.AccessControl.FileSystemRights]::FullControl, [IO.FileShare]::None,
  4096, [IO.FileOptions]::WriteThrough, $acl)
try {
  try {
    Assert-PrivateFile ($stream.GetAccessControl()) $true
    [Console]::OpenStandardInput().CopyTo($stream)
    $stream.Flush($true)
  } finally { $stream.Dispose() }
} catch {
  [IO.File]::Delete($env:TREES_TEMP)
  throw
}
`

function windowsAccess(path: string | undefined, code: string, write?: { temp: string; text: string }) {
  const root = process.env.SystemRoot
  requireThat(root && isAbsolute(root), code)
  const shell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', script], {
    cwd: dirname(shell),
    env: { SystemRoot: root, windir: root, TREES_FILE: path, TREES_TEMP: write?.temp },
    windowsHide: true,
    timeout: 5000,
    input: write?.text,
  })
  requireThat(!result.error && result.status === 0, code)
}

export function checkPrivateFile(path: string, file: Stats, code: string) {
  requireThat(file.isFile(), code)
  if (process.platform !== 'win32')
    warnLoosePermissions(path, file.mode, file.uid, 0o077, 'cli.warning.privatePermissions')
  checkUnchanged(path, file, code, true)
}

// Retain the identity from a read-modify-write, including an absent file.
// Only legacy lists with no trust decisions can omit the old file's ACL check.
export function replacePrivateFile(
  path: string,
  content: string,
  check: () => void,
  code: string,
  read?: { file: Stats | undefined; pathsOnly: boolean },
) {
  const before = read ? read.file : lstatSync(path, { throwIfNoEntry: false })
  if (before) requireThat(before.isFile(), code)
  const inspect = before && !read?.pathsOnly
  const verify = () => {
    check()
    checkUnchanged(path, before, undefined, true)
  }
  if (process.platform !== 'win32') {
    if (inspect) checkPrivateFile(path, before, code)
    return replace(path, content, verify)
  }
  replace(path, content, verify, (temp, text) => windowsAccess(undefined, code, { temp, text }))
}
