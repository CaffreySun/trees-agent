# Changelog · 版本记录

This log starts with the 0.4.12 source snapshot. See the [English guide](./docs/guide/en.md) or [中文指南](./docs/guide/zh-CN.md) for setup and upgrade instructions.

## 0.4.13-preview.25 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.25`

- docs(web): document restored opening page logo and welcome heading (#27)
- fix(web): restore project logo and welcome heading on the opening page (#27)

### Changes for users · 用户可见的变化

### Changes for users · 用户可见的变化

- The new session page and project home once again show the project logo and a welcome heading above the single message input: **New session** from the sidebar **+**, **Start with a conversation** on the project home with an available model, **Connect your model** without one, and the untrusted-workspace notice when the workspace isn’t authorized. The page still has no session name, first-task label, path or permission row, Create/Cancel buttons or form card. (#27)
- 新建会话页和项目首页在单一输入框上方恢复项目 logo 与欢迎标题：从侧栏「+」进入为「新建会话」，项目首页已有可用模型为「从一个会话开始」、没有可用模型为「连接你的模型」，未信任工作区显示未授权说明。页面仍没有会话名称、首条任务标签、项目路径与权限行、创建/取消按钮或表单卡片。（#27）

## 0.4.13-preview.24 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.24`

- docs(web): clarify new session attachments and naming priority (#26)
- docs(web): document the single-input new session page and #26 checks (#26)
- feat(web): use a single composer input on the new session page (#26)

### Changes for users · 用户可见的变化

### Changes for users · 用户可见的变化

- The new session page and project home are now a single message input matching the conversation composer. The session name and first-task fields, project path and permission row, Create/Create and send/Cancel buttons and form card are gone. Press Enter or the send arrow to create a session (named from the first attachment name when attachments are present, otherwise from the first 28 characters of the first message line) and send the first message; empty input can’t be sent, attachments alone work, and drafts stay per workspace. Refreshing or restoring in another window returns to the previous session or project home. (#26)
- 新建会话页和项目首页改为与对话输入框一致的单一输入框：去掉会话名称、首条任务标签、项目路径与权限行、创建/创建并发送/取消按钮和表单卡片。按 Enter 或发送箭头即创建会话（名称有附件时取首张附件名，否则取首条消息首行前 28 个字符）并投递首条消息；空内容不能发送，只发附件也可以，草稿按工作区保留。刷新或其他窗口恢复仍回到原会话或项目首页。（#26）

## 0.4.13-preview.23 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.23`

- docs(server): fix deleteBranch inline code quoting (#24)
- docs(verification): record issue #24 branch deletion checks (#24)
- docs(verification): record issue #25 slow-shift checks (#25)
- fix(web): keep moved-button guard after slow queue actions (#25)
- feat(web): add branch deletion with running-branch confirmation (#24)

### Changes for users · 用户可见的变化

### Changes for users · 用户可见的变化

- Branches can now be deleted individually from Branch actions with a confirmation that names the branch and impact. Child branches remain, shared records and historical references stay readable, and deleting the start branch shifts the start to the earliest remaining branch. Deleting a running branch shows a separate reminder and requires confirming **Stop and delete**; cancelling changes nothing. Archives, read-only projects and the last remaining branch are protected. (#24)
- 可以在「分支操作」中单独删除分支，确认窗口写明分支名和影响。子分支保留，共享记录和历史引用仍可回查；删除起始分支时起始分支顺延到最早仍存在的分支。运行中的分支会额外提醒并要求确认「停止并删除」，取消不改变状态；归档会话、只读项目和仅剩一条分支时不能删除。（#24）
- Slow compression status queries no longer let the next click or tap trigger the retry or cancel button that shifted into the clicked spot: the queue keeps its moved-button guard for 500 ms after the clicked control leaves as well. (#25)
- 压缩状态查询返回较慢时，移位到原点击位置的重试或取消按钮不会被紧接着的点击或触摸误触：队列在按钮离开原位后同样保持 500 毫秒的移位防护。（#25）

## 0.4.13-preview.22 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.22`

- docs(verification): record issue #23 flaky CI checks (#23)
- test(web): stabilize compression touch and query timing checks (#23)

## 0.4.13-preview.21 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.21`

- docs(guide): describe the shared new session page layout (#22)
- docs(verification): record issue #22 regression checks (#22)
- fix(web): render the new session page with the project home layout (#22)

### Changes for users · 用户可见的变化

- The new session page now shares the project home layout: the page has no border, rounded corners or shadow, and shows the same project icon, path and form. Only the title and the Cancel button differ. (#22)
- 新建会话页与项目首页使用同一版式：整页没有边框、圆角和投影，显示相同的项目图标、路径和表单，只在标题和「取消」按钮上有差别。（#22）

## 0.4.13-preview.20 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.20`

- docs(server): clarify custom connection contextWindow wording (#21)
- docs(verification): record issue #21 regression checks (#21)
- fix(pi): apply matched reference window to context capacity (#21)

### Changes for users · 用户可见的变化

- Custom models without a configured context window now use a matching local preset's reference window for context usage, automatic omission, automatic compression and capacity limits while still showing the reference source; fields sent to providers stay unchanged. (#21)
- 未填写上下文窗口的自定义模型在匹配到本地同名预设后，界面用量、自动省略、自动压缩和容量判断使用同一参考窗口并仍标明来源；发给服务商的请求字段保持不变。（#21）

## 0.4.13-preview.19 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.19`

- test: cover Windows path errors and skip the POSIX permission warning check
- test(web): align sidebar, MCP and timeout checks with the released limits
- test(mcp): make the isolation checks use invalid commands now that relative commands are allowed
- test(mcp): isolate the legacy entries by an invalid command after credential scanning ended
- test(mcp): follow redirects in the HTTP auth check
- test(mcp): align stdio client checks with inherited environment and error detail
- style: format the merged MCP edits
- test(mcp): import TreesError in the SSE transport checks
- test(mcp): close the relative cwd test after the merge
- fix(policy): drop the removed allowRemoteHttp argument from endpoint()
- fix(mcp): 放开 stdio 运行环境、本地命令与 HTTP/SSE 传输限制
- fix(sdk): follow links and relax permission checks in data and plugins
- fix(sdk): allow editing custom connection addresses in the workbench
- fix(sdk): allow editing preset service addresses in the workbench
- fix(trust): 放开 MCP 请求头与认证方案、相对工作目录和旧配置限制 (#19)
- fix(sdk): relax workspace nesting, permission upgrades and file/preset/sidebar limits
- docs(standards): record the second-round release decisions
- fix(trust): 放开端点与凭据限制并持久化模型密钥 (#19)
- test(sdk): verify data directory placement from its own test
- docs: document full environment inheritance for commands (#20)
- fix(sdk): allow data directories inside projects and relax workspace prompt
- fix(sdk): hand the user's full environment to commands and the service (#20)
- docs(standards): pass TREES_API_KEY through; drop the never-transmit-secrets prompt line
- docs(standards): keep data directory identity, drop data/workspace separation
- docs(verification): record issue #18 file access regressions
- fix(sdk): open trusted project file access and links (#18)
- docs(standards): do what the user chose; stop guarding the user from themselves
- docs(standards): stop screening MCP credential literals
- fix(policy): 放宽自定义模型与 MCP 地址限制 (#19)
- docs(sdk): record environment inheritance and issue #20 regression checks
- fix(server): inherit user umask and command environment for trusted projects (#20)
- docs(standards): release every restriction on trusted projects
- docs(standards): record what trusting a project grants
- docs(verification): record issue #17 regression checks (#17)
- test(web): verify new session page reload returns to the previous session (#17)
- fix(web): open new sessions in the main reading area (#17)

### Changes for users · 用户可见的变化

- New sessions now open in a page in the main reading area instead of a modal dialog. The sidebar stays available, Cancel returns to the previous session and branch, and the page shares drafts with the project home. (#17)
- 新建会话改在主阅读区页面中打开，不再弹出模态窗口。侧栏保持可用，取消回到进入前的会话和分支，项目首页与新建会话页共用同一份草稿。（#17）
- Custom model and MCP addresses can now use HTTP on any host (including LAN), any port, query strings and URL credentials (sent as a Basic Authorization header), and keyless model connections no longer require a loopback address. 自定义模型与 MCP 地址可以使用任意主机（含局域网）的 HTTP、任何端口、查询参数和地址里的账号密码（改为 Basic 认证头发送），免密模型连接也不再要求回环地址。
- MCP definitions no longer reject plaintext credentials in names, addresses, arguments, environment variables, headers or imports; `env` accepts any valid variable name and credential echoes in server replies are kept. Model keys can be reused across endpoints and may appear in addresses or names. MCP 定义不再拒收名称、地址、参数、环境变量、请求头和导入内容里的明文凭据；`env` 可取任意合法变量名，服务回复里的凭据字样也照常保留。模型密钥可在不同地址间复用，也可出现在地址或名称中。
- Remembered model connections now save their API key in the local settings file (0600) and stay usable after a restart; temporary connections still keep keys in memory only. 记住的模型连接会把密钥保存在本机设置文件（0600）中，重启后仍可使用；临时连接的密钥仍只留在内存。
- MCP requests now forward user-written headers such as Authorization, Cookie and Origin as written, accept any non-control characters in Bearer tokens, and resolve relative working directories from the project root. Invalid saved definitions show a format error and can be replaced by import. MCP 请求会原样转发用户自写的 Authorization、Cookie、Origin 等请求头，Bearer 令牌除控制字符外不再限制字符集，相对工作目录按项目根解析。无效的已保存配置只提示格式错误，可由导入替换。
- Parent and child project folders can now be opened at the same time, each with its own permissions. A terminal read-only lock applies only to that directory, and the sidebar lists and pins any number of branches in a session.
- Raising a project's permissions takes effect immediately even while a task is running. The current model response keeps the tools it started with, and new permissions apply from the next round.
- `write` can overwrite a file that has not been read on the branch; `edit` and `append` still require a prior read with an accurate error code and keep version checks for changes from other branches or windows.
- Existing connections, custom and preset alike, can now change their service address in Edit model while keeping the key and connection name. Preset models can use a custom reasoning protocol and a context window or output reserve larger than the built-in catalog values, and model addresses accept HTTP or HTTPS without requiring HTTPS or loopback.
- 父子项目目录可以同时打开并各自独立授权。终端的只读锁只作用于被锁定的目录；侧栏展开后列出会话的全部分支，可以置顶任意数量。
- 运行中也可以立即提高项目权限：当前已发出的模型响应沿用本轮工具集，新权限从下一轮请求起生效。
- `write` 可以直接覆盖尚未读取的文件；`edit` 和追加仍要求先读取，错误码和提示更准确，并继续核对已读文件是否被其他分支或窗口修改。
- 已有连接（自定义和预设）可在「编辑模型」中修改服务地址，保留原密钥和连接名称。预设模型可以使用自定义思考协议，以及超过内置目录值的上下文窗口和输出预留；模型地址接受 HTTP 或 HTTPS，不强制 HTTPS 或本机回环。
- Local stdio MCP servers now inherit the user's complete environment, run the configured command and arguments directly (including relative commands and `npx` with the user's npm configuration and cache), use the project root by default, allow explicit `.cmd`/`.bat` files on Windows, and report exit status and stderr summaries. MCP definitions are no longer restricted to one public registry package for `npx`. 本地 stdio MCP 服务继承用户完整环境，直接按配置的命令和参数启动（含相对命令和沿用用户 npm 配置与缓存的 `npx`），未配置工作目录时默认项目根，Windows 允许显式 `.cmd`/`.bat`，失败时显示退出码和标准错误摘要；MCP 定义不再要求 `npx` 只能对应一个公共仓库包。
- MCP HTTP and legacy SSE transports follow up to 10 same-host redirects, forward `Authorization` only to the same origin, accept any same-origin HTTP(S) POST endpoint for legacy SSE, and include HTTP status and `Location` in failures; session ID validation is relaxed. 旧式 SSE 接受任意同源 HTTP(S) POST 端点与查询串，HTTP 与 SSE 传输最多跟随 10 次同主机重定向，`Authorization` 只向同源转发，失败信息带上状态码与位置，会话号限制也相应放宽。
- Trusted projects can save and edit stdio MCP definitions without command permission and view, edit, disable or remove definitions in read-only projects; testing and enabling still require write access and, for stdio, command permission. MCP call tool prompts no longer prohibit sending credentials. 已信任项目未开命令时可保存和编辑本地 MCP 定义，只读项目也可查看、编辑、停用或移除定义；测试与启用仍需要可写权限（本地服务还需要命令权限）。调用 MCP 工具的提示不再禁止发送凭据。

## 0.4.13-preview.18 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.18`

- fix(deps): update ws to 8.23.4
- docs(verification): point issue #16 checks at the follow-up candidate
- fix(sdk): follow project control links outside the project (#16)
- docs(verification): record issue #16 control file link checks
- fix(sdk): read linked control files in trusted projects (#16)

### Changes for users · 用户可见的变化

- Trusted project control files (`AGENTS.md`, project skills and `.trees/settings.json`) can now be symbolic or hard links; Trees follows them to their target, including targets outside the project folder, as other coding agents do for project instructions. Saving a project default updates the link target. 已信任项目的控制文件（`AGENTS.md`、项目技能和 `.trees/settings.json`）可以是符号链接或硬链接；Trees 按解析后的目标读写，链接可以指向项目目录外的文件，与其他编程 Agent 对项目指令的处理一致；保存项目默认模型时更新链接指向的目标。
- Trusted projects create new files and directories with the user's `umask`, matching the standalone foreground service, and commands inherit the user's complete environment, including model key variables such as `TREES_API_KEY` and `TREES_KEY_*`; data directories and private records remain explicitly owner-only. 已信任项目新建的文件和目录按用户原有 `umask` 创建（与独立前台一致）；已启用命令的子进程继承用户的完整环境，包括 `TREES_API_KEY`、`TREES_KEY_*` 等模型密钥变量；数据目录与私有记录仍显式限制为仅当前用户可访问。
- Trusted projects no longer restrict file tools by credential filename, hard-link count, workspace containment or protected control directories (`AGENTS.md`, `.agents`, `.trees`, `.git`). Symbolic skill directories, global control files, the data directory and its subdirectories follow links, and session directories and databases may be symbolic or hard links. Loose permissions on data directories, subdirectories and private records produce `chmod 700`/`chmod 600` warnings instead of blocking. Plugins are discovered and imported through symbolic links, copied completely (including `.bin` and `.package-lock.json`), accept npm tags and ranges, and allow sources inside the data directory unless the copy would recurse. Reads over 16 MiB return the requested line range while writes keep the 16 MiB limit. The data directory may sit inside a project or be opened as a project; Git can track its files and file tools can read and write them directly. Workspace and command instructions describe project root, lookup and consequences without forbidding secret transmission or requiring prior authorization in the prompt. 已信任项目的文件工具不再按凭据文件名、硬链接数、工作区包含关系或控制目录（`AGENTS.md`、`.agents`、`.trees`、`.git`）拦截；符号链接技能目录、全局控制文件、数据目录及其子目录跟随链接，会话目录和数据库可为符号链接或硬链接；数据目录、子目录和私有记录权限过宽时只提示 `chmod 700` 或 `chmod 600` 而不阻止；插件发现与导入支持符号链接并完整复制包内容（包括 `.bin` 和 `.package-lock.json`），npm 来源接受标签与范围，数据目录内的独立来源也可导入；超过 16 MiB 的文件按请求的行范围读取，写入仍保留 16 MiB 上限。数据目录可以放在项目里或作为项目打开，Git 会跟踪其中的数据，文件工具也能直接读写，由用户自行判断。工作区与命令指引只描述项目根目录、查找方式和影响，不再在提示词中要求永不传输密钥或先取得授权。

## 0.4.13-preview.17 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.17`

- test(server): resolve project fixtures to native paths on Windows (#15)
- fix(sdk): resolve Windows short paths consistently for files and worktrees (#15)
- fix(server): bind private reads to checked files and combine recent file checks (#15)
- ci(windows): exercise private records, upgrades and link behavior on pushes and pull requests (#15)
- fix(server): verify private replacements and reuse the checked read within one update (#15)
- fix(server): enforce private access for trust, workbench and browser records (#15)
- test(windows): exercise link protections without symlink privileges (#15)
- fix(server): create and verify private Windows records with owner access (#15)
- fix(cli): handle interrupts before announcing the standalone service (#14)
- test(web): wait for the sent draft to enter history after compression (#14)
- test(web): await both outcomes before checking partial upload failures (#14)
- fix(sdk): signal Windows command groups with the same Bash builtin (#14)
- test(runtime): cover independent plugin results while branches share a turn (#14)
- fix(sdk): stop the isolated Git Bash process group on Windows (#14)
- test(integration): close session stores before removing Windows fixtures (#14)
- test(sdk): verify file links and pagination limits independently (#14)
- fix(core): preserve schema diagnostics for native tool calls (#14)
- docs(runtime): explain turn execution, tool permissions and upgrade behavior (#14)
- refactor(core): execute model turns and schedule tool calls in Trees (#14)
- fix(sdk): avoid empty read pages and partial UTF-8 output (#14)
- feat(sdk): own workspace file and Bash tools in Trees (#14)
- refactor(core): define the turn-scoped Trees tool contract (#14)

### Changes for users · 用户可见的变化

- Trees now runs each model turn and its tools in Core. Existing sessions, plugin snapshots, queued messages and model configurations remain usable. On Windows, local commands run in Bash from Git for Windows.
- Trees Core 统一执行模型响应和工具调用，沿用原有会话、插件快照、排队消息和模型配置。Windows 的本机命令使用 Git for Windows 自带的 Bash。

## 0.4.13-preview.16 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.16`

- fix(deps): update the bundled minimatch to 11.0.25

## 0.4.13-preview.15 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.15`

- fix(web): preserve project plugin prompts when another window opens the first session (#13)
- fix(handsight): flush acknowledged writes when the Windows host exits unexpectedly (#13)
- feat(handsight): read long memories, wait for shutdown and document installation (#13)
- test(workflow): replay each revision with its own executable plugin examples (#13)
- fix(handsight): keep unchanged memory actions valid when a competing edit is rejected (#13)
- test(plugins): race a model tool and an interactive command on one branch (#13)
- feat(examples): connect project memory to a local Handsight service through the public plugin API (#13)
- fix(web): identify a failing plugin when names collide (#13)
- test(plugins): keep version rollback reproduction independent of example paths (#13)
- fix(plugins): return unavailable destinations and scope read warnings to current views (#13)
- fix(web): release plugin interactions on page exit and return target project (#13)
- fix(sdk): serialize plugin writes and protect active interactions during reload (#13)
- feat(cli): allow explicit project trust for one standalone run (#13)
- test(web): wait for confirmed plugin switch changes (#13)
- fix(web): preserve message structure and plugin interaction versions (#13)
- fix(plugins): dispatch result-only card actions on the originating branch (#13)
- docs(plugins): explain project activation, author APIs and the board example (#13)
- fix(sdk): release blocked requests when a plugin is disabled (#13)
- test(service): verify project plugin grants and revocation across windows (#13)
- feat(web): integrate plugin settings, workbench views and handoffs (#13)
- fix(core): distinguish interrupted checks and verify plugin recovery (#13)
- feat(sdk): refresh plugin rows and verify the end-to-end author API (#13)
- fix(sdk): revoke stale plugin instances and cover package recovery (#13)
- feat(sqlite): read plugin state without opening sessions (#13)
- feat(examples): demonstrate upgrading a branch checklist to a custom board (#13)
- feat(sdk): connect local plugins to tools, views and user-confirmed actions (#13)
- feat(sdk): manage plugin snapshots and trusted project instances (#13)
- feat(core): track plugin state across forks and guard tool execution (#13)
- feat(protocol): define plugin views and user interactions (#13)
- feat(protocol): define shared and project plugin management (#13)

### Changes for users · 用户可见的变化

- Import trusted local plugins, choose versions per project and add commands, model tools and workbench views. Review a prepared task in a separate draft before sending it to a branch. (#13)
- Standalone workbenches can explicitly trust one directory for the current run with `--single-workspace --trust-project`. 独立前台可显式信任本次打开的项目，启用直接命令与已确认的插件。 (#13)
- 可导入受信任的本机插件，在各项目分别选用版本，扩展命令、模型工具和工作台界面。插件准备的分支任务由用户在独立草稿中核对并发送。(#13)
- The [Handsight example](./examples/plugins/handsight/README.md) saves selected text to project memory and offers read-only search to the agent. 可用独立插件把选区保存为项目记忆，再按关键词检索、插入草稿或准备分支任务。(#13)

## 0.4.13-preview.14 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.14`

- docs: explain commit status and protected release proof requirements (#12)
- ci: prove protected release fast-forwards before publishing (#12)
- ci: report verified release dispatches as commit statuses (#12)
- test(web): drain desktop refreshes after MCP approval decisions (#12)
- docs: clarify global grants and project MCP permissions (#12)
- fix: restrict workbench MCP requests to their own scope (#12)
- fix(web): type global MCP requests by route (#12)
- fix(web): restore search focus when the last MCP match disappears (#12)
- fix(web): explain global MCP limits and host restrictions in context (#12)
- fix(web): direct MCP resource setup to project settings (#12)
- test(web): reject stale MCP replies after forgetting credentials (#12)
- docs: define settings scope and record the regression checks (#12)
- fix: accept paired empty headers only for workspace discovery (#12)
- fix(web): reconcile MCP replies with concurrent settings refreshes (#12)
- test(web): close the restarted model service before fixture cleanup (#12)
- docs: list required settings scenario identifiers (#12)
- ci: require each settings scenario to pass exactly once (#12)
- test(web): identify each required settings scenario (#12)
- fix(web): keep skill names with their sources and clarify permission notices (#12)
- test(web): verify dialog context isolation and scoped feedback (#12)
- fix(web): isolate all global dialogs from workspace and conversation contexts (#12)
- fix(web): separate global MCP definitions from project connections and permissions (#12)
- docs: explain required checks and release rehearsal recovery (#12)
- docs(guide): explain global and project settings in both languages (#12)
- ci: require settings coverage and verify the release commit before publishing (#12)
- test(web): check model targets, permission changes and settings shortcuts (#12)
- fix(web): preserve restricted hosts and retire stale settings dialogs (#12)
- test(web): enforce global and project settings boundaries (#12)
- fix: isolate global settings and reusable MCP definitions from projects (#12)
- fix(web): separate global settings from explicitly scoped project panels (#12)

### Changes for users · 用户可见的变化

- Open **Project settings** from a project row or permission badge to review instructions and skills, change access, choose a project default model or connect MCP servers. **Settings** keeps shared preferences, model connections, reusable MCP definitions and sign-out available with or without an open project. (#12)
- 从项目行或权限标记打开「项目设置」，核对指令和技能、调整权限、选择项目默认模型或连接 MCP 服务。无论是否打开项目，「设置」都可管理通用偏好、模型连接和可复用的 MCP 定义，并提供退出或断开入口。（#12）

## 0.4.13-preview.13 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.13`

- 补充 OAuth 解锁状态与双窗口撤销回归记录（#11）
- 解锁原 OAuth 授权后清除同一目标的过期失败提示（#11）
- test(web): exercise legacy MCP isolation with real settings and import routes (#11)
- 记录 MCP 凭据、旧配置、工具权限与授权重试的旧版对照（#11）
- docs(mcp): describe legacy entry repair and credential rotation (#11)
- fix(web): isolate unsafe legacy MCP entries for explicit repair (#11)
- fix(mcp): quarantine unsafe saved targets and verify expired approvals (#11)
- 拒绝将 MCP 命令行凭据写入配置、预览和导出（#11）
- fix(web): retry failed MCP OAuth flows and restore focus after credential changes (#11)
- feat(protocol): identify unsafe legacy MCP entries for explicit repair (#11)
- fix(mcp): recheck full tool definitions before restoring grants (#11)
- docs(mcp): explain shared definitions, project grants and Edge setup (#11)
- test(sdk): cover MCP policy fingerprints across catalog refreshes
- fix(sdk): fingerprint the full MCP tool definition for policy checks
- feat(mcp): integrate safe imports, headers and isolated npx preparation (#11)
- feat(web): manage MCP services and preview content in branch drafts (#11)
- fix(sdk): distinguish ordinary MCP switches and locales from secret echoes
- fix(mcp): bundle static JSONC imports in the standalone CLI (#11)
- fix(mcp): accept underscored API headers and reject reserved names on import (#11)
- 联通项目凭据、OAuth 和旧式 SSE，清理关闭项目的失效凭据（#11）
- fix(sdk): preview text children of explicit MCP directories
- feat(mcp): import portable configurations and launch npm servers safely (#11)
- 按分支读取 MCP 资源与提示，刷新时中止旧审批和预览（#11）
- feat(sdk): secure MCP credentials and authorize remote HTTP and SSE sessions
- fix(sdk): initialize explicit legacy MCP SSE connections without probing
- 按目标与工具定义保存策略，管理 MCP 授权、读取和清理操作（#11）
- test(sdk): cover MCP content headers and Bearer echoes
- feat(sdk): discover, refresh and preview MCP resources and prompts
- 允许宿主指定 MCP 的 npm 下载缓存目录（#11）
- 按项目启用全局 MCP 定义，核验工具策略并记录每次决定（#11）
- 在 MCP 预注册授权请求中声明授权方地址（#11）
- 定义 MCP 配置、授权、能力预览和运行时接口（#11）
- docs: record MCP approval rendering and refresh regressions
- fix(web): hide reviewed approvals until the directory catches up (#10)
- fix(web): distinguish MCP names in approvals, settings and history (#10)
- docs: record repeatable MCP client regression cases
- fix(mcp): distinguish external tool errors from unsent requests
- fix(web): sync MCP validation, connection status and call notices (#10)
- feat(mcp): integrate project settings and per-call approval with branch tools
- fix(sdk): reject ambiguous MCP identifiers and lossy parameter headers
- fix(sdk): reject ambiguous MCP tool names and report unsupported results
- feat(sdk): connect MCP tools over stdio and Streamable HTTP
- feat(web): manage project MCP servers and review tool calls (#10)
- feat(mcp): define project settings and per-call approval contracts
- docs: record the acceptance findings and clarify clean Windows checkouts
- test(web): verify both click targets when compression controls move
- fix: reject ordinary errors carrying assertion codes during regression replay
- docs: assign issue ownership, independent acceptance and retrospectives
- test(web): verify the active branch before downloading a reloaded delivery
- test(web): match native paths in file suggestions and mentions
- fix: preserve JSX configuration when replaying a Web regression
- test(sdk): isolate session reordering after agent tool calls (#8)
- test: replay the same regression on two commits and reject unrelated failures
- test(web): verify attachment downloads from paged messages and delivery details (#7)
- test(web): target the current branch heading when switching branches
- chore: preserve LF in code and tests on Windows checkouts
- test(sidebar): check long titles, activity icons and pin hit targets (#5, #6, #9)
- test(attachments): isolate cross-branch forwarding replay (#7)

### Changes for users · 用户可见的变化

- Import and export MCP definitions, reuse them across projects, sign in with OAuth and set tool permissions per project. Preview resources and prompts in the current branch before sending. [Guide](./docs/guide/en.md#mcp-tools) · [#11](https://github.com/CaffreySun/trees-agent/issues/11)
- 支持导入导出和跨项目复用 MCP 配置，按项目登录、设置工具权限，在当前分支预览资源和提示模板后再发送。[使用说明](./docs/guide/zh-CN.md#mcp-工具) · [#11](https://github.com/CaffreySun/trees-agent/issues/11)

- Connect MCP servers per project over stdio or Streamable HTTP. Review each call and see its result in the requesting branch. [Guide](./docs/guide/en.md#mcp-tools) · [#10](https://github.com/CaffreySun/trees-agent/issues/10)
- 在项目中连接本地或远程 MCP 服务，逐次确认工具调用，在发起分支查看结果。[使用说明](./docs/guide/zh-CN.md#mcp-工具) · [#10](https://github.com/CaffreySun/trees-agent/issues/10)

## 0.4.13-preview.12 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.12`

- ci: verify macOS separately after preview publication
- docs: clarify file access when receiving a message by reference
- test: cover failed jobs, invalid file forks and excessive attachment lists (#6, #7)
- fix(web): keep downloadable files visible alongside paged message references (#7)
- test(workbench): verify pins across restarts, file downloads and Windows project aliases
- docs: map the three new acceptance scenarios and preserve the existing 106 checks
- docs: align sidebar, pinning and attachment behavior with both guides (#5–#9)
- test(sidebar): verify live status, cold reads, navigation and draft retention (#5, #6)
- docs: explain directory branch summaries and sidebar behavior
- feat(sidebar): browse branches and show session activity across workspaces
- test(attachments): cover handoff, host checks, limits and file-only fork tasks (#7)
- docs: describe workspace attachment forwarding and reference limits
- docs(web): describe attachment drafts and branch delivery previews (#7)
- feat(web): support attachments in branch messages and initial tasks (#7)
- fix(core): forward workspace attachments with branch messages and fork tasks
- feat(workbench): persist session and branch pins without changing activity order (#9)
- test(sdk): close SQLite handles before cleaning up Windows fixtures

### Changes for users · 用户可见的变化

- Expand other sessions in the sidebar and see running, waiting and failed branches together. 左栏可展开其他会话，查看分支的执行、等待和异常状态。手动展开的列表在切换项目或会话后保留。（#5、#6）
- Attach files to branch messages and initial tasks. Agents can forward existing workspace attachments. 分支消息和首条任务支持图片与文件，也可只发附件。Agent 可转发当前工作区已有的附件。（#7）
- Pin sessions and branches across windows and restarts. Pins preserve the existing order within each group. 会话和分支可置顶，跨窗口同步，重启后保留。组内沿用原排序，置顶不改变恢复位置。（#9）

## 0.4.13-preview.11 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.11`

- test(web): scope sidebar branch heading wait to the page title
- fix(web): order sidebar sessions only by explicit user actions

### Changes for users · 用户可见的变化

- Sidebar sessions move only when you act: creating a session, sending a new message, creating a branch, manual compression, renaming, archiving or restoring. Agent replies, tool calls, status changes, automatic compression and opening a session or branch no longer change the order. Sidebar branches stay in creation order with the newest first, and switching branches no longer reorders them. 左侧栏会话按你最近一次主动操作排序：创建会话、发送新消息、创建分支、手动压缩、改名、归档或取消归档。Agent 回复、工具调用、状态变化、自动压缩以及打开会话或分支都不再改变顺序。侧栏分支按创建时间从新到旧排列，切换分支不再改变顺序。

## 0.4.13-preview.10 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.10`

- docs: note the branch identity fix in the pending changelog
- docs: require a branch for every change
- fix(pi): tell the model which conversation branch it is on

### Changes for users · 用户可见的变化

- The agent is told which conversation branch it is on: the system prompt includes the branch name and ID, the branch list marks the calling branch, and a new branch's first input notes that earlier records were inherited. 模型可以知道自己当前所在的会话分支：系统提示词带上分支名称和标识，分支列表标出调用分支自己，新分支的第一条输入说明前面的记录继承自来源分支。

## 0.4.13-preview.9 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.9`

- fix(web): load conversation history and results on scroll instead of paging

### Changes for users · 用户可见的变化

- Conversation history, source viewing and saved tool results load automatically as you scroll, without manual pagination controls. New messages and streaming output stay at the bottom instead of being cut off by a page, and **View new messages** appears only when new content arrives while you read above the bottom. 对话历史、查看原文和已保存的工具结果改为随滚动自动加载，不再显示手动分页控件。新消息和正在生成的输出始终保留在消息流末尾，不会被分页截断；「查看新消息」只在离开底部阅读且出现新内容时显示。

## 0.4.13-preview.8 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.8`

- docs: record the merged verification for worktree and split writes
- fix(agent): keep the truncation note for every model and validate append
- fix(agent): write to same-repository worktrees and extend files in parts

### Changes for users · 用户可见的变化

- File tools can read and write git worktrees of the same repository, so agents can keep working in a worktree they created. Other repositories, links leaving both directories and protected paths are still refused. 文件工具可以读写同一仓库的 Git worktree，Agent 可以在自己创建的 worktree 里继续修改文件。其他仓库、离开两处目录的链接和受保护路径仍被拒绝。
- `write` accepts `append` to extend a file in parts. A response cut off by the output limit is marked; continuing explains the cut-off, notes any calls that did not run and suggests writing large files in parts. 「写入」工具可以用 `append` 分段追加文件。因输出上限被截断的响应会留下标记，继续时说明这次截断和未执行的调用，并建议把大文件分次写入。

## 0.4.13-preview.7 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.7`

- test(web): pin the language of the separate browser profile in the sign-out test
- docs: note the English and Chinese interface in the pending changelog
- fix(web): show built-in provider labels in the model picker group and search
- fix(i18n): address review findings for receipts, provider labels, terminal preference and docs
- test(web): verify the English workbench and language switching; document the setting
- fix(i18n): use the same English term for compaction as the composer
- feat(i18n): localize the composer, queue, branch dialogs and tool call display
- feat(i18n): localize terminal, install prompt and generated text
- feat(i18n): localize workbench shell and conversation history
- feat(i18n): localize model, project and appearance settings screens
- fix(test): let Core use the pure i18n helpers in business tests
- fix(web): sync the active locale before rendering workbench text
- fix(test): allow web locale helper in business tests and pin their language
- feat(i18n): add language preference, shared message catalogs and language settings
- fix(web): show sent attachments above the message text

### Changes for users · 用户可见的变化

- The workbench, `trees` commands and install and upgrade prompts now support English and Simplified Chinese. By default the interface follows your system language: Simplified Chinese for Chinese, English otherwise. Choose **Follow system**, **简体中文** or **English** under Settings → Language. The choice is saved once for every project and also applies to terminal commands and install prompts. 工作台、`trees` 命令以及安装和升级提示支持英文与简体中文。默认跟随系统语言：中文系统显示简体中文，其余显示英文。可在「设置 → 语言」选择跟随系统、简体中文或 English，一次选择对所有项目和终端提示生效。
- Default names created by Trees, omission notes and default attachment names are written in the interface language at the time they are created. Saved messages, names and earlier content are not translated when you switch, and agent replies still follow the language of your request. 程序生成并保存的默认分支名、省略提示和默认附件名按创建时的界面语言写入；切换语言不会改动已保存的消息、名称和历史内容，Agent 回复仍跟随你提出请求时所用的语言。

## 0.4.13-preview.6 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.6`

- docs: note the shorter message queue heading in the preview changelog
- fix(web): simplify the queue heading to 消息队列
- docs: describe current storage, startup and model selection rules
- test(package): verify upgrade refusal and recovery of the active session and branch
- refactor(web): stop touching the retired tab credential on pairing
- fix(core): require a complete skill snapshot on delivery and restore
- fix(protocol): require a confirmed range for remote summary and omission requests
- refactor(server): require explicit remembered trust or a verified project decision
- fix(cli): require an explicit project for access flags and foreground mode
- fix(server): save the full workbench before upgrade instead of passing a fallback list
- refactor(server): use one guarded upgrade protocol and preserve browser logins
- refactor(core): enforce the same session entry boundary on write and restore
- refactor(storage): create the current session schema directly and drop migrations
- refactor(core): preserve configured call limits without inferring their origin
- refactor: use recorded tool names without historical aliases
- fix(web): show attachment details only on retryable message rows
- fix(skills): keep internal directory names out of unavailable draft labels
- test(release): keep pending changes with the first version that ships them
- test: distinguish event starts and capacity from check-in and attendance
- fix(skills): validate saved skill contents before session recovery
- fix(core): reject dangling execution and delivery receipts before recovery
- fix(web): restore the visible record when compression removes the page center
- fix(web): track the selected search result by record across refreshes
- fix(web): select the most recent session after deletion is reflected in the catalog
- fix(web): keep path separators and email suffixes literal in drafts
- fix(web): show filenames under failed messages before retry
- fix(web): keep search available and focus the drawer on open
- fix(web): keep suggestion selection in sync with keyboard focus
- fix(files): preserve permissions and attributes on staged replacements
- fix(skills): skip oversized files without blocking unrelated work
- fix(skills): match draft selections by source and directory
- docs: remove resolved items from the issue list and clarify search results
- docs: explain updated task, attachment and session behavior in both guides
- docs: specify session activity, input handling and recovery behavior
- fix(core): keep captured skill files out of the turn inspector
- fix(web): retain the first record when a short chat grows past one page
- fix(release): include pending changelog entries in the preview that ships them
- fix(web): label the continue action 继续
- docs(core): align queue overflow recovery with the confirmed delivery rules
- test(model): check invitation times and capacities as complete values
- fix(web): expose the active composer suggestion to assistive technology
- fix(web): prevent keyboard actions behind open sidebars
- fix(web): preserve the reading position when a chat page fills up
- fix(web): place the continue action beside its notice and label it 续集
- fix(web): refresh context segments when a response ends
- fix(web): refresh open searches as session records change
- fix(sdk): order sessions by conversation and catalog activity
- fix(web): retry a rejected attachment without disturbing the next draft
- fix(pi): retain shell exit codes across paged tool results
- fix(web): label a missing message receipt action as retry
- fix(core): show filenames for attachment-only search previews
- fix(core): identify matching response and tool fields in search results
- fix(core): reject dangling execution and delivery links on restore
- fix(web): open inline suggestions only at text boundaries
- fix(core): reuse finished summaries when a stop cannot be saved
- refactor(sdk): keep selected skill bodies in their own messages
- fix(core): keep uncommitted summary inputs out of session storage
- fix(sdk): acknowledge an external deletion only on a fresh read
- fix(sdk): stage and verify replacements before overwriting files
- fix(sdk): reject lossy UTF-8 edits before modifying a file
- fix(web): anchor mention edits to the cursor position
- fix(pi): include explicit mentions in summary and context requests
- fix(sdk): capture selected skill contents when accepting a message
- fix(web): distinguish consecutive drafts with empty message text
- fix(web): keep attachment order across uploads, removals and retries
- fix(web): preserve attachment drafts when the service version changes
- fix(web): upload new session attachments to the selected project
- fix(web): reuse unresolved branch actions on dialog retry
- fix(core): bind stop and session previews to outstanding manual jobs
- fix(web): preserve the confirmed compression range across delivery and retry
- docs: add reproducible steps and expected outcomes to Trees issues
- docs: keep the Trees issue list focused on current problems
- docs: reassess Trees findings with controls and group related causes
- docs: record 40 Trees review findings and verification steps

### Changes for users · 用户可见的变化

- The queue above the message box now shows “消息队列” and the number of waiting messages. 输入框上方的队列标题简化为「消息队列 · N 条」。
- Project permission flags and `--single-workspace` require a path. Use `trees . --write` for the current directory. 项目权限选项和 `--single-workspace` 需要明确指定目录。允许写入当前目录时用 `trees . --write`。
- Before restarting for an upgrade, Trees saves the open projects and your place. If the save fails, the service keeps running. 升级重启前先保存打开的项目和浏览位置。保存失败时取消升级，后台继续运行。
- Trees opens sessions in the current storage format only. Unsupported files are left untouched. Trees 只打开当前存储格式的会话。遇到不支持的格式会保留原文件，不自动迁移。
- Compression keeps the range you confirmed. Retrying a branch action after a lost receipt reuses its operation ID. A stale stop, archive or delete confirmation cannot cancel a replacement task. 压缩保留确认时的范围。分支操作丢失回执后原样重试会沿用原编号。之前打开的停止、归档或删除确认框不能取消后来新建的任务。
- Unfinished manual summaries keep their instructions in memory. If saving a stop fails, Trees reuses a completed summary when available. 未生效的手动摘要任务只在内存中保留选区、重点和接收分支。停止状态保存失败时，已有摘要可直接复用。
- Attachments stay with the intended project and keep their original order. Failed messages show filenames so you can retry the right message without changing your next draft. 附件上传到新会话所属的项目，发送顺序与添加顺序一致。可按文件名辨认失败消息，点「重试」会保留下一条草稿。
- Trees saves the selected skill text locally with each message. Editing a skill leaves one tag in the draft. Files larger than 1 MiB are skipped during skill discovery without blocking queued work. 所选技能的正文随消息保存在本地。技能更新后重选仍只有一个标签，超过 1 MiB 的技能文件会跳过，排队任务照常使用发送时的版本。
- Typing `/` or `@` right after Chinese text keeps it literal, and summaries preserve the identity of selected branches. 输入中文路径或邮箱时减少误触候选，生成摘要时能区分引用的同名分支。
- Session order tracks conversation activity. The search tool reports matching fields. Search results refresh without losing a matching selection. Paged command output shows the exit code. 会话顺序随对话更新。搜索工具返回命中字段。搜索结果刷新时仍会选中原来的命中记录。分页查看命令输出时也能看到退出码。
- New messages preserve your reading position. Open sidebars block keyboard actions on covered controls, and assistive technology can identify the highlighted suggestion. 新消息到达时保留阅读位置。键盘不能再触发侧栏遮住的控件，辅助功能可以识别高亮的候选项。
- File edits reject invalid UTF-8. Trees verifies replacement files before overwriting originals and copies access rules and extended attributes on macOS and Linux. 编辑工具拒绝改写无效的 UTF-8 文件。覆盖文件前先校验新内容，在 macOS 和 Linux 上同时复制访问规则和扩展属性。
- When reopening a session, Trees checks for missing execution and delivery records and verifies the saved text of selected skills. 重开会话时检查历史引用的执行和投递记录是否缺失，并核对随消息保存的技能正文。

## 0.4.13-preview.5 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.5`

- docs: describe compression commands, range confirmation and recovery
- fix(web): keep compression retries scoped and reconcile late receipts
- docs: explain language preferences and multilingual verification
- feat(agent): use English prompts and follow the requested output language
- docs: compare prompts across models and six user languages
- docs: compare prompt and reply languages on English conversation tasks
- docs: compare Chinese and English prompts on conversation tree tasks
- fix(web): prevent compression misclicks and sync operation results
- docs: record conversation branch names and Git disambiguation checks
- fix(agent): distinguish Trees conversation branches from Git
- docs: present Trees as a general AI agent and record conversation tests
- fix(agent): explain branch decisions and show conversation guidance when needed
- test(model): cover branch handoffs and fork history with natural language tasks
- fix(web): make compression queries read-only and re-confirm resubmission
- fix(core): mark current history against the calling branch’s turn input
- fix(web): guard compression submissions and range edits
- fix(web): split direct and custom compression commands

### Changes for users · 用户可见的变化

- Send **压缩** to summarize the current branch’s entire context. **自定义压缩** opens a dialog with all segments selected. Both commands keep your draft and attachments. 发送「压缩」直接为当前分支的全部上下文生成摘要。发送「自定义压缩」打开默认全选的弹窗，可调整范围和方式。两种命令都保留草稿和附件。
- Fixed accidental retries on double-click, unintended changes to the compression range after a restart, and stale progress notices that could block sending. 修复连续点击误触其他操作、服务重启后旧命令扩大压缩范围，以及迟到的进度提示阻止发送的问题。

- Trees now uses English for its built-in prompts and tool descriptions. It asks the agent to follow the language of your request unless you specify a language for a reply or deliverable. The workbench remains in Simplified Chinese. Trees 内置提示词和工具说明统一使用英文。Agent 默认跟随当前请求的语言，也可以分别指定回复和交付内容的语言。工作台仍为简体中文。

- Trees distinguishes conversation branches from Git branches. Update any explicit tool names in custom instructions. Trees 在提示词中区分会话分支和 Git 分支。自定义指令若直接点名工具，请按下表更新。旧会话可直接继续使用。

  | Previous name · 原名 | Current name · 新名 |
  | --- | --- |
  | `list_branches` | `list_trees_branches` |
  | `fork_tree` | `fork_trees_branch` |
  | `send_branch` | `send_to_trees_branch` |

- Clarified how the agent chooses a fork point, checks replies and reads long messages. Agent 现在能看到更明确的分叉、回信核对和长消息读取指引。
- Fixed how history searches identify the current branch’s input during a turn. 修正了工具调用期间查询历史时对本分支当轮输入位置的标记。

## 0.4.13-preview.4 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.4`

- docs: define workbench recovery and record restart and upgrade verification
- feat(workbench): restore open projects and the last branch after restart or upgrade

## 0.4.13-preview.3 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.3`

- test(web): identify the active branch by its main heading in attachment tests
- feat(web): paste screenshots and drop files into chat messages
- fix(ci): retry npm installs while the registry index catches up

## 0.4.13-preview.2 · Preview · 预览版

`npm install -g trees-agent@0.4.13-preview.2`

- ci: automate verified preview, RC and stable releases for Trees Agent

## 0.4.13-preview.1 · Preview · 预览版

- The npm preview uses the `preview` tag. 通过 `npm install -g trees-agent@preview` 安装预览版。
- Renamed `treesa` to `trees`. Update scripts that use the short command. `trees-agent` still works. 短命令由 `treesa` 改为 `trees`，请同步修改脚本。完整命令 `trees-agent` 仍可用。
- Adopted [Apache-2.0](./LICENSE) and added a package check for the license. 项目采用 Apache-2.0，安装测试会核对许可证。
- Retained license notices while stripping ordinary comments from the CLI bundle. 命令行安装包移除普通源码注释，保留许可声明。
- Added [feedback forms](https://github.com/CaffreySun/trees-agent/issues/new/choose) and [contribution guidelines](./CONTRIBUTING.md). 新增问题、建议与体验反馈表单和贡献指南。

## 0.4.12 · 2026-12-18

Changes since the 0.2.1 snapshot · 相对 0.2.1 的主要变化

- **Startup** · `treesa` opens the workbench. Use `treesa .` to open the current directory. 启动命令默认打开工作台，旧脚本若要打开当前目录请加上 `.`。
- **Trust** · The browser remembers trusted directories. Trust permits direct command execution. For a locked read-only project use `treesa . --read-only --single-workspace`. 网页会记住信任的目录，信任后可直接执行命令。上面的命令可锁定只读并只打开当前项目。
- **Tasks and upgrades** · Session calls are unlimited by default. Set `--calls` for a limit. Signed-in tabs can reconnect after an upgrade. 会话默认不限调用次数，可用 `--calls` 设置上限。升级后已登录页面可以自动重连。
- **Models and context** · Search models, edit gateway settings and inspect the current branch’s estimated context use. Expand tool rows to see results. 可搜索模型、编辑网关配置、查看分支上下文用量估算，展开工具记录核对结果。
