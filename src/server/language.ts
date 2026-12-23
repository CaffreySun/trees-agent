import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { terminalLocale } from '../i18n/environment.ts'
import { resolveLocale } from '../i18n/index.ts'
import { isLanguagePreference, type LanguagePreference, type Locale } from '../i18n/types.ts'

/** The language later generated text follows; updated as browser requests arrive. */
export interface ActiveLanguage {
  current: Locale
}

type Sqlite = {
  DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => DatabaseSync
}

// node:sqlite still reports an ExperimentalWarning once per process. Help,
// status and the install prompt load it only to read one saved setting, so keep
// that single warning out of their output. Every other warning still prints.
function sqlite(): Sqlite {
  const emit = process.emitWarning
  process.emitWarning = ((warning: string | Error, ...rest: never[]) => {
    const text = typeof warning === 'string' ? warning : warning.message
    if (/SQLite is an experimental feature/.test(text)) return
    return (emit as (...args: unknown[]) => void).call(process, warning, ...rest)
  }) as typeof process.emitWarning
  try {
    return process.getBuiltinModule('node:sqlite') as Sqlite
  } finally {
    process.emitWarning = emit
  }
}

/**
 * Read the saved language preference for a terminal or install process. Never
 * creates the data directory or database files: a missing, unreadable or
 * invalid value means `auto`. A live service leaves both -wal and -shm next
 * to the database; only then is it opened as an ordinary read-only database
 * so its latest writes are visible. Any other state uses `immutable`, which
 * ignores a stray -wal and keeps SQLite from creating a new -shm file.
 */
export function savedLanguage(data: string): LanguagePreference {
  const path = join(data, 'catalog.db')
  if (!existsSync(path)) return 'auto'
  let database: DatabaseSync | undefined
  try {
    // A running service keeps its latest writes in the WAL and its index in
    // -shm. Without both, read the main file alone and leave the folder as is.
    const live = existsSync(path + '-wal') && existsSync(path + '-shm')
    const target = live ? path : pathToFileURL(path).href + '?immutable=1'
    const { DatabaseSync: Database } = sqlite()
    database = new Database(target, { readOnly: true })
    const row = database.prepare("SELECT value FROM settings WHERE key='language'").get() as
      | { value?: unknown }
      | undefined
    const value: unknown = JSON.parse(String(row?.value))
    return isLanguagePreference(value) ? value : 'auto'
  } catch {
    return 'auto'
  } finally {
    database?.close()
  }
}

/** Resolve the saved preference for a terminal: explicit choice, else terminal language. */
export function terminalLanguage(
  data: string,
  env: Record<string, string | undefined> = process.env,
): Locale {
  return resolveLocale(savedLanguage(data), [terminalLocale(env)])
}

/** Language tags a browser sends in Accept-Language, most preferred first. */
export function acceptedLanguages(header: string | string[] | undefined): string[] {
  const raw = Array.isArray(header) ? header.join(',') : header
  if (!raw) return []
  return raw
    .split(',')
    .map((part, index) => {
      const [tag, ...parameters] = part.split(';').map((item) => item.trim())
      const weight = parameters.find((item) => /^q=/i.test(item))
      const value = weight === undefined ? 1 : Number(weight.slice(2))
      return { tag: tag ?? '', weight: Number.isFinite(value) ? value : 0, index }
    })
    .filter((item) => item.tag && item.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .map((item) => item.tag)
}

/**
 * Locale of one browser request: an explicit saved choice wins; `auto` follows
 * the browser's Accept-Language, falling back to English for unsupported
 * languages. Only when the request carries no language at all (scripts, curl)
 * does the terminal's language apply.
 */
export function requestLanguage(
  preference: LanguagePreference | undefined,
  header: string | string[] | undefined,
  env: Record<string, string | undefined> = process.env,
): Locale {
  const accepted = acceptedLanguages(header)
  return resolveLocale(preference, accepted.length ? accepted : [terminalLocale(env)])
}
