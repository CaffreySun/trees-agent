#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { TreesError } from '../core/index.ts'
import { requireThat } from '../core/ledger.ts'
import { reasoningProtocols } from '../policy/connections.ts'
import type { Access } from '../policy/project-access.ts'
import type { Profile } from '../sdk/index.ts'
import type { Launch, Result } from './control.ts'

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
      calls: { type: 'string' },
      parallelism: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })
}
function help() {
  console.log('trees [项目目录] [--read-only | --write | --allow-shell] [--new-window | --no-open]')
  console.log('trees 和 trees-agent 的参数和后台相同。')
  console.log('trees 启动或复用本机工作台，在网页添加项目、创建会话。不会自动打开当前目录。')
  console.log('网页会记住已信任的项目。打开后允许读写和直接执行本机命令。命令可访问项目外文件和网络。')
  console.log(
    'trees . 打开当前目录，trees <目录> 打开指定项目。终端新开项目默认只读，已打开的沿用当前权限。',
  )
  console.log('项目权限参数和 --single-workspace 都需要指定目录，例如 trees . --write。')
  console.log('仅打开可信项目。只读也会保存会话，允许读取项目指令、技能并将内容发送给模型。')
  console.log('  --workspace <目录>   指定要打开的项目，也可以直接传入路径')
  console.log('  --read-only          锁定本项目只读，网页无法解除锁定')
  console.log('  --write              允许读写本项目文件，关闭命令')
  console.log('  --allow-shell        允许写入并逐条确认本机命令。获批命令可访问项目外内容')
  console.log('  --new-window         另开工作台窗口或标签页')
  console.log('  --no-open            只打印一次性链接，不切换现有窗口')
  console.log('  --status             查看当前后台、项目与权限')
  console.log('  --stop               停止当前后台及其全部项目')
  console.log('  --single-workspace   独立前台服务，只打开启动项目，按 Ctrl+C 停止')
  console.log('  --port <端口>        后台默认优先复用上次端口，0 表示重新分配')
  console.log('  --data-dir <目录>    独立服务、设置和会话，默认 ~/.trees，须在项目外')
  console.log('                       查看状态、调整权限或停止时请带上相同的 --data-dir')
  console.log('  --calls <次数>       可选的会话模型调用上限，默认不限次数')
  console.log('  --parallelism <数>   每个项目同时请求模型的上限，默认 4')
  console.log('  -h, --help           查看帮助')
  console.log('  -v, --version        查看版本')
}
function numeric(raw: string | undefined, fallback?: number) {
  if (raw === undefined) return fallback
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < 1) throw new TreesError('invalid_limit')
  return n
}
function profiles() {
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
      provider: process.env.TREES_PROVIDER || 'OpenAI 兼容',
      contextWindow: numeric(process.env.TREES_CONTEXT_WINDOW),
      maxTokens: numeric(process.env.TREES_OUTPUT_TOKENS) ?? 4096,
      maxBatchBytes: numeric(process.env.TREES_BATCH_BYTES),
    })
  }
  return list
}

