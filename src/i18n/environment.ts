import { matchLocale, resolveLocale } from './index.ts'
import type { LanguagePreference, Locale } from './types.ts'

/**
 * Node-only: read the language of the current terminal. POSIX shells expose it
 * through LC_ALL, LC_MESSAGES and LANG. Elsewhere (including Windows) fall back
 * to the ICU default that Intl already uses.
 */
export function terminalLocale(env: Record<string, string | undefined> = process.env): Locale {
  for (const name of ['LC_ALL', 'LC_MESSAGES', 'LANG']) {
    const value = env[name]?.trim()
    if (!value) continue
    if (value === 'C' || value === 'POSIX') return 'en'
    // The first language variable that is set decides; unsupported languages
    // fall back to English rather than guessing from another source.
    return matchLocale(value) ?? 'en'
  }
  return matchLocale(new Intl.DateTimeFormat().resolvedOptions().locale) ?? 'en'
}

/** Resolve a saved preference for a terminal process. */
export function resolveTerminalLocale(
  preference: LanguagePreference | undefined,
  env: Record<string, string | undefined> = process.env,
): Locale {
  return resolveLocale(preference, [terminalLocale(env)])
}
