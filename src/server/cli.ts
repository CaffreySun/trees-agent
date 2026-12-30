#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { TreesError } from '../core/index.ts'
import { requireThat } from '../core/ledger.ts'
import { terminalLocale } from '../i18n/environment.ts'
import { hasMessage, translate } from '../i18n/index.ts'
import type { CliKey } from '../i18n/messages/cli.ts'
import type { Locale, Params } from '../i18n/types.ts'
import { reasoningProtocols } from '../policy/connections.ts'
import type { Access } from '../policy/project-access.ts'
import type { Profile } from '../sdk/index.ts'
import type { Launch, Result } from './control.ts'
import { terminalLanguage } from './language.ts'

function argumentsForCli() {
  return parseArgs({
    allowPositionals: true,
    options: {
      workspace: { type: 'string', multiple: true },
      port: { type: 'string' },
      'data-dir': { type: 'string' },
      write: { type: 'boolean' },
      'new-window': { type: 'boolean' },
      'no-open': { type: 'boolean' },
      stop: { type: 'boolean' },
      status: { type: 'boolean' },
      'allow-shell': { type: 'boolean' },
      'read-only': { type: 'boolean' },
      'single-workspace': { type: 'boolean' },
      'trust-project': { type: 'boolean' },
      calls: { type: 'string' },
      parallelism: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })
}
const helpLines: CliKey[] = [
  'cli.help.usage',
  'cli.help.same',
  'cli.help.intro',
  'cli.help.trust',
  'cli.help.directory',
  'cli.help.permissions',
  'cli.help.readonlyNote',
  'cli.help.option.workspace',
  'cli.help.option.readOnly',
  'cli.help.option.write',
  'cli.help.option.allowShell',
  'cli.help.option.newWindow',
  'cli.help.option.noOpen',
  'cli.help.option.status',
  'cli.help.option.stop',
  'cli.help.option.single',
  'cli.help.option.trustProject',
  'cli.help.option.port',
  'cli.help.option.dataDir',
  'cli.help.option.dataDirHint',
  'cli.help.option.calls',
  'cli.help.option.parallelism',
  'cli.help.option.help',
  'cli.help.option.version',
]
function help(locale: Locale) {
  for (const key of helpLines) console.log(translate(locale, key))
}
function numeric(raw: string | undefined, fallback?: number) {
  if (raw === undefined) return fallback
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < 1) throw new TreesError('invalid_limit')
  return n
}
function profiles(locale: Locale) {
  const { TREES_MODEL: model, TREES_BASE_URL: endpoint, TREES_API_KEY: apiKey } = process.env
  const list: Profile[] = []
  const keyless = process.env.TREES_LOCAL_NO_KEY === '1' ? true : undefined
  if (model || endpoint || apiKey || keyless) {
    if (!model || !endpoint || (!apiKey && !keyless)) throw new TreesError('incomplete_environment')
    const address = new URL(endpoint)
    if (address.pathname === '/') address.pathname = '/v1'
    const thinking = process.env.TREES_REASONING
    const reasoning = reasoningProtocols.find((x) => x === thinking)
    if (thinking && !reasoning) throw new TreesError('invalid_thinking_protocol')
    list.push({
      reasoning,
      id: process.env.TREES_MODEL_ID || model,
      model,
      apiKey,
      keyless,
      baseUrl: address.href,
      provider: process.env.TREES_PROVIDER || translate(locale, 'cli.provider.default'),
      contextWindow: numeric(process.env.TREES_CONTEXT_WINDOW),
      maxTokens: numeric(process.env.TREES_OUTPUT_TOKENS) ?? 4096,
      maxBatchBytes: numeric(process.env.TREES_BATCH_BYTES),
    })
  }
  return list
}