const labels: Record<Access, string> = {
  locked: '只读（终端锁定） · 命令关闭',
  read: '只读 · 命令关闭',
  write: '可读写 · 命令关闭',
  shell: '可读写 · 本机命令逐条确认，可访问项目外内容',
  trusted: '已信任 · 可读写，直接执行本机命令',
}
function link(url: string) {
  console.log('请在五分钟内使用一次性链接打开工作台。链接可管理此服务中的所有项目，请勿分享。')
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
async function show(result: Result | undefined, noOpen = false) {
  if (!result) {
    console.log('Trees 后台未运行。')
    return
  }
  if (result.kind === 'error') throw new TreesError(result.code)
  if (result.kind === 'stopped') {
    console.log('Trees 后台及全部项目已停止。')
    return
  }
  if (result.kind === 'status') {
    console.log(
      'Trees ' +
        result.version +
        ' · PID ' +
        result.pid +
        ' · 127.0.0.1:' +
        result.port +
        ' · ' +
        result.projects.length +
        ' 个项目',
    )
    for (const project of result.projects)
      console.log(project.directory + ' · ' + labels[project.access])
    if (result.unavailable) console.log(result.unavailable + ' 个项目无法访问，请在工作台核对。')
    return
  }
  if (result.kind === 'workbench') console.log('Trees 工作台已就绪。可在网页添加项目、创建和管理会话。')
  else console.log('Trees · ' + result.directory + ' · ' + labels[result.access])
  if (result.switched === 'switched')
    console.log(
      result.kind === 'workbench' ? '已复用现有工作台，保留当前页面。' : '已在现有工作台中切换项目。',
    )
  else if (result.url) {
    if (result.switched === 'busy') console.log('工作台有未完成的操作，保留了当前窗口。')
    if (
      noOpen ||
      !process.stdout.isTTY ||
      result.switched === 'busy' ||
      !(await openBrowser(result.url))
    )
      link(result.url)
    else console.log('已请求浏览器打开工作台。如未打开，请运行 trees --no-open 获取链接。')
  }
  console.log('后台继续运行。用 trees --status 查看状态，trees --stop 停止全部项目。')
}
async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--internal-service') {
    const { worker } = await import('./background.ts')
    return worker()
  }
  const { values, positionals } = argumentsForCli()
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  if (values.version) return console.log(manifest.version)
  if (values.help) return help()
  const directories = [...(values.workspace ?? []), ...positionals]
  if (directories.length > 1) throw new TreesError('multiple_workspaces')
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 24 || (major === 24 && minor < 14)) {
    console.error('Trees 需要 Node.js ' + manifest.engines.node + '，当前为 ' + process.version)
    process.exitCode = 1
    return
  }
  const data = resolve(values['data-dir'] ?? resolve(homedir(), '.trees'))
  if (values.status || values.stop) {
    requireThat(
      !directories.length &&
        Object.keys(values).every(
          (key) => key === 'data-dir' || key === (values.status ? 'status' : 'stop'),
        ),
      'invalid_command',
    )
    const { run } = await import('./background.ts')
    return show(await run({ kind: values.stop ? 'stop' : 'status' }, data))
  }
  requireThat(
    [values['read-only'], values.write, values['allow-shell']].filter(Boolean).length <= 1,
    'invalid_permissions',
  )
  requireThat(
    !values['new-window'] || (!values['no-open'] && !values['single-workspace']),
    'invalid_command',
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
  const connections = profiles()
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
    return show(await run({ kind: 'workbench', ...options }, data, credentials), values['no-open'])
  }
  const open: Launch = {
    kind: 'open',
    ...options,
    target: projectPath(resolve(directory)),
    access,
  }
  if (!values['single-workspace']) return show(await run(open, data, credentials), values['no-open'])
  const { server, initial } = await startService({ data, open, credentials }, true, () => {})
  requireThat(initial, 'missing_workspace')
  console.log('Trees · ' + open.target.directory + ' · ' + labels[initial.access])
  link(server.openUrl)
  console.log((process.stdin.isTTY ? '按回车生成新的打开链接，' : '') + '按 Ctrl+C 停止独立服务。')
  if (process.stdin.isTTY) process.stdin.on('data', () => console.log(server.issue()))
  const stop = async () => {
    process.stdin.pause()
    try {
      await server.close()
    } catch {
      process.exitCode = 1
      console.error('保存状态待核对，重新打开会话检查进度。')
    }
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
export async function postinstall() {
  const { upgrade } = await import('./upgrade.ts')
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  return upgrade(resolve(homedir(), '.trees'), manifest.version)
}

if (import.meta.main) main().catch(report)
function report(error: unknown) {
  const code =
    error instanceof TreesError
      ? error.code
      : ((error as NodeJS.ErrnoException)?.code ?? 'startup_failed')
  const hints: Record<string, string> = {
    EADDRINUSE: '端口已占用。用 --port 0 自动选择其他端口。',
    EACCES: '请检查项目和数据目录的访问权限，或使用 --port 0 选择端口。',
    EPERM: '请检查当前环境是否允许访问项目和数据目录，并监听本机端口。',
    ENOENT: '找不到目录，请核对项目路径和数据目录。',
    workspace_required: '缺少项目目录。请写明路径，用 . 表示当前目录。',
    invalid_workspace: '请指定一个已存在的项目目录。',
    invalid_permissions: '只能选择 --read-only、--write、--allow-shell 中的一项。',
    invalid_command: '请检查命令组合。--status 和 --stop 仅可另加 --data-dir。',
    unsafe_control_socket: '本地控制入口异常，请检查数据目录的 run/control.sock。',
    unsafe_control_directory: '请核对数据目录下的 run 目录，它应为当前用户独占的真实目录。',
    unsafe_browser_logins: '请核对 run/browser.json，它应为仅当前用户可读写的独立文件。',
    invalid_browser_logins:
      '无法读取浏览器登录记录。移走数据目录中的 run/browser.json 后重新启动，原登录将失效。',
    overlapping_workspace: '已打开该目录的上级或子项目。请先在工作台关闭重叠项目。',
    protected_path: '不能打开受保护的目录。',
    terminal_required: '该目录存在终端只读锁定，请从锁定的原目录明确调整权限。',
    workspace_busy: '请先等待该项目执行完毕或暂停任务，再提高权限。',
    workspace_changed: '项目目录已被替换。请先关闭旧项目，核对路径后重新打开。',
    service_version_changed:
      '后台版本不同。等任务结束后运行 trees --stop，再重新启动。指定过 --data-dir 时请带上原参数。',
    service_options_changed:
      '端口、模型或额度与后台不同。请沿用原配置，或停止后台后再启动。独立配置可另指定 --data-dir。',
    unsupported_platform: '此平台请使用 --single-workspace 在前台运行。',
    control_failed: '未收到完整的后台响应，请用 --status 核对服务和项目状态。',
    multiple_workspaces: '一次只能指定一个项目目录。',
    data_in_workspace:
      '项目与 Trees 数据目录不能互相包含。可单独运行 trees，在网页添加具体的项目子目录。',
    unsafe_data_permissions: '请使用仅当前用户能访问的独立数据目录。',
    incomplete_environment: '请检查 TREES_MODEL、TREES_BASE_URL 和密钥设置。',
  }
  console.error('Trees 无法启动。' + (hints[code] ?? '运行 trees --help 查看用法。') + ' (' + code + ')')
  process.exitCode = 1
}
