<h1 align="center"><img src="./src/web/icon.svg" width="34" alt=""> Trees Agent</h1>

<p align="center">
  <strong>Fork a conversation. Share the result.</strong>
</p>
<p align="center">
  <strong>English</strong> · <a href="./docs/readme/zh-CN.md" lang="zh-CN">简体中文</a>
</p>
<p align="center">
  <a href="#quick-start">Start</a> ·
  <a href="#try-a-fork">Example</a> ·
  <a href="#models">Models</a> ·
  <a href="#permissions-and-data">Permissions</a> ·
  <a href="#development">Dev</a>
</p>

Trees Agent is a coding agent that runs locally and opens in your browser. Say it just wrote the code for free shipping on orders of $50 or more. How can it design tests from the rule alone?

<picture>
  <source media="(max-width: 600px)" srcset="./docs/readme/branch-en-mobile.svg">
  <img src="./docs/readme/branch-en.svg" alt="A free shipping rule branches into implementation and boundary tests. The tests send one question back about an order of exactly $50.">
</picture>

**Fork at the requirement.** The new branch inherits the conversation up to that point. Both branches can keep working in parallel. Send the tricky case back as a message, then follow its source whenever you need the full discussion.

Branches share project files. The agent can also look up the history of other branches.

## Quick start

You'll need **Node.js 24.14.0+**, access to this repository and a model for your first conversation. Version 0.2.1 is available from source or a [local npm package](#install-the-cli). It hasn't been published to the public npm registry. The interface is in Simplified Chinese.

On macOS or Linux, start with an empty temporary project and a read-only lock. The service runs in the foreground.

```sh
git clone https://github.com/CaffreySun/trees-agent.git
cd trees-agent
npm ci
npm start -- --workspace "$(mktemp -d)" --read-only --single-workspace
```

Each run creates a new directory. To resume a chat, rerun the last command with the original project path in place of `"$(mktemp -d)"`. The terminal prints that path at startup.

