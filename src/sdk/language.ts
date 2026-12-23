import { requireThat } from '../core/ledger.ts'
import { isLanguagePreference, type LanguagePreference } from '../i18n/types.ts'
import type { openCatalogDatabase } from './catalog.ts'

export interface Language {
  revision: number
  value: LanguagePreference
}

// Stored beside appearance in the shared catalog database. The preference is
// global: every project and terminal reads the same value.
export function languagePreference(
  catalog: ReturnType<typeof openCatalogDatabase>,
  notify: () => void,
  verify: () => void,
) {
  const read = (): Language => {
    const item = catalog.db.prepare("SELECT value,revision FROM settings WHERE key='language'").get()
    if (!item) return { revision: 0, value: 'auto' }
    // A value written by a newer build (or damaged) must not block the
    // workbench from loading; it behaves like the default until changed.
    let stored: unknown
    try {
      stored = JSON.parse(String(item.value))
    } catch {
      stored = undefined
    }
    return {
      revision: Number(item.revision),
      value: isLanguagePreference(stored) ? stored : 'auto',
    }
  }
  return {
    async language() {
      verify()
      return read()
    },
    async setLanguage(input: { value: LanguagePreference | 'reset'; revision: number }) {
      verify()
      requireThat(input.value === 'reset' || isLanguagePreference(input.value), 'invalid_language')
      const value: LanguagePreference = input.value === 'reset' ? 'auto' : input.value
      const result = catalog.atomic(() => {
        requireThat(read().revision === input.revision, 'revision_conflict')
        catalog.db
          .prepare(
            "INSERT INTO settings VALUES('language',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, revision=excluded.revision",
          )
          .run(JSON.stringify(value), input.revision + 1)
        return read()
      })
      notify()
      return result
    },
  }
}
