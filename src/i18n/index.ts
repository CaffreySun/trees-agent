import { catalogs, type MessageKey } from './messages/index.ts'
import {
  isLanguagePreference,
  type LanguagePreference,
  type Locale,
  localeNames,
  locales,
  type Message,
  type Params,
} from './types.ts'

export { catalogs, catalogsByNamespace, type MessageKey } from './messages/index.ts'
export * from './types.ts'

/**
 * Match one language tag (for example `zh_CN.UTF-8` or `en-GB`) to a shipped
 * locale. Exact matches win; otherwise the primary language subtag decides.
 */
export function matchLocale(tag: string): Locale | undefined {
  const normalized = tag
    .trim()
    .replace(/[.@].*$/, '')
    .replace(/_/g, '-')
    .toLowerCase()
  if (!normalized) return undefined
  const exact = locales.find((item) => item.toLowerCase() === normalized)
  if (exact) return exact
  const base = normalized.split('-')[0]
  return locales.find((item) => item.toLowerCase().split('-')[0] === base)
}

/**
 * Pick the locale to render with. An explicit choice always wins; `auto` or an
 * unknown value follows the accepted language tags in order, then falls back to English.
 */
export function resolveLocale(
  preference: LanguagePreference | undefined | null,
  accepted: readonly string[] = [],
): Locale {
  if (preference && preference !== 'auto' && isLanguagePreference(preference)) return preference
  for (const tag of accepted) {
    const matched = matchLocale(tag)
    if (matched) return matched
  }
  return 'en'
}

const plurals = new Map<Locale, Intl.PluralRules>()
function pluralRules(locale: Locale): Intl.PluralRules {
  let rules = plurals.get(locale)
  if (!rules) {
    rules = new Intl.PluralRules(locale)
    plurals.set(locale, rules)
  }
  return rules
}
function selectForm(locale: Locale, message: Message, params?: Params): string {
  if (typeof message === 'string') return message
  if (params?.count === undefined) return message.other
  const category = pluralRules(locale).select(Number(params.count))
  return category === 'one' ? message.one : message.other
}

/** Translate one key. `{name}` placeholders are replaced from `params`. */
export function translate(locale: Locale, key: MessageKey | string, params?: Params): string {
  const message: Message | undefined =
    catalogs[locale]?.[key as MessageKey] ?? catalogs.en[key as MessageKey]
  if (message === undefined) return key
  const template = selectForm(locale, message, params)
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params?.[name]
    return value === undefined ? match : String(value)
  })
}

export function hasMessage(key: string): key is MessageKey {
  return key in catalogs.en
}

export type { LanguagePreference, Locale, Message, Params }
export { localeNames, locales }
