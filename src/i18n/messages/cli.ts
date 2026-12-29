import type { Message } from '../types.ts'

// Terminal output: `trees` help, status, startup and error hints, and the
// install/upgrade prompt. The workbench has its own namespaces.
const en = {
  'cli.help.usage':
    'trees [project directory] [--read-only | --write | --allow-shell] [--new-window | --no-open]',
  'cli.help.same': 'trees and trees-agent share the same options and background service.',
  'cli.help.intro':
    'trees starts or reuses the local workbench, where you add projects and create sessions in the browser. The current directory isn’t added automatically.',
  'cli.help.trust':
    'The workbench remembers projects you trust. Opening one allows reading and writing files and running local commands directly. Commands can reach files and network outside the project.',
  'cli.help.directory':
    'trees . opens the current directory; trees <directory> opens that project. Projects newly opened from the terminal start read-only; already-open ones keep their current permissions.',
  'cli.help.permissions':
    'Permission flags and --single-workspace need a directory, for example trees . --write.',
  'cli.help.readonlyNote':
    'Only open projects you trust. Even read-only mode saves sessions and lets the agent read project instructions and skills and send them to the model.',
  'cli.help.option.workspace':
    '  --workspace <directory> Project to open; passing a path directly also works',
  'cli.help.option.readOnly':
    '  --read-only             Lock this project as read-only; the browser can’t unlock it',
  'cli.help.option.write':
    '  --write                 Allow reading and writing this project’s files; commands stay off',
  'cli.help.option.allowShell':
    '  --allow-shell           Allow writing and confirm each local command; approved commands can reach files outside the project',
  'cli.help.option.newWindow': '  --new-window            Open another workbench window or tab',
  'cli.help.option.noOpen':
    '  --no-open               Print a one-time link without switching existing windows',
  'cli.help.option.status':
    '  --status                Show the background service, projects and permissions',
  'cli.help.option.stop': '  --stop                  Stop the background service and all its projects',
  'cli.help.option.single':
    '  --single-workspace      Standalone foreground service with only the starting project; stop with Ctrl+C',
  'cli.help.option.trustProject':
    '  --trust-project         With --single-workspace alone, trust this directory for this run. Allow writes, direct local commands and previously enabled plugins with your system permissions.',
  'cli.help.option.port': '  --port <port>           Reuse the last port by default; 0 picks a new one',
  'cli.help.option.dataDir':
    '  --data-dir <directory>  Separate service, settings and sessions; defaults to ~/.trees and must be outside the project',
  'cli.help.option.dataDirHint':
    '                          Pass the same --data-dir when checking status, changing permissions or stopping',
  'cli.help.option.calls':
    '  --calls <count>         Optional cap on model calls per session; unlimited by default',
  'cli.help.option.parallelism':
    '  --parallelism <count>   Maximum model requests per project at once, default 4',
  'cli.help.option.help': '  -h, --help              Show this help',
  'cli.help.option.version': '  -v, --version           Show the version',
  'cli.access.locked': 'Read-only (locked by terminal) · Commands off',
  'cli.access.read': 'Read-only · Commands off',
  'cli.access.write': 'Read/write · Commands off',
  'cli.access.shell':
    'Read/write · Confirm each local command; approved commands can reach outside the project',
  'cli.access.trusted': 'Trusted · Read/write and run local commands directly',
  'cli.opened': 'Trees · {directory} · {access}',
  'cli.status.notRunning': 'The Trees background service isn’t running.',
  'cli.status.stopped': 'Stopped the Trees background service and all projects.',
  'cli.status.header': {
    one: 'Trees {version} · PID {pid} · 127.0.0.1:{port} · {count} project',
    other: 'Trees {version} · PID {pid} · 127.0.0.1:{port} · {count} projects',
  },
  'cli.status.unavailable': {
    one: '{count} project can’t be accessed. Check it in the workbench.',
    other: '{count} projects can’t be accessed. Check them in the workbench.',
  },
  'cli.workbench.ready':
    'The Trees workbench is ready. Add projects and create or manage sessions in the browser.',
  'cli.workbench.reused': 'Reused the open workbench and kept the current page.',
  'cli.workbench.switched': 'Switched to this project in the open workbench.',
  'cli.workbench.busy': 'The workbench has unfinished operations, so the current window was kept.',
  'cli.workbench.browserOpened':
    'Asked the browser to open the workbench. If nothing opened, run trees --no-open to get a link.',
  'cli.workbench.background':
    'The background service keeps running. Use trees --status to check it and trees --stop to stop all projects.',
  'cli.link.hint':
    'Open the workbench with this one-time link within five minutes. The link can manage every project in this service, so don’t share it.',
  'cli.node.required': 'Trees needs Node.js {required}; the current version is {current}.',
  'cli.single.footer': 'Press Ctrl+C to stop the standalone service.',
  'cli.single.footerTty': 'Press Enter for a new open link, or Ctrl+C to stop the standalone service.',
  'cli.single.closeFailed': 'The save result needs checking. Reopen the session to check progress.',
  'cli.failed': 'Trees couldn’t start. {hint} ({code})',
  'cli.hint.fallback': 'Run trees --help to see usage.',
  'cli.hint.EADDRINUSE': 'Port already in use. Use --port 0 to pick another port automatically.',
  'cli.hint.EACCES': 'Check access to the project and data directory, or use --port 0 to pick a port.',
  'cli.hint.EPERM':
    'Check that this environment allows access to the project and data directory and can listen on a local port.',
  'cli.hint.ENOENT': 'Directory not found. Check the project path and data directory.',
  'cli.hint.workspace_required':
    'A project directory is missing. Give its path, or use . for the current directory.',
  'cli.hint.invalid_workspace': 'Choose a project directory that exists.',
  'cli.hint.invalid_single_trust':
    'Use --trust-project only with --single-workspace and no other permission flag.',
  'cli.hint.invalid_permissions': 'Choose only one of --read-only, --write or --allow-shell.',
  'cli.hint.invalid_command':
    'Check the option combination. --status and --stop only accept --data-dir as an extra option.',
  'cli.hint.unsafe_control_socket':
    'The local control endpoint is unsafe. Check run/control.sock in the data directory.',
  'cli.hint.unsafe_control_directory':
    'Check the run folder in the data directory; it must be a real folder reserved for the current user.',
  'cli.hint.unsafe_browser_logins':
    'Check run/browser.json; it must be a separate file readable and writable only by the current user.',
  'cli.hint.invalid_browser_logins':
    'Couldn’t read browser sign-in records. Move run/browser.json out of the data directory and start again; existing sign-ins will end.',
  'cli.hint.overlapping_workspace':
    'A parent or child of this directory is already open. Close the overlapping project in the workbench first.',
  'cli.hint.protected_path': 'A protected directory can’t be opened.',
  'cli.hint.terminal_required':
    'A terminal locked this directory as read-only. Change permissions explicitly from that original directory.',
  'cli.hint.workspace_busy':
    'Wait for the project’s running work to finish, or pause it, before raising permissions.',
  'cli.hint.workspace_changed':
    'The project directory was replaced. Close the old project, check the path and open it again.',
  'cli.hint.service_version_changed':
    'The background service runs another version. Wait for tasks to finish, run trees --stop, then start again. Pass the original --data-dir if you used one.',
  'cli.hint.service_options_changed':
    'The port, model or limits differ from the background service. Keep the original configuration, or stop the service and start again. A separate configuration can use its own --data-dir.',
  'cli.hint.unsupported_platform': 'On this platform, run in the foreground with --single-workspace.',
  'cli.hint.control_failed':
    'No complete reply from the background service. Check the service and projects with --status.',
  'cli.hint.multiple_workspaces': 'Only one project directory can be given at a time.',
  'cli.hint.data_in_workspace':
    'The project and the Trees data directory can’t contain each other. Run trees on its own and add a project subfolder in the browser.',
  'cli.hint.unsafe_data_permissions':
    'Use a separate data directory that only the current user can access.',
  'cli.hint.incomplete_environment': 'Check TREES_MODEL, TREES_BASE_URL and the key settings.',
  'cli.provider.default': 'OpenAI compatible',
  'cli.upgrade.noTerminal':
    'The Trees background service is running. Retry in an interactive terminal with --foreground-scripts, or run trees-agent --stop after tasks finish and install again.',
  'cli.upgrade.projects': { one: '{count} project', other: '{count} projects' },
  'cli.upgrade.confirm':
    '\nTrees {version} is running (PID {pid}, {projects}).\nAfter restart, available projects return in their original order; running tasks don’t continue automatically. Temporary keys and this authorization expire. Saved trust, sessions and settings are kept.\nStop the background service, install {next} and restart automatically?\nPress Y to confirm now, no Enter needed. Press N or Enter to cancel; no choice within 60 seconds cancels automatically. [y/N]\n',
  'cli.upgrade.timeout': 'Timed out waiting for confirmation. ',
  'cli.upgrade.cancelled':
    '\n{timeout}Cancelled the installation. The Trees background service is still running.\n',
  'cli.upgrade.confirmed': '\nConfirmed. Checking and stopping the running background service…\n',
  'cli.upgrade.stopping': 'The old background service stopped. Starting Trees {version}…',
  'cli.upgrade.restarted':
    'Trees {version} restarted automatically. Open workbenches reconnect on their own.',
  'cli.upgrade.busyError':
    'Trees has unfinished tasks, approvals or saves. The background service wasn’t stopped; handle them and install again.',
  'cli.upgrade.stoppedError':
    'Trees stopped, but the restart couldn’t be confirmed. Check with trees-agent --status; if it isn’t running, start it with trees-agent.',
  'cli.upgrade.changedError':
    'The Trees background service changed or came from another install location. Installation was cancelled; check with trees-agent --status.',
  'cli.upgrade.failedError':
    'Trees couldn’t finish upgrading. Check the background service with trees-agent --status, then install again.',
} as const

