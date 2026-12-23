// Fail on any transitive runtime dependency outside the domain and the test harness.
import { registerHooks } from 'node:module'

const root = new URL('../', import.meta.url)
const core = new URL('src/core/', root).href
const allowed = [
  'src/core/',
  'test/business/',
  'test/support/',
  'src/web/state/',
  'src/protocol/',
  'src/policy/',
  'src/i18n/',
  'src/web/locale.ts',
].map((p) => new URL(p, root).href)
// Core may use the pure translation helpers (constants and Intl only). It
// must not reach terminalLocale, which reads process.env for Node hosts.
const domainDeps = [
  core,
  new URL('src/i18n/index.ts', root).href,
  new URL('src/i18n/types.ts', root).href,
  new URL('src/i18n/messages/', root).href,
]
const builtin = new Set(['node:crypto', 'node:events'])
registerHooks({
  resolve(specifier, context, next) {
    const from = context.parentURL
    const resolved = next(specifier, context)
    if (!from || !allowed.some((p) => from.startsWith(p))) return resolved
    const url = resolved.url
    const domain = from.startsWith(core)
    if (builtin.has(url) || (!domain && ['node:test', 'node:assert/strict'].includes(url)))
      return resolved
    if ((domain ? domainDeps : allowed).some((p) => url.startsWith(p))) return resolved
    throw Error('Business test loaded an external dependency: ' + specifier + ' from ' + from)
  },
})
globalThis.fetch = () => {
  throw Error('No network in business tests')
}
