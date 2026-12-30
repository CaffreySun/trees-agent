import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs, { chmodSync, lstatSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
const system32 = join(systemRoot, 'System32')

// Change the actual file at open time, without relying on a timer or replacing
// the server's permission checks. Even identical JSON must get a fresh check.
export function replaceOnOpen(t: TestContext, file: string, read: () => void) {
  const other = file + '.other'
  fs.copyFileSync(file, other)
  const open = fs.openSync
  let changed = false
  try {
    t.mock.method(fs, 'openSync', (...args: Parameters<typeof open>) => {
      if (!changed && args[0] === file) {
        fs.renameSync(other, file)
        changed = true
      }
      return open(...args)
    })
    syncBuiltinESMExports()
    read()
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    assert.ok(changed)
  }
}

// Grant the local Users group read access to an isolated test file only.
// The well-known SID works regardless of Windows display language.
export function allowOtherReaders(file: string) {
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644)
    return () => chmodSync(file, 0o600)
  }
  const users = '*S-1-5-32-545'
  const change = (...args: string[]) => {
    execFileSync(join(system32, 'icacls.exe'), [file, ...args], { windowsHide: true })
  }
  change('/grant', users + ':R')
  return () => change('/remove:g', users)
}

// Inspect the saved file independently of the server's reader.
export function assertPrivateFile(file: string) {
  if (process.platform !== 'win32') {
    assert.equal(lstatSync(file).mode & 0o077, 0)
    return
  }
  const probe = `
    $ErrorActionPreference = 'Stop'
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $type = [Security.Principal.SecurityIdentifier]
    $acl = [IO.FileInfo]::new($env:TREES_TEST_FILE).GetAccessControl()
    if ($acl.GetOwner($type) -ne $user) { throw 'unexpected file owner' }
    $rules = $acl.GetAccessRules($true, $true, $type)
    if ($rules.Count -ne 1 -or $rules[0].AccessControlType -ne 'Allow' -or $rules[0].IdentityReference -ne $user) {
      throw 'expected grants for the file owner only'
    }
  `
  execFileSync(
    join(system32, 'WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', probe],
    { env: { SystemRoot: systemRoot, windir: systemRoot, TREES_TEST_FILE: file }, windowsHide: true },
  )
}
