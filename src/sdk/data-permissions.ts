import { terminalLocale } from '../i18n/environment.ts'
import { translate } from '../i18n/index.ts'

const warned = new Set<string>()

// Trees creates its own data directories with 0700 and files with 0600. When
// permissions have been loosened or ownership differs, warn once per path
// instead of refusing to start or read; the user decides what to keep.
export function warnLoosePermissions(
  path: string,
  mode: number,
  uid: number | undefined,
  mask = 0o022,
  key = 'cli.warning.dataPermissions',
) {
  if (process.platform === 'win32') return
  if ((mode & mask) === 0 && uid === process.getuid?.()) return
  if (warned.has(path)) return
  warned.add(path)
  console.warn(translate(terminalLocale(), key, { path }))
}
