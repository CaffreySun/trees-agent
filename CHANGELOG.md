# Changelog · 版本记录

This log starts with the 0.4.12 source snapshot. See the [English guide](./docs/guide/en.md) or [中文指南](./docs/guide/zh-CN.md) for setup and upgrade instructions.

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
