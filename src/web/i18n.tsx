import { createContext, type ReactNode, useCallback, useContext } from 'react'
import { type Locale, type MessageKey, type Params, resolveLocale, translate } from '../i18n/index.ts'
import { browserLanguages, setActiveLocale } from './locale.ts'

const LocaleContext = createContext<Locale | null>(null)

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  // Set before children render so non-React helpers read the same language.
  setActiveLocale(locale)
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>
}

export function useLocale(): Locale {
  const locale = useContext(LocaleContext)
  return locale ?? resolveLocale('auto', browserLanguages())
}

export type Translator = (key: MessageKey, params?: Params) => string

/** Translate inside a component. Re-renders when the user changes language. */
export function useT(): Translator {
  const locale = useLocale()
  return useCallback<Translator>((key, params) => translate(locale, key, params), [locale])
}
