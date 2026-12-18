import { execFileSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ReadStream } from 'node:tty'
import { fileURLToPath } from 'node:url'
import { requireThat, TreesError } from '../core/ledger.ts'
import { installation, run } from './background.ts'
import { callControl, localDirectory, privateSocket } from './control.ts'
import { projectPath, restoredAccess, type Workbench } from './projects.ts'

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

export async function upgrade(
  data: string,
  version: string,
  openBrowser: (url: string) => Promise<boolean>,
) {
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
    const legacy = /^0\.(2\.[01]|3\.[012])$/.test(status.version)
    const firstLogin = /^0\.([0-3]\.\d+|4\.[01])$/.test(status.version)
    if (legacy) {
      // Old services have no installation check. Compare only this service's command;
      // never stop by PID or print a process command line.
      const command = inspect('/bin/ps', '-ww', '-p', String(pid), '-o', 'command=')
      requireThat(
        command === process.execPath + ' ' + fileURLToPath(import.meta.url) + ' --internal-service',
        'service_changed',
      )
    }
    fd = terminal()
    // npm can roll back to a version without the trees command if installation fails.
    if (fd === undefined) {
      console.error(
        'Trees 后台正在运行。请在交互终端加 --foreground-scripts 重试，或确认任务结束后运行 trees-agent --stop 再安装。',
      )
      process.exitCode = 1
      return
    }
    const answer = await confirm(
      fd,
      '\nTrees ' +
        status.version +
        ' 正在运行（PID ' +
        status.pid +
        '，' +
        (status.projects.length + status.unavailable) +
        ' 个项目）。\n' +
        (legacy ? '旧版无法检查任务，请先确认任务已结束。重启后并发和调用上限恢复默认值。\n' : '') +
        '重启后按原顺序恢复可用项目，不自动继续任务。临时密钥和本次授权失效，保留已保存的信任、会话和设置。\n' +
        (firstLogin
          ? '旧版登录仅在原进程内有效。重启后将尝试在默认浏览器打开新版工作台并记住登录 30 天。\n'
          : '') +
        '停止后台、安装 ' +
        version +
        ' 并自动重启？\n' +
        '按 Y 立即确认，无需回车。按 N 或回车取消，60 秒内未选择自动取消。[y/N]\n',
    )
    if (answer !== 'confirm') {
      writeSync(
        fd,
        '\n' + (answer === 'timeout' ? '等待确认超时，' : '') + '已取消安装，Trees 后台未停止。\n',
      )
      process.exitCode = 1
      return
    }
    writeSync(fd, '\n已确认，正在核对并停止原后台…\n')
    dir.verify()
    // Older services have no workbench file. Read their actual open list
    // after confirmation, never all recent paths. Only the new lock owner
    // may persist this fallback or revalidate a remembered trust decision.
    let previous: Workbench | undefined
    if (!existsSync(join(dir.data, 'workbench.json'))) {
      const current = await callControl({ kind: 'status' }, socket)
      requireThat(current?.kind === 'status' && current.pid === pid, 'service_changed')
      previous = { projects: [] }
      for (const { directory, access } of current.projects) {
        try {
          const path = projectPath(directory)
          if (path.directory === directory)
            previous.projects.push({ ...path, access: restoredAccess(access) })
        } catch {
          // A folder may disappear between the status response and restart.
        }
      }
    }
    const result = await callControl(
      legacy ? { kind: 'stop' } : { kind: 'upgrade', pid, installation: installation() },
      socket,
    )
    if (result?.kind === 'error') throw new TreesError(result.code)
    requireThat(result?.kind === 'stopped', 'service_changed')
    stopped = true
    reportRestart(fd, '原后台已停止，正在启动 Trees ' + version + '…')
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
      previous,
    )
    requireThat(started?.kind === 'workbench', 'startup_failed')
    // Only the old process knew its in-memory tokens. Give the local default
    // browser a fresh ticket once, without ever accepting an unverifiable token.
    let notice = '已登录的工作台会自动重连。'
    if (firstLogin) {
      notice = '运行 trees 打开新版工作台。'
      if (started.url) {
        const target = new URL(started.url)
        // A fragment alone doesn't reload the old JavaScript in a reused tab.
        target.searchParams.set('upgrade', version)
        if (await openBrowser(target.href).catch(() => false))
          notice = '已请求浏览器打开新版工作台。请使用新页面，旧标签页可以关闭。'
      }
    }
    reportRestart(fd, 'Trees ' + version + ' 已自动重启。' + notice)
  } catch (error) {
    const code = error instanceof TreesError ? error.code : undefined
    if (code === 'workspace_busy')
      console.error('Trees 有未完成的任务、审批或保存操作。后台未停止，请处理后重新安装。')
    else if (stopped)
      console.error(
        'Trees 已停止，无法确认重启成功。请用 trees-agent --status 检查，未运行时用 trees-agent 启动。',
      )
    else if (code === 'service_changed')
      console.error('Trees 后台已更换或来自其他安装目录。已取消安装，请用 trees-agent --status 核对。')
    else console.error('Trees 无法完成升级。请运行 trees-agent --status 核对后台，再重试安装。')
    process.exitCode = 1
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
