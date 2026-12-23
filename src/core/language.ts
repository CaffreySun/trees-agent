import type { Locale } from '../i18n/types.ts'
import type { Options } from './types.ts'

// Core keeps the host's language out of the domain. A host that wants localized
// default names passes a getter; direct callers of Core keep Chinese defaults.
export const defaultLocale: Locale = 'zh-CN'

export function language(options: Options): Locale {
  return options.locale?.() ?? defaultLocale
}
