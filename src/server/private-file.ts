import { spawnSync } from 'node:child_process'
import { lstatSync, type Stats } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { requireThat } from '../core/ledger.ts'
import { replacePrivateFile as replace } from '../sdk/regular-file.ts'

// Windows ignores the owner/group bits of mode 0600. Set the DACL at creation,
// before any record bytes are written. Paths and data are never script text.
const create = `
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetOwner($me)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', 'Allow'))
$stream = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew,
  [Security.AccessControl.FileSystemRights]::FullControl, [IO.FileShare]::None,
  4096, [IO.FileOptions]::WriteThrough, $acl)
try {
  try { [Console]::OpenStandardInput().CopyTo($stream); $stream.Flush($true) }
  finally { $stream.Dispose() }
} catch {
  [IO.File]::Delete($path)
  throw
}
`

// Use SIDs, not localized account names. Besides the owner, only LocalSystem
// and the built-in Administrators group may have an allow rule.
const inspect = `
$sid = [Security.Principal.SecurityIdentifier]
$acl = [IO.File]::GetAccessControl($path)
if (!$acl.GetOwner($sid).Equals($me)) { exit 1 }
$ownerAccess = $false
foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
  if ($rule.AccessControlType -ne 'Allow') { continue }
  $who = $rule.IdentityReference
  if ($who.Equals($me)) { $ownerAccess = $true; continue }
  if ($who.Value -notin 'S-1-5-18', 'S-1-5-32-544') { exit 1 }
}
if (!$ownerAccess) { exit 1 }
`

function windowsAccess(path: string, code: string, input?: string) {
  const root = process.env.SystemRoot
  requireThat(root && isAbsolute(root), code)
  const shell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `
$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$path = $env:TREES_FILE
${input === undefined ? inspect : create}
`
  const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-NoLogo', '-Command', script], {
    cwd: dirname(shell),
    env: { SystemRoot: root, windir: root, TREES_FILE: path },
    windowsHide: true,
    timeout: 5000,
    input,
  })
  requireThat(!result.error && result.status === 0, code)
}

function unchanged(path: string, before: Stats | undefined, code: string) {
  const after = lstatSync(path, { throwIfNoEntry: false })
  if (!before) return requireThat(!after, code)
  requireThat(
    after?.isFile() &&
      after.nlink === 1 &&
      after.dev === before.dev &&
      after.ino === before.ino &&
      after.size === before.size &&
      after.ctimeMs === before.ctimeMs &&
      after.mtimeMs === before.mtimeMs,
    code,
  )
}

export function checkPrivateFile(path: string, file: Stats, code: string) {
  requireThat(file.isFile() && file.nlink === 1, code)
  if (process.platform === 'win32') {
    windowsAccess(path, code)
    unchanged(path, file, code)
  } else requireThat(file.uid === process.getuid?.() && !(file.mode & 0o077), code)
}

export function replacePrivateFile(path: string, content: string, check: () => void) {
  const before = lstatSync(path, { throwIfNoEntry: false })
  const verify = () => {
    check()
    unchanged(path, before, 'file_changed')
  }
  if (process.platform !== 'win32') return replace(path, content, verify)
  replace(path, content, verify, (temp, text) => windowsAccess(temp, 'unsafe_data_permissions', text))
}
