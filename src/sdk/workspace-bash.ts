import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { constants } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { requireThat, TreesError } from '../core/ledger.ts'
import type { ToolOutput } from '../core/runtime-tool.ts'

const windows = process.platform === 'win32'

function bashPath() {
  if (!windows) return '/bin/bash'
  // A bare bash.exe may be a Windows launcher for an unrelated WSL distribution.
  const folders = [
    process.env.ProgramFiles,
    process.env.ProgramW6432,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
  ]
  const candidates = folders.flatMap((folder) =>
    folder ? [join(folder, 'Git', 'bin', 'bash.exe')] : [],
  )
  for (const dir of process.env.PATH?.split(delimiter) ?? []) {
    if (isAbsolute(dir) && /[\\/](?:cmd|bin)[\\/]?$/i.test(dir) && existsSync(join(dir, 'git.exe')))
      candidates.push(join(dir, '..', 'bin', 'bash.exe'))
  }
  const path = candidates.find(existsSync)
  requireThat(path, 'bash_unavailable', 'Git for Windows Bash was not found')
  return path
}

interface BashOptions {
  timeout?: number
  signal?: AbortSignal
  progress?: (update: ToolOutput) => void
  commandSearchPath?: string
  maxOutputBytes?: number
}

export async function runBash(root: string, command: string, options: BashOptions): Promise<ToolOutput> {
  const { signal, progress } = options
  signal?.throwIfAborted()
  // The Git for Windows launcher has a command-line length limit. Pass the
  // entire approved script as data, and run it only once the delimiter arrives.
  const bash = bashPath()
  const script = windows
    ? 'printf "%s:%s\\n" "$$" "$(< /proc/$$/pgid)" && IFS= read -r -d "" trees_command && eval -- "$trees_command"'
    : command
  const child = spawn(bash, ['--noprofile', '--norc', '-c', script], {
    cwd: root,
    windowsHide: true,
    detached: !windows,
    env: {
      PATH: options.commandSearchPath ?? process.env.PATH,
      LANG: process.env.LANG ?? 'en_US.UTF-8',
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
    },
  })
  const max = options.maxOutputBytes ?? 2 * 1024 * 1024
  const chunks: Buffer[] = []
  let size = 0
  let truncated = false
  let last = 0
  function collect(data: Buffer) {
    const piece = data.subarray(0, Math.max(0, max - size))
    if (piece.length) {
      chunks.push(piece)
      size += piece.length
    }
    if (data.length > piece.length) truncated = true
    if (progress && Date.now() - last > 200) {
      last = Date.now()
      progress({
        content: [{ type: 'text', text: piece.subarray(-512).toString() }],
        details: { bytes: size },
      })
    }
  }
  let stopping = false
  let group: number | undefined
  let greeting = ''
  // Git for Windows starts a launcher, then a Bash with its own MSYS process
  // group. Only trust the group leader before sending any user script.
  child.stdout.on('data', (data: Buffer) => {
    if (!windows || group) return collect(data)
    if (stopping || child.stdin.writableEnded) return
    greeting += data.toString('utf8')
    if (!greeting.includes('\n') && greeting.length < 32) return
    const match = /^([1-9]\d{0,8}):\1\r?\n$/.exec(greeting)
    if (!match || Number(match[1]) < 2) {
      child.stdin.end()
      return
    }
    group = Number(match[1])
    child.stdin.end(command + '\0')
  })
  child.stderr.on('data', collect)
  // Early shell termination can close the pipe before the write completes.
  child.stdin.on('error', () => {})
  if (!windows) child.stdin.end()

  function stopWindowsTree() {
    if (child.exitCode !== null || child.signalCode !== null) return
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    execFile(
      taskkill,
      ['/pid', String(child.pid), '/t', '/f'],
      { windowsHide: true, timeout: 5000 },
      (error) => {
        if (error) child.kill()
      },
    )
  }
  function stop() {
    if (stopping || !child.pid) return
    stopping = true
    if (windows) {
      if (child.exitCode !== null || child.signalCode !== null) return
      if (!group) {
        child.stdin.end()
        return stopWindowsTree()
      }
      // taskkill /T can end the foreground command first, letting Bash run
      // the next command. Signal the isolated group via the same Git install.
      const kill = join(dirname(bash), '..', 'usr', 'bin', 'kill.exe')
      execFile(kill, ['-KILL', '--', '-' + group], { windowsHide: true, timeout: 5000 }, (error) => {
        if (error) stopWindowsTree()
      })
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
  }
  const timeout = Math.min(options.timeout ?? 120, 1800)
  const timer = setTimeout(stop, timeout * 1000)
  signal?.addEventListener('abort', stop, { once: true })
  // A background process may keep the inherited pipes open after Bash exits.
  let drain: NodeJS.Timeout | undefined
  child.once('exit', () => {
    drain = setTimeout(() => {
      child.stdout.destroy()
      child.stderr.destroy()
    }, 1000)
  })
  try {
    await once(child, 'close')
  } catch (error) {
    throw new TreesError('bash_unavailable', String(error))
  } finally {
    clearTimeout(timer)
    clearTimeout(drain)
    signal?.removeEventListener('abort', stop)
  }
  signal?.throwIfAborted()
  requireThat(
    !stopping,
    'command_timeout',
    'Bash timed out after ' + timeout + 's. Check for partial effects.',
  )
  requireThat(!windows || group, 'bash_unavailable', 'Git Bash did not start an isolated process group')
  const exitCode =
    child.exitCode ?? (child.signalCode ? 128 + (constants.signals[child.signalCode] ?? 0) : 1)
  const status = (truncated ? '\n[超出保存上限，剩余输出未保存]' : '') + '\n[退出码 ' + exitCode + ']'
  // When the limit splits a multi-byte character, leave that partial character undecoded.
  const body = new TextDecoder('utf-8', { ignoreBOM: true }).decode(Buffer.concat(chunks), {
    stream: truncated,
  })
  return {
    content: [{ type: 'text', text: body + status }],
    details: { truncated, exitCode },
    isError: exitCode !== 0,
  }
}
