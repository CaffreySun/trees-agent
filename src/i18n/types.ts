// Shared by the browser workbench and the Node CLI. Keep this module free of
// Node and DOM APIs so both bundles can import it.

/** Languages shipped with Trees. Add a code, its catalog and its native name to extend. */
export const locales = ['en', 'zh-CN'] as const
export type Locale = (typeof locales)[number]

/** Name shown in the language picker, written in that language. */
export const localeNames: Record<Locale, string> = {
  en: 'English',
  'zh-CN': '简体中文',
}

/** `auto` follows the browser or terminal language. */
export type LanguagePreference = 'auto' | Locale

/** A fixed sentence, or plural forms selected by the `count` parameter. */
export type Message = string | { one: string; other: string }
export type Params = Record<string, string | number>

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return (
    value === 'auto' || (typeof value === 'string' && (locales as readonly string[]).includes(value))
  )
}
