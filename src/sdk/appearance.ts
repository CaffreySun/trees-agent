import { requireThat } from '../core/ledger.ts'
import type { openCatalogDatabase } from './catalog.ts'
export interface Appearance {
  theme: 'auto' | 'light' | 'dark'
  text: { font: 'system' | 'sans' | 'serif'; px: number }
  code: { font: string; px: number }
}
const defaults: Appearance = {
  theme: 'auto',
  text: { font: 'system', px: 15 },
  code: { font: 'monospace', px: 14 },
}
function validated(input: Appearance) {
  const { theme, text, code } = input
  requireThat(
    ['auto', 'light', 'dark'].includes(theme) &&
      ['system', 'sans', 'serif'].includes(text?.font) &&
      typeof code?.font === 'string' &&
      /^[\p{L}\p{N} ._-]{1,96}$/u.test(code.font) &&
      [text?.px, code?.px].every((x) => Number.isInteger(x) && x >= 12 && x <= 22),
    'invalid_appearance',
  )
  return { theme, text: { font: text.font, px: text.px }, code: { font: code.font, px: code.px } }
}
export function preferences(
  catalog: ReturnType<typeof openCatalogDatabase>,
  notify: () => void,
  verify: () => void,
) {
  const read = () => {
    const item = catalog.db.prepare("SELECT value,revision FROM settings WHERE key='appearance'").get()
    return item
      ? { revision: Number(item.revision), value: validated(JSON.parse(String(item.value))) }
      : { revision: 0, value: structuredClone(defaults) }
  }
  return {
    async appearance() {
      verify()
      return read()
    },
    async setAppearance(input: { value: Appearance | 'reset'; revision: number }) {
      verify()
      const value = input.value === 'reset' ? defaults : validated(input.value)
      const result = catalog.atomic(() => {
        requireThat(read().revision === input.revision, 'revision_conflict')
        catalog.db
          .prepare(
            "INSERT INTO settings VALUES('appearance',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, revision=excluded.revision",
          )
          .run(JSON.stringify(value), input.revision + 1)
        return read()
      })
      notify()
      return result
    },
  }
}
