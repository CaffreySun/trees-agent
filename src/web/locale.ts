import { hasMessage, type MessageKey, type Params, resolveLocale, translate } from '../i18n/index.ts'
import type { Locale } from '../i18n/types.ts'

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
// Built-in provider names are stored with the catalog's canonical name. Their
// labels follow the interface language; user-entered providers stay as typed.
const providerKeys: Record<string, MessageKey> = {
  '通义千问 · 百炼': 'models.provider.dashscope',
  'Kimi · 月之暗面': 'models.provider.moonshotai-cn',
  'MiniMax 国内': 'models.provider.minimax-cn',
  '智谱 GLM Coding Plan': 'models.provider.zai-coding-cn',
  '千问 Token Plan': 'models.provider.qwen-token-plan-cn',
}
/** Label for a stored provider name, translating built-in providers. */
export function providerLabel(name: string) {
  const key = providerKeys[name]
  return key ? translate(active, key) : name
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
