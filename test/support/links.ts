import { linkSync, symlinkSync } from 'node:fs'
import type { TestContext } from 'node:test'

export function linkDirectory(target: string, path: string) {
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')
}

export type FileLink = 'hard' | 'symbolic'

// Keep hard-link checks independent of the Windows file symlink privilege.
export function linkFile(t: TestContext, kind: FileLink, target: string, path: string) {
  if (kind === 'hard') {
    linkSync(target, path)
    return true
  }
  try {
    symlinkSync(target, path, 'file')
    return true
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    t.skip('Windows 未授予创建文件符号链接的权限')
    return false
  }
}