export type CliKey = keyof typeof en
const zhCN: Record<CliKey, Message> = {
  'cli.help.usage':
    'trees [项目目录] [--read-only | --write | --allow-shell] [--new-window | --no-open]',
  'cli.help.same': 'trees 和 trees-agent 的参数和后台相同。',
  'cli.help.intro': 'trees 启动或复用本机工作台，在网页添加项目、创建会话。不会自动打开当前目录。',
  'cli.help.trust':
    '网页会记住已信任的项目。打开后允许读写和直接执行本机命令。命令可访问项目外文件和网络。',
  'cli.help.directory':
    'trees . 打开当前目录，trees <目录> 打开指定项目。终端新开项目默认只读，已打开的沿用当前权限。',
  'cli.help.permissions': '项目权限参数和 --single-workspace 都需要指定目录，例如 trees . --write。',
  'cli.help.readonlyNote':
    '仅打开可信项目。只读也会保存会话，允许读取项目指令、技能并将内容发送给模型。',
  'cli.help.option.workspace': '  --workspace <目录>   指定要打开的项目，也可以直接传入路径',
  'cli.help.option.readOnly': '  --read-only          锁定本项目只读，网页无法解除锁定',
  'cli.help.option.write': '  --write              允许读写本项目文件，关闭命令',
  'cli.help.option.allowShell':
    '  --allow-shell        允许写入并逐条确认本机命令。获批命令可访问项目外内容',
  'cli.help.option.newWindow': '  --new-window         另开工作台窗口或标签页',
  'cli.help.option.noOpen': '  --no-open            只打印一次性链接，不切换现有窗口',
  'cli.help.option.status': '  --status             查看当前后台、项目与权限',
  'cli.help.option.stop': '  --stop               停止当前后台及其全部项目',
  'cli.help.option.single': '  --single-workspace   独立前台服务，只打开启动项目，按 Ctrl+C 停止',
  'cli.help.option.trustProject':
    '  --trust-project      仅用于 --single-workspace。本次信任指定目录，允许写入、直接运行本机命令及已启用的插件，具有当前系统用户的权限。',
  'cli.help.option.port': '  --port <端口>        后台默认优先复用上次端口，0 表示重新分配',
  'cli.help.option.dataDir': '  --data-dir <目录>    独立服务、设置和会话，默认 ~/.trees，须在项目外',
  'cli.help.option.dataDirHint':
    '                       查看状态、调整权限或停止时请带上相同的 --data-dir',
  'cli.help.option.calls': '  --calls <次数>       可选的会话模型调用上限，默认不限次数',
  'cli.help.option.parallelism': '  --parallelism <数>   每个项目同时请求模型的上限，默认 4',
  'cli.help.option.help': '  -h, --help           查看帮助',
  'cli.help.option.version': '  -v, --version        查看版本',
  'cli.access.locked': '只读（终端锁定） · 命令关闭',
  'cli.access.read': '只读 · 命令关闭',
  'cli.access.write': '可读写 · 命令关闭',
  'cli.access.shell': '可读写 · 本机命令逐条确认，可访问项目外内容',
  'cli.access.trusted': '已信任 · 可读写，直接执行本机命令',
  'cli.opened': 'Trees · {directory} · {access}',
  'cli.status.notRunning': 'Trees 后台未运行。',
  'cli.status.stopped': 'Trees 后台及全部项目已停止。',
  'cli.status.header': 'Trees {version} · PID {pid} · 127.0.0.1:{port} · {count} 个项目',
  'cli.status.unavailable': '{count} 个项目无法访问，请在工作台核对。',
  'cli.workbench.ready': 'Trees 工作台已就绪。可在网页添加项目、创建和管理会话。',
  'cli.workbench.reused': '已复用现有工作台，保留当前页面。',
  'cli.workbench.switched': '已在现有工作台中切换项目。',
  'cli.workbench.busy': '工作台有未完成的操作，保留了当前窗口。',
  'cli.workbench.browserOpened': '已请求浏览器打开工作台。如未打开，请运行 trees --no-open 获取链接。',
  'cli.workbench.background': '后台继续运行。用 trees --status 查看状态，trees --stop 停止全部项目。',
  'cli.link.hint': '请在五分钟内使用一次性链接打开工作台。链接可管理此服务中的所有项目，请勿分享。',
  'cli.node.required': 'Trees 需要 Node.js {required}，当前为 {current}',
  'cli.single.footer': '按 Ctrl+C 停止独立服务。',
  'cli.single.footerTty': '按回车生成新的打开链接，按 Ctrl+C 停止独立服务。',
  'cli.single.closeFailed': '保存状态待核对，重新打开会话检查进度。',
  'cli.failed': 'Trees 无法启动。{hint} ({code})',
  'cli.hint.fallback': '运行 trees --help 查看用法。',
  'cli.hint.EADDRINUSE': '端口已占用。用 --port 0 自动选择其他端口。',
  'cli.hint.EACCES': '请检查项目和数据目录的访问权限，或使用 --port 0 选择端口。',
  'cli.hint.EPERM': '请检查当前环境是否允许访问项目和数据目录，并监听本机端口。',
  'cli.hint.ENOENT': '找不到目录，请核对项目路径和数据目录。',
  'cli.hint.workspace_required': '缺少项目目录。请写明路径，用 . 表示当前目录。',
  'cli.hint.invalid_workspace': '请指定一个已存在的项目目录。',
  'cli.hint.invalid_single_trust':
    '--trust-project 仅可与 --single-workspace 配合使用，且不能同时指定其他权限参数。',
  'cli.hint.invalid_permissions': '只能选择 --read-only、--write、--allow-shell 中的一项。',
  'cli.hint.invalid_command': '请检查命令组合。--status 和 --stop 仅可另加 --data-dir。',
  'cli.hint.unsafe_control_socket': '本地控制入口异常，请检查数据目录的 run/control.sock。',
  'cli.hint.unsafe_control_directory': '请核对数据目录下的 run 目录，它应为当前用户独占的真实目录。',
  'cli.hint.unsafe_browser_logins': '请核对 run/browser.json，它应为仅当前用户可读写的独立文件。',
  'cli.hint.invalid_browser_logins':
    '无法读取浏览器登录记录。移走数据目录中的 run/browser.json 后重新启动，原登录将失效。',
  'cli.hint.overlapping_workspace': '已打开该目录的上级或子项目。请先在工作台关闭重叠项目。',
  'cli.hint.protected_path': '不能打开受保护的目录。',
  'cli.hint.terminal_required': '该目录存在终端只读锁定，请从锁定的原目录明确调整权限。',
  'cli.hint.workspace_busy': '请先等待该项目执行完毕或暂停任务，再提高权限。',
  'cli.hint.workspace_changed': '项目目录已被替换。请先关闭旧项目，核对路径后重新打开。',
  'cli.hint.service_version_changed':
    '后台版本不同。等任务结束后运行 trees --stop，再重新启动。指定过 --data-dir 时请带上原参数。',
  'cli.hint.service_options_changed':
    '端口、模型或额度与后台不同。请沿用原配置，或停止后台后再启动。独立配置可另指定 --data-dir。',
  'cli.hint.unsupported_platform': '此平台请使用 --single-workspace 在前台运行。',
  'cli.hint.control_failed': '未收到完整的后台响应，请用 --status 核对服务和项目状态。',
  'cli.hint.multiple_workspaces': '一次只能指定一个项目目录。',
  'cli.hint.data_in_workspace':
    '项目与 Trees 数据目录不能互相包含。可单独运行 trees，在网页添加具体的项目子目录。',
  'cli.hint.unsafe_data_permissions': '请使用仅当前用户能访问的独立数据目录。',
  'cli.hint.incomplete_environment': '请检查 TREES_MODEL、TREES_BASE_URL 和密钥设置。',
  'cli.provider.default': 'OpenAI 兼容',
  'cli.upgrade.noTerminal':
    'Trees 后台正在运行。请在交互终端加 --foreground-scripts 重试，或确认任务结束后运行 trees-agent --stop 再安装。',
  'cli.upgrade.projects': '{count} 个项目',
  'cli.upgrade.confirm':
    '\nTrees {version} 正在运行（PID {pid}，{projects}）。\n重启后按原顺序恢复可用项目，不自动继续任务。临时密钥和本次授权失效，保留已保存的信任、会话和设置。\n停止后台、安装 {next} 并自动重启？\n按 Y 立即确认，无需回车。按 N 或回车取消，60 秒内未选择自动取消。[y/N]\n',
  'cli.upgrade.timeout': '等待确认超时，',
  'cli.upgrade.cancelled': '\n{timeout}已取消安装，Trees 后台未停止。\n',
  'cli.upgrade.confirmed': '\n已确认，正在核对并停止原后台…\n',
  'cli.upgrade.stopping': '原后台已停止，正在启动 Trees {version}…',
  'cli.upgrade.restarted': 'Trees {version} 已自动重启。已登录的工作台会自动重连。',
  'cli.upgrade.busyError': 'Trees 有未完成的任务、审批或保存操作。后台未停止，请处理后重新安装。',
  'cli.upgrade.stoppedError':
    'Trees 已停止，无法确认重启成功。请用 trees-agent --status 检查，未运行时用 trees-agent 启动。',
  'cli.upgrade.changedError':
    'Trees 后台已更换或来自其他安装目录。已取消安装，请用 trees-agent --status 核对。',
  'cli.upgrade.failedError': 'Trees 无法完成升级。请运行 trees-agent --status 核对后台，再重试安装。',
}

export const cli = { en, zhCN }
