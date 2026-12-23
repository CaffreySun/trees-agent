import { hasMessage, type MessageKey, type Params, resolveLocale, translate } from '../i18n/index.ts'
import type { LanguagePreference, Locale } from '../i18n/types.ts'

// Browser language tags, most preferred first.
export function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return []
  const list = navigator.languages?.length
    ? navigator.languages
    : navigator.language
      ? [navigator.language]
      : []
  return [...list]
}

// The locale the current render uses. Components get it from LocaleProvider;
// non-React helpers such as error text read this value after the provider
// renders. Keep both in sync through useLocale().
let active: Locale = resolveLocale('auto', browserLanguages())
export function setActiveLocale(locale: Locale) {
  active = locale
}
export function activeLocale(): Locale {
  return active
}
export function activePreference(value: LanguagePreference | undefined): Locale {
  return resolveLocale(value, browserLanguages())
}
/** Translate with the locale of the current render. */
export function t(key: MessageKey, params?: Params) {
  return translate(active, key, params)
}
/** Turn a server error code into the sentence for the active language. */
export function describeCode(code: string) {
  const key = 'error.' + code
  return hasMessage(key) ? translate(active, key) : t('error.unhandled', { code })
}
