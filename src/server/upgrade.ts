import { execFileSync } from 'node:child_process'
import { closeSync, openSync, readlinkSync, writeSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { ReadStream } from 'node:tty'
import { requireThat, TreesError } from '../core/ledger.ts'
import { translate } from '../i18n/index.ts'
import type { CliKey } from '../i18n/messages/cli.ts'
import type { Params } from '../i18n/types.ts'
import { installation, run } from './background.ts'
import { callControl, localDirectory, privateSocket } from './control.ts'
import { terminalLanguage } from './language.ts'

function inspect(command: string, ...args: string[]) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 2000,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
  }).trim()
}

function installerInput() {
  let parent = String(process.ppid)
  if (process.platform === 'darwin') {
    return inspect('/usr/sbin/lsof', '-nP', '-a', '-p', parent, '-d', '0', '-Fn')
      .split('\n')
      .find((line) => line.startsWith('n'))
      ?.slice(1)
  }
  // On Linux /bin/sh can remain between npm and node. The process group
  // leader may still have a terminal when npm itself has redirected input.
  const executable = () => readlinkSync('/proc/' + parent + '/exe')
  if (executable() !== process.execPath) parent = inspect('/bin/ps', '-p', parent, '-o', 'ppid=')
  if (executable() === process.execPath) return readlinkSync('/proc/' + parent + '/fd/0')
}

// npm normally pipes lifecycle stdio. Only ask on the controlling terminal when
// the installer is in the foreground and its input is still that same terminal.
function terminal() {
  if (process.env.CI || process.env.npm_config_ci === 'true') return
  try {
    const [group, foreground, tty] = inspect(
      '/bin/ps',
      '-p',
      String(process.pid),
      '-o',
      'pgid=,tpgid=,tty=',
    ).split(/\s+/)
    if (!tty || group !== foreground || Number(group) <= 0) return
    if (!process.stdin.isTTY && installerInput() !== '/dev/' + tty) return
    return openSync('/dev/tty', 'r+')
  } catch {
    return
  }
}

// npm redraws its spinner on the current line. Read one key without echo
// and keep each prompt and acknowledgement on its own completed line.
async function confirm(fd: number, prompt: string) {
  const input = new ReadStream(openSync('/dev/tty', 'r'))
  const answer = Promise.withResolvers<'confirm' | 'cancel' | 'timeout'>()
  const cancel = () => answer.resolve('cancel')
  const timer = setTimeout(() => answer.resolve('timeout'), 60_000)
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const
  try {
    for (const signal of signals) process.once(signal, cancel)
    input.once('error', cancel).once('end', cancel).once('close', cancel)
    input.setRawMode(true)
    if (!input.isRaw) return 'cancel'
    input.setEncoding('utf8')
    input.once('data', (keys: string) => {
      // Also accept a complete answer pasted with its line ending. Ctrl+C,
      // Escape, Enter and unexpected input never authorize a stop.
      answer.resolve(/^(y|yes|是)(\r\n?|\n)?$/i.test(keys) ? 'confirm' : 'cancel')
    })
    writeSync(fd, prompt)
    return await answer.promise
  } finally {
    clearTimeout(timer)
    if (input.isRaw) input.setRawMode(false)
    input.destroy()
    for (const signal of signals) process.off(signal, cancel)
  }
}

// After stopping, losing the terminal must not prevent the restart or
// turn a successful restart into an npm rollback.
function reportRestart(fd: number, message: string) {
  try {
    writeSync(fd, '\n' + message + '\n')
  } catch {
    // The controlling terminal may have closed.
  }
}

export async function upgrade(data: string, version: string) {
  const locale = terminalLanguage(data)
  const t = (key: CliKey, params?: Params) => translate(locale, key, params)
  let fd: number | undefined
  let stopped = false
  try {
    const dir = localDirectory(data)
    if (!dir) return
    const socket = privateSocket()
    if (!socket) return
    const status = await callControl({ kind: 'status' }, socket)
    if (!status) return
    requireThat(status.kind === 'status' && /^[\w.+-]+$/.test(status.version), 'control_failed')
    const { pid, port } = status
    fd = terminal()
    if (fd === undefined) {
      console.error(t('cli.upgrade.noTerminal'))
      process.exitCode = 1
      return
    }
    const answer = await confirm(
      fd,
      t('cli.upgrade.confirm', {
        version: status.version,
        pid: status.pid,
        projects: t('cli.upgrade.projects', {
          count: status.projects.length + status.unavailable,
        }),
        next: version,
      }),
    )
    if (answer !== 'confirm') {
      writeSync(
        fd,
        t('cli.upgrade.cancelled', {
          timeout: answer === 'timeout' ? t('cli.upgrade.timeout') : '',
        }),
      )
      process.exitCode = 1
      return
    }
    writeSync(fd, t('cli.upgrade.confirmed'))
    dir.verify()
    const result = await callControl({ kind: 'upgrade', pid, installation: installation() }, socket)
    if (result?.kind === 'error') throw new TreesError(result.code)
    requireThat(result?.kind === 'stopped', 'service_changed')
    stopped = true
    reportRestart(fd, t('cli.upgrade.stopping', { version }))
    // The old listener releases its socket only after sending the reply.
    for (let i = 0; i < 100 && privateSocket() === socket; i++) await delay(25)
    dir.verify()
    requireThat(!privateSocket(), 'service_changed')
    const started = await run(
      {
        kind: 'workbench',
        version,
        port,
        reuse: false,
        parallelism: result.parallelism,
        maxCalls: result.maxCalls,
      },
      data,
      { connections: [], keys: [] },
    )
    requireThat(started?.kind === 'workbench', 'startup_failed')
    reportRestart(fd, t('cli.upgrade.restarted', { version }))
  } catch (error) {
    const code = error instanceof TreesError ? error.code : undefined
    if (code === 'workspace_busy') console.error(t('cli.upgrade.busyError'))
    else if (stopped) console.error(t('cli.upgrade.stoppedError'))
    else if (code === 'service_changed') console.error(t('cli.upgrade.changedError'))
    else console.error(t('cli.upgrade.failedError'))
    process.exitCode = 1
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