const accessKeys: Record<Access, CliKey> = {
  locked: 'cli.access.locked',
  read: 'cli.access.read',
  write: 'cli.access.write',
  shell: 'cli.access.shell',
  trusted: 'cli.access.trusted',
}
function accessLabel(access: Access, locale: Locale) {
  return translate(locale, accessKeys[access])
}
function link(url: string, locale: Locale) {
  console.log(translate(locale, 'cli.link.hint'))
  console.log(url)
}
async function openBrowser(url: string) {
  if (process.platform !== 'darwin' || process.env.SSH_CONNECTION || process.env.SSH_TTY) return false
  // Pass the one-use ticket on stdin so it does not appear in process listings.
  const script = `ObjC.import('AppKit')
  const data=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const value=$.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)
  if (!$.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(value))) throw Error('open failed')`
  return new Promise<boolean>((resolve) => {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], {
      timeout: 5000,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin' },
    })
    child.stdin.on('error', () => resolve(false))
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
    child.stdin.end(url)
  })
}
async function show(result: Result | undefined, noOpen = false, locale: Locale = terminalLocale()) {
  const t = (key: CliKey, params?: Params) => translate(locale, key, params)
  if (!result) {
    console.log(t('cli.status.notRunning'))
    return
  }
  if (result.kind === 'error') throw new TreesError(result.code)
  if (result.kind === 'stopped') {
    console.log(t('cli.status.stopped'))
    return
  }
  if (result.kind === 'status') {
    console.log(
      t('cli.status.header', {
        version: result.version,
        pid: result.pid,
        port: result.port,
        count: result.projects.length,
      }),
    )
    for (const project of result.projects)
      console.log(project.directory + ' · ' + accessLabel(project.access, locale))
    if (result.unavailable) console.log(t('cli.status.unavailable', { count: result.unavailable }))
    return
  }
  if (result.kind === 'workbench') console.log(t('cli.workbench.ready'))
  else
    console.log(
      t('cli.opened', { directory: result.directory, access: accessLabel(result.access, locale) }),
    )
  if (result.switched === 'switched')
    console.log(result.kind === 'workbench' ? t('cli.workbench.reused') : t('cli.workbench.switched'))
  else if (result.url) {
    if (result.switched === 'busy') console.log(t('cli.workbench.busy'))
    if (
      noOpen ||
      !process.stdout.isTTY ||
      result.switched === 'busy' ||
      !(await openBrowser(result.url))
    )
      link(result.url, locale)
    else console.log(t('cli.workbench.browserOpened'))
  }
  console.log(t('cli.workbench.background'))
}
// The terminal language for messages that may be printed before preflight
// checks finish, including failures while parsing options. Find --data-dir in
// the raw arguments so a saved preference still applies to those errors.
let active: Locale | undefined
function guessedDataDirectory() {
  const args = process.argv.slice(2)
  for (let index = 0; index < args.length; index++) {
    const value = args[index]
    if (value === '--data-dir') {
      const next = args[index + 1]
      if (next && !next.startsWith('-')) return resolve(next)
    } else if (value?.startsWith('--data-dir=')) return resolve(value.slice('--data-dir='.length))
  }
  return resolve(homedir(), '.trees')
}
function guessedLanguage(): Locale {
  return terminalLanguage(guessedDataDirectory())
}
function dataDirectory(values: ReturnType<typeof argumentsForCli>['values']) {
  return resolve(values['data-dir'] ?? resolve(homedir(), '.trees'))
}
async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--internal-service') {
    const { worker } = await import('./background.ts')
    return worker()
  }
  const { values, positionals } = argumentsForCli()
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  if (values.version) return console.log(manifest.version)
  const data = dataDirectory(values)
  // Read the saved preference without creating the data directory or database,
  // so help and early errors already follow the chosen language.
  active = terminalLanguage(data)
  if (values.help) return help(active)
  const directories = [...(values.workspace ?? []), ...positionals]
  if (directories.length > 1) throw new TreesError('multiple_workspaces')
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 24 || (major === 24 && minor < 14)) {
    console.error(
      translate(active, 'cli.node.required', {
        required: manifest.engines.node,
        current: process.version,
      }),
    )
    process.exitCode = 1
    return
  }
  if (values.status || values.stop) {
    requireThat(
      !directories.length &&
        Object.keys(values).every(
          (key) => key === 'data-dir' || key === (values.status ? 'status' : 'stop'),
        ),
      'invalid_command',
    )
    const { run } = await import('./background.ts')
    return show(await run({ kind: values.stop ? 'stop' : 'status' }, data), false, active)
  }
  requireThat(
    [values['read-only'], values.write, values['allow-shell']].filter(Boolean).length <= 1,
    'invalid_permissions',
  )
  requireThat(
    !values['new-window'] || (!values['no-open'] && !values['single-workspace']),
    'invalid_command',
  )
  // This opt-in only applies to the single foreground process. It cannot
  // upgrade the shared workbench or change a remembered permission.
  if (values['trust-project'])
    requireThat(
      values['single-workspace'] && !values['read-only'] && !values.write && !values['allow-shell'],
      'invalid_single_trust',
    )
  const access = values['read-only']
    ? 'locked'
    : values.write
      ? 'write'
      : values['allow-shell']
        ? 'shell'
        : undefined
  const directory = directories[0]
  requireThat(
    directory !== '' && (directory !== undefined || (!access && !values['single-workspace'])),
    'workspace_required',
  )
  const port = values.port === '0' ? 0 : numeric(values.port)
  if (port && port > 65535) throw new TreesError('invalid_port')
  const connections = profiles(active)
  const keys: [string, string][] = []
  for (const [key, value] of Object.entries(process.env))
    if (value && (key === 'TREES_API_KEY' || key.startsWith('TREES_KEY_'))) {
      keys.push([key, value])
      delete process.env[key]
    }
  const credentials = { connections, keys }
  const { run, profileSignature, startService } = await import('./background.ts')
  const { projectPath } = await import('./projects.ts')
  const options = {
    version: manifest.version,
    port,
    maxCalls: numeric(values.calls),
    parallelism: numeric(values.parallelism),
    profiles: profileSignature(credentials),
    reuse: !values['new-window'] && !values['no-open'],
  }
  if (directory === undefined) {
    return show(
      await run({ kind: 'workbench', ...options }, data, credentials),
      values['no-open'],
      active,
    )
  }
  const open: Launch = {
    kind: 'open',
    ...options,
    target: projectPath(resolve(directory)),
    access,
  }
  if (!values['single-workspace'])
    return show(await run(open, data, credentials), values['no-open'], active)
  const mode = values['trust-project'] ? 'trusted' : 'single'
  const { server, initial } = await startService({ data, open, credentials }, mode, () => {})
  requireThat(initial, 'missing_workspace')
  // A terminal can send Ctrl+C as soon as it receives the startup message.
  const stop = async () => {
    process.stdin.pause()
    try {
      await server.close()
    } catch {
      process.exitCode = 1
      console.error(translate(active ?? terminalLocale(), 'cli.single.closeFailed'))
    }
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  console.log(
    translate(active, 'cli.opened', {
      directory: open.target.directory,
      access: accessLabel(initial.access, active),
    }),
  )
  link(server.openUrl, active)
  console.log(translate(active, process.stdin.isTTY ? 'cli.single.footerTty' : 'cli.single.footer'))
  if (process.stdin.isTTY) process.stdin.on('data', () => console.log(server.issue()))
}
export async function postinstall() {
  const { upgrade } = await import('./upgrade.ts')
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  return upgrade(resolve(homedir(), '.trees'), manifest.version)
}

if (import.meta.main) main().catch(report)
function report(error: unknown) {
  const locale = active ?? guessedLanguage()
  const code =
    error instanceof TreesError
      ? error.code
      : ((error as NodeJS.ErrnoException)?.code ?? 'startup_failed')
  const key = 'cli.hint.' + code
  const hint = translate(locale, hasMessage(key) ? key : 'cli.hint.fallback')
  console.error(translate(locale, 'cli.failed', { hint, code }))
  process.exitCode = 1
}