1. Open the one-time URL printed in your terminal. Keep it private. It expires in five minutes. Press Enter in the terminal for another link or Ctrl+C to stop the service.
2. Select **配置模型** (Configure model), choose a [provider](#models), check the endpoint and add a model. Close Settings. For additional connections, use **设置 → 模型 → 添加模型** (Settings → Models → Add model).
3. Pick the model and reasoning level beside the prompt. Check the project and destination before you send. To name the session first, choose **命名或新建空会话** (Name or create an empty session).

**Read-only projects can still send data to a model.** Project files, instructions and tool output may go to the selected model. Trees saves unencrypted session history under `~/.trees` by default. Use only material you can share with that provider. [Review permissions](#permissions-and-data).

## Try a fork

Try this entirely in chat. Leave writes and commands disabled.

1. **State the rule.** Send `Orders of $50 or more ship free. Restate the rule in one sentence.` Wait for the reply.
2. **Ask for code.** Send `Write a JavaScript check using integer cents.` After the reply, use **分支操作 → 重命名分支** (Branch actions → Rename) to name this branch **Implementation**.
3. **Go back to the first reply.** Click **分叉** (Fork) under that reply. Check that **继承到** (Inherit through) ends at the rule. Name the branch **Boundary tests**, enter `Which three totals would you test at the boundary?` as the first task and click **创建分支** (Create branch). Wait for the test cases.
4. **Send one case back.** In **Boundary tests**, choose **分支操作 → 分支发消息** (Send to branch). Select **Implementation**, enter `Exactly $50 should ship free. Does the check pass?` and click **确认投递** (Send).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/readme/workbench-en-dark.png">
  <img src="./docs/readme/workbench-en.png" alt="The Implementation branch checks 5000 cents against the inclusive threshold. The branch panel shows one message from Boundary tests.">
</picture>

*Trees Agent 0.2.1 with scripted model replies. Your model may answer differently.*

Switch to **Implementation** and follow **查看来源 → 发送位置** (View source → Sent from) on the message. Open **分支关系** (Branches) to see which messages arrived and which are queued. Choose **查看本轮输入** (View turn input) under a reply to check the conversation records, provider, model and reasoning level for that turn.

<details>
<summary>What else can you do in a session?</summary>

- Keep talking on any branch or queue a follow-up while the agent works. You can direct the agent to fork and send messages, or let it decide when to use its tree tools.
- Search individual records, summarize a long investigation or omit a detour from future requests on this branch. You can still return to the original records.
- Read, write and edit files or run commands within the project's permissions. Use `AGENTS.md` and Skills to supply instructions. Find, archive or delete sessions from the workbench.

</details>

## Models

You can connect a cloud provider, a local model or a custom gateway in **设置 → 模型** (Settings → Models). **测试连接** (Test connection) asks for confirmation and sends one fixed text prompt without project data, tools or history. Your provider may charge for this request. A successful reply confirms text generation only.

Choose the reasoning level next to the prompt. Some models offer an on/off switch. If the model has no controls, the selector stays hidden. A fork inherits its parent's setting. Switching models selects a suggested level for the new model. Changes apply to the next request. Higher levels can take longer and use more tokens.

<details>
<summary>Choose a provider, manage keys and set defaults</summary>

- **Cloud.** Check the address, enter a key once and select models. Presets include DeepSeek, OpenAI, Anthropic, Google Gemini, Bailian (百炼), Kimi, MiniMax (China), GLM Coding Plan, Qwen Token Plan, xAI and OpenRouter. The catalog is local. Availability depends on your account. Adding a model makes no inference request. You can reuse a group's key. Updating or clearing it lists every affected model.
- **Local.** Select [Ollama](https://docs.ollama.com/openai) or [LM Studio](https://lmstudio.ai/docs/developer/rest/quickstart). Use **获取本机模型** to list models on the default port or type the name. Uncheck **本机服务不需要密钥** if the server requires a key. Only loopback endpoints can omit authentication. Check whether the local server forwards requests to the cloud.
- **Custom gateway.** Use a Chat Completions endpoint with streaming tool calls. Supply an HTTPS or loopback base URL, the exact model ID and a key if required. Trees appends `/v1` to a bare origin. Leave out `/chat/completions`, query strings and credentials. By default Trees omits reasoning parameters. For a model such as `team/deepseek-v4.1-flash`, choose **使用 DeepSeek Flash 选项** only if the gateway forwards native options. To change the protocol or address, use **按此配置新增**, a distinct name and a fresh key entry.
- **Persistence.** **记住连接地址和模型参数** saves non-secret settings and credential references. Supply the key again via **更新密钥** after a restart. Older branches remain readable if a connection is missing. When a name points to a different address, protocol or authentication method, or an older branch has no recorded destination, use **核对模型服务** to verify the destination before continuing.
- **Defaults.** A saved connection can be the global or project default. Project defaults require write access and can revert to the global setting. A new session can override the default. Existing branches keep their selections.

</details>

<details>
<summary>Configure a compatible endpoint and request limits in the terminal</summary>

The launching process can supply one custom connection. Set `TREES_API_KEY` via a local secret manager. Keep keys out of source control and command arguments.

| Setting | Meaning |
| --- | --- |
| `TREES_BASE_URL`, `TREES_MODEL`, `TREES_API_KEY` | Supply all three for a keyed service. A bare origin gets `/v1`. Use the model ID accepted by the endpoint. |
| `TREES_REASONING` | Optional. `effort` offers low, medium and high. `deepseek` and `deepseek-pro` use the reasoning options for DeepSeek Flash and Pro respectively. `toggle` uses `thinking.type` and `qwen` uses `enable_thinking`. Verify gateway support first. |
| `TREES_LOCAL_NO_KEY` | Set to `1` only for loopback. Omit `TREES_API_KEY`. |
| `TREES_MODEL_ID`, `TREES_PROVIDER` | Optional connection ID (defaults to model name) and display name. To supply a key for a saved connection, match its ID, address, model and protocol. |
| `TREES_CONTEXT_WINDOW`, `TREES_OUTPUT_TOKENS` | Context size and output reserve (default 4096). Trees cannot check against an unknown window in advance. |
| `TREES_BATCH_BYTES` | Optional limit on total UTF-8 message bytes per intake. If a batch is too large, choose how many messages to accept from the front of the queue. If the message at the front is an oversized agent message, you can explicitly accept a reference. The agent can read the original in pages. |
| `--calls`, `--parallelism` | CLI flags. Each new session starts with 64 calls shared across tasks, summaries and history questions. You can add more. Each workspace allows four concurrent model requests by default. Call counts do not predict cost. |

</details>

## Permissions and data

New projects open read-only with commands disabled. Reopening an active project keeps its current permissions. Every branch and paired window shares the project's permissions. **Every paired window can manage every project on the same service.** Check version control or take a backup before enabling writes.

| Mode | How it works |
| --- | --- |
| Read-only | The default for new projects. Chat, history, instructions and Skills work. Project files and settings stay read-only. |
| Locked read-only | `treesa --read-only` prevents browser permission upgrades. To enable writes in the shared service, run `treesa --write` explicitly from the original directory. |
| Write | Confirm **允许写入** in the workbench or use `treesa --write`. File tools can write within the project. Commands stay off. |
| Write and approve commands | Only `treesa --allow-shell` in the terminal enables this mode. Review the project path and full command each time. Unanswered requests expire after five minutes. |

**Approved commands run as your OS user, without a system sandbox.** They can reach other projects, credentials and the network. For isolation, use a separate runtime environment. [Report security issues privately](./SECURITY.md).

<details>
<summary>Permission changes, file access, stored data and paired windows</summary>

- Click the project's permission badge to change access, review commands or close the project. Pause work or wait for it to finish before raising access. Reducing access interrupts execution. Closing the project interrupts its tasks and keeps its sessions. Check history and queued messages before resuming. Previous edits remain on disk.
- Closing a project or stopping the service revokes write and shell access. A restart opens only the directory you specify. Recent projects retain paths. Different names for the same directory resolve to one project. A parent directory and its child cannot be open together.
- Ordinary file tools reject common credential files, `.git`, `.trees`, files with multiple hard links and paths outside the workspace. They cannot change `AGENTS.md` or `.agents`. Filename filters can miss secrets in code, example configs and outputs. They do not constrain shell commands.
- The shared service finds commands using the current Node directory and standard system directories. It does not inherit the launching shell's custom `PATH` or `TMPDIR`. Verify paths for project-specific tools.
- Sessions, settings and preferences default to `~/.trees`. Session data is unencrypted and may contain file contents and command output. Use a separate `--data-dir` outside the project to separate model connections and global instructions. Projects on one service share connections and appearance settings.
- Global instructions come from `AGENTS.md` in the data directory. Project instructions come from the workspace root. Trees loads `.agents/skills/<name>/SKILL.md` from your home directory and the workspace. Project `.trees/settings.json` can select a configured model.
- In **设置 → 项目与技能** (Settings → Projects and Skills), review access or disconnect the window. Disconnecting revokes that credential. Independently paired windows and background work can continue. See the [local security review](./docs/verification/本机安全评估.md) for limitations.

</details>

## Install the CLI

Already have `trees-agent-0.2.1.tgz`? Skip `npm pack`. Otherwise run it in the checkout after `npm ci`. It builds the package. Before upgrading, wait for running tasks to finish and stop the older service. For 0.2.0, run `trees-agent --stop` with the original `--data-dir` if set. Stop foreground services with Ctrl+C. Back up the data directory after shutdown.

```sh
npm pack
npm install -g ./trees-agent-0.2.1.tgz
treesa --version
```

Run `treesa .` from a trusted project. This starts or reuses a background service. Interactive macOS terminals try to open the browser. Elsewhere, use the private five-minute link printed in the terminal. **Closing a tab leaves tasks running.** Use `treesa --status` to check permissions and `treesa --stop` to stop all projects on that service. On Windows, use `--single-workspace` in the foreground.

<details>
<summary>Open more projects, manage the service or uninstall</summary>

`treesa` and `trees-agent` use the same service, projects and settings. Neither takes over `trees`. No alias or separate Pi install is needed. With nvm, select the Node version used for installation.

```sh
cd "/path/to/project-a"
treesa
cd "/path/to/project-b"
treesa
```

The same user and data directory share one service. Opening B asks the most recent workbench to switch to B while A continues running. Browsers may leave the tab in the background. An open confirmation dialog keeps its current action and the terminal provides a fallback URL. You can also use **打开工作区** (Open workspace) in the sidebar. Check the resolved path. After closing a project, use this entry to remove its recent path.

| Task | Command |
| --- | --- |
| Specify a directory | `treesa "/path/to/project"` or `treesa --workspace "/path/to/project"` |
| Open a separate window or tab | `treesa --new-window` or **在新窗口打开** in the sidebar |
| Print a link without switching windows | `treesa --no-open` |
| Check service version, port and permissions | `treesa --status` |
| Stop the shared service and all its projects | `treesa --stop` |
| Limit the foreground service to one project | `treesa --read-only --single-workspace`. Open the terminal URL. Press Enter for another or Ctrl+C to stop. |

See `treesa --help` for all options. Trees listens on `127.0.0.1` and selects a port automatically. Use `--port` on first launch to choose one. Repeat the same `--data-dir` for startup, status, permission changes and shutdown. The first launch sets environment models and request limits for the lifetime of the service.

To use a trusted project from source, run `npm start -- --workspace "/path/to/project"` after `npm ci`. When rebuilding, stop the previous background service with `node dist/bin/trees-agent.js --stop` before running the new build. To uninstall, stop the service and run `npm uninstall -g trees-agent`. Sessions and settings remain.

</details>

## Development

The [workbench](./src/web/App.tsx) calls the [application SDK](./src/sdk/index.ts) through a [local service](./src/server/http.ts). [Trees Agent Core](./src/core/index.ts) schedules branches, tracks history and restores sessions. The [Pi adapter](./src/pi/index.ts) uses [Pi Agent Core](https://github.com/earendil-works/pi) for model responses and tool calls.

Run `npm test` with Node alone to check the business rules. No installed dependencies, project, service or model are required. After `npm ci`, run `npm run check` for type checking, linting and those tests. `npm run build` writes to `dist/` and `npm run format` formats the code.

<details>
<summary>Choose a verification suite and check the package</summary>

Use synthetic data. Keep keys, personal paths, pairing URLs and real sessions out of commits. Follow the [development guidelines](./docs/standards/开发与验证规范.md) and record what you verified and what remains untested. An empty test directory fails the run.

| Command | Coverage and requirements |
| --- | --- |
| `npm run test:integration` | Temporary storage, SQLite, subprocesses and the real Pi adapter with controlled replies |
| `npm run test:service` | Authorization, commands and reconnection on temporary loopback ports |
| `npm run test:web` | Builds the workbench, starts the local service and runs Chrome with controlled replies. Set `TREES_BROWSER` to override the executable. |
| `npm run test:package` | Builds, packs and installs offline with an empty cache in a temporary prefix. Checks both CLI names, the existing `trees` command, permissions, crash recovery, foreground mode, assets, pairing and uninstall. Requires loopback ports. No browser or live model. |
| `npm run test:model`, `npm run test:model:web` | Separately authorized [live checks](./docs/verification/首版实测.md) against an explicitly supplied loopback endpoint. They consume model quota. The SDK check runs without Chrome. The web check needs Chrome. |
| `npm run test:design` | Design experiments, draft protocols and requirements coverage |

The package includes the application CLI, web assets and third-party notices. It requires no further runtime downloads or compilation. Core and SDK have no standalone public entry points. Build inputs are pinned as development dependencies, so use `npm audit --include=dev`. Local installation has been tested on macOS with npm 11.

</details>

### Explore the repository

The detailed project documents are in Simplified Chinese.

- [Conversation tree](./docs/product/会话树与上下文管理机制.md) · [Product requirements](./docs/product/产品需求文档.md) · [Web prototype](./prototype/README.md)
- [Documentation index](./docs/README.md) · [Architecture](./docs/architecture/分层架构设计.md) · [Design plan](./docs/plans/设计推进方案.md)
- [Implementation order](./docs/plans/首版验收与实施顺序.md) · [Acceptance coverage](./docs/verification/README.md#验收对照) · [Test results and limits](./docs/verification/首版实测.md)
- [Document structure](./docs/standards/目录与文档组织规范.md) · [Review standards](./docs/standards/文档维护与验收标准.md) · [Agent instructions](./AGENTS.md)

**License** · No open-source license has been granted. See [release preparation](./docs/plans/开源与发布准备.md).
