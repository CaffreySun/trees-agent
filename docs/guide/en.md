# Trees Agent user guide

**English** · [简体中文](./zh-CN.md) · [Back to Trees Agent](../../README.md)

This guide describes the current source tree. See the [changelog](../../CHANGELOG.md) for features included in each preview. [Install the preview with npm](#install-the-cli) or start from source. For a hands-on introduction to the conversation tree, [try a fork](#try-a-fork).

[Models](#models) · [MCP tools](#mcp-tools) · [Permissions and data](#permissions-and-data) · [Development](#development)

## Quick start

You'll need **Node.js 24.14.0+**, access to this repository and a model for your first conversation. The interface follows your system language: Simplified Chinese for Chinese, English otherwise. Under **设置 → 语言** (Settings → Language) you can pick **Follow system**, **简体中文** or **English**. The choice is saved once for every project and is also used by `trees` commands and install prompts: an explicit language overrides the terminal’s language, while Follow system follows the terminal (`LC_ALL`, `LC_MESSAGES`, `LANG`). It doesn’t change the language the agent replies in.

**Choosing a language in the source build.** By default, Trees asks the agent to reply and create content in the language of your current request, even if your sources are in another language. You can choose a different language for each, as in “Write the invitation in Japanese and confirm the date in French.” The result depends on the model’s language support.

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
3. Type your first message into the single input on the new session page (which is also the project home when no sessions exist), choose a model and reasoning level from the model menu below it, then press Enter or select the send arrow. Sending creates the session (named from the first attachment name when attachments are present, otherwise from the first 28 characters of the first message line) and delivers that message to the start branch. The send button is disabled when there is neither text nor an attachment; if the model isn’t available the input is disabled and a **Configure model** or **Add key** entry appears above it.

**Read-only projects can still send data to a model.** Project files, instructions and tool output may go to the selected model. Trees saves unencrypted session history under `~/.trees` by default. Use only material you can share with that provider. [Review permissions](#permissions-and-data).

## Try a fork

Try asking the agent to split up a task. Send “The book club meets Saturday at 3 pm, with room for 28 people. Please confirm.” After it confirms, add “I’m considering Sunday instead, but I haven’t decided.” Wait for the reply, then ask the agent to delegate the invitation.

> Fork a branch named Poster at the end of your first confirmation. Have it write a one-line invitation with the day, time and attendance cap we agreed on then. Ask it to send the line back here once.

Open **Poster** to check that the inherited conversation ends with the Saturday plan. The later discussion of Sunday stays on the original branch. Switch back there to read the invitation.

**Conversation branches and Git branches.** In projects that use Git, you can say “Fork a conversation branch named review from this reply” or “Create a Git branch named review from the current commit.” Forking a conversation leaves Git branches untouched. Conversation branches share the project directory, so switching Git branches there can change the files that other conversations see.

To try the controls yourself, follow this shipping example. You can leave writes and commands disabled for the book club and shipping examples.

1. **State the rule.** Send `Orders of $50 or more ship free. Restate the rule in one sentence.` Wait for the reply.
2. **Ask for code.** Send `Write a JavaScript check using integer cents.` After the reply, use **分支操作 → 重命名分支** (Branch actions → Rename) to name this branch **Implementation**.
3. **Go back to the first reply.** Click **分叉** (Fork) under that reply. Check that **继承到** (Inherit through) ends at the rule. Name the branch **Boundary tests**, enter `Which three totals would you test at the boundary?` as the first task and click **创建分支** (Create branch). Wait for the test cases.
4. **Send one case back.** In **Boundary tests**, choose **分支操作 → 分支发消息** (Send to branch). Select **Implementation**, enter `Exactly $50 should ship free. Does the check pass?` and click **确认投递** (Send).

Switch to **Implementation** and follow **查看来源 → 发送位置** (View source → Sent from) on the message. Open **分支关系** (Branches) to see which messages arrived and which are queued. Choose **查看本轮输入** (View turn input) under a reply to check the conversation records, provider, model and reasoning level for that turn.

### Send a summary

In the test branch, choose **分支操作 → 发送摘要** (Send a summary). Check the range and recipient, then choose **生成并投递** (Generate and send). In the implementation branch, open **查看来源 → 摘要选区原文** (View source → Original selection) to review the test cases. Sending a summary leaves the test branch's conversation intact.

### Fork from the original exchange

In **上下文** (Context), select consecutive exchanges. Choose **压缩** (Compress), keep **摘要压缩** (Summarize) selected and click **确认压缩** (Confirm). When the summary is ready, return to **对话** (Chat). Under the summary, choose **查看原文 → 查看所在上下文** (View original → Show in context). Select the exchange you want to continue, click **从这里分叉** (Fork from here) and check the range before creating the branch. The original branch keeps its summary.

### Working in a session

- Keep talking on any branch or queue a follow-up while the agent works. You can direct the agent to fork and send messages, or let it decide when to use its tree tools.
- Search individual records, summarize a long investigation or omit a detour from future requests on this branch. You can still return to the original records.
- Read, write and edit files or run commands within the project's permissions. Use `AGENTS.md` and Skills to supply instructions. Find, archive or delete sessions from the workbench, or delete one branch.

**Delete a branch.** Delete the current branch from **分支操作 → 删除分支** (Branch actions → Delete branch). The confirmation shows the branch name and impact: only that branch’s context and history, draft, queued messages, pin and pending manual compaction are discarded or invalidated; child branches and their source remain, and project files aren’t rolled back. Cancel, Esc or closing changes nothing. When the branch is running, the dialog shows an extra reminder and the button becomes **Stop and delete**; confirming stops its work first and then deletes it, while a failed stop keeps the branch. Cancel never stops work. Archived sessions, read-only projects and the last remaining branch can’t be deleted. After deleting the current branch, the window falls back to the remaining start branch (or the shifted start branch when the start branch itself was deleted); other windows viewing that branch follow, and drafts and reference lists update.

**New session page.** The new session page and the project home are the same page: the main area has no page border, rounded corners or shadow and centers, from top to bottom, the project logo and a welcome heading above a single input shared with the branch composer. The heading depends on how you entered and whether a model is available: **New session** from the sidebar **+**, **Start with a conversation** on the project home with an available model, **Connect your model** without one, and the untrusted-workspace notice when the workspace isn’t authorized. Click the **+** on a project row to open it without covering the sidebar; you can leave at any time by clicking another session or project. On narrow screens navigation starts collapsed and the page doesn’t overflow horizontally. The input grows with multi-line text, sends with Enter, inserts a line with Shift+Enter, leaves IME candidate confirmation to the input method, accepts pasted screenshots and dropped files, and can send attachments alone. The bottom **+** menu (as well as `@` and `/`) only offers files, folders and skills here, not branches or compaction commands; the model and reasoning-level menu uses the project or global default; the send arrow is disabled with no text and no attachments. The page has no session name, first-task label, project path or permission row, Create/Cancel button or form card. Sending creates the session (named from the first attachment name when attachments are present, otherwise from the first 28 characters of the first message’s first line) and delivers the input to the start branch, then opens that branch to show the message and reply. Empty input can’t be sent and there is no longer a way to create an empty session here by entering a name. Unavailable models disable the input and show configuration entries above it; untrusted workspaces show a read-only note and disable the input; offline states show a notice and prevent sending. Text, skills, references, model, reasoning level and attachments are kept per project when you leave and return. While creation is pending or needs checking, the input is read-only and **Check creation result** appears above it; after confirming creation the existing receipt rule notes that the first message still needs checking and never resends automatically. Refreshing, opening another window or restoring in another window returns to the previous session or the project home.

**Where to change settings.** Open **Settings** in the sidebar to manage appearance, language, model connections, the global default model, reusable MCP server definitions and the shared plugin library. These are available even before you open a project. Select the sliders icon on a project row to open **Project settings** without leaving your conversation. Check the name and full path. **Project & skills** shows permissions, instructions, skills and their sources. The permission badge also opens project settings. If the sidebar badge shows a pending count, it opens the request for review. Closing the project or changing its permissions closes the old dialogs. Reopen settings to review the new state.

**Send screenshots and files.** Paste a screenshot or drop files into the input on the new session page or the composer in an existing branch. Click a thumbnail to see the full image. You can remove individual attachments before sending. Each message accepts up to 20 files of up to 16 MiB each. If an upload fails, Trees keeps your draft. Retry the upload or remove the file before sending. You can send attachments alone or with a question. Pasted links stay as text.

Choose **分支操作 → 分支发消息** (Branch actions → Send to branch), select the recipient and paste a screenshot, drop files or use the file picker. This also works for the first task on a fork or a new branch. A file alone is enough. You can ask the agent to forward an existing attachment in this workspace, such as “Send my last screenshot to the Review branch.” Attach newly generated files yourself first. Summaries link to the source history. Send the files separately if the recipient needs them.

Trees saves a local copy in its data directory when you add a file. The copy may remain after you remove the file from a draft. Check that your model provider can receive the contents before sending. Choose a model that supports images for screenshots. Trees sends only the beginning of very long text files. Convert PDF and Office documents to text or screenshots first.

**Changes in the current source tree**

- Press Ctrl+K or ⌘+K to search records, even when a sidebar covers the conversation. If the highlighted record still matches after a refresh, Enter opens that same record.
- Type `@` or `/` at the start of a line or after whitespace or punctuation. Add a space after Chinese text, as in `请查 @复查`. Addresses and paths such as `user_@example.com`, `docs-/notes.md` and `C:/notes.md` stay literal. Use arrow keys or Tab to move to a suggestion and Enter to select it.
- Trees saves a local copy of each selected skill with the message when you send it. Queued work uses that copy even if the file changes. Select the skill again to use the updated file. Trees skips `SKILL.md` files larger than 1 MiB when listing skills. Other skills and previously sent tasks still work.
- If the copy stored in a session is missing or does not match the version sent, Trees leaves the records intact and refuses to open that session. Editing or deleting the skill file in the project does not prevent reopening a session.
- Trees sends files in the order you added them. If a message with attachments fails while you write the next one, check the filenames shown with the failed message and click **重试** (Retry) on that row. Trees retries just that message with the branch’s current model settings and leaves your new draft intact.
- Use the arrow beside a multi-branch session in any open project to see its branches while keeping your draft in place. Click a branch to open it. Manually expanded lists stay open through searches and session switches until you collapse them or reload the page. The current session expands automatically.
- A ring means a branch is running, a clock means work is waiting or queued, and a warning triangle means a branch needs attention. The triangle can appear with the ring or clock. Hover or focus the row to see counts across all branches. Stopping a branch yourself does not trigger a warning.
- Use the pin at the end of a session or branch row to pin or unpin it. You can also press Tab to focus the button and Enter or Space to activate it. Pins sync across windows and survive restarts, archiving and restoring. You can pin any number of branches; expanded sessions list all branches with pinned branches first.
- Pinned items come first. Within each group, creating a session, sending a message, creating a branch, manually compressing, renaming, deleting a branch, archiving or restoring moves the session up. Branches appear newest first. Browsing, agent replies, tool calls, status changes and automatic compression leave the order intact. Pins preserve your return position. After you delete the current session, Trees opens the unarchived session you most recently acted on, or the project home page if none remain.

### Follow a long task

Use **+** in the composer to find files, branches, commands and skills. Type `@` for files or branches and `/` for commands or skills. Hover over the ring beside Send or focus it with Tab to see the share of the context window in use. Click it for token estimates. When a custom model borrows a same-name preset window, Trees marks the reference source, and that window is also used for automatic omission, compression and capacity checks. Use **设置窗口** (Set window) to enter the gateway's actual capacity. A dashed ring means the percentage is unknown.

**Compress a conversation.** Choose **压缩** (Compress) from `/` or **+**, then press Enter or click Send to summarize the current branch’s entire context without a confirmation dialog. To keep recent turns intact, specify a focus or omit a passage, send **自定义压缩** (Custom compression). The dialog starts with all segments selected. Adjust the range and confirm. Both commands leave your draft and attachments in place. If the receipt is missing, **查询压缩结果** checks the original request without resubmitting it.

Expand a tool row to check files, command output and exit status. Use **…** on the row to inspect the input for that turn. Repeated identical tool failures or duplicate branch messages can pause a branch. Choose **继续** to resume with the existing input for one turn, or **恢复处理队列** to include queued instructions as soon as the branch can process them. Your tasks can continue after you close the browser.

## Models

You can connect a cloud provider, a local model or a custom gateway in **设置 → 模型** (Settings → Models). **测试连接** (Test connection) asks for confirmation and sends one fixed text prompt without project data, tools or history. Your provider may charge for this request. A successful reply confirms text generation only.

Click the model name below the prompt to choose **模型** (Model) or **推理等级** (Reasoning level). You can search by provider and model ID. When the level cannot be changed, Trees shows a fixed value or **服务默认** (Service default). A fork inherits its parent's setting. Switching models selects a suggested level for the new model. Changes apply to the next request. Higher levels can take longer and use more tokens.

### Choose a provider, manage keys and set defaults

- **Cloud.** Check the address, enter a key once and select models. Presets include DeepSeek, OpenAI, Anthropic, Google Gemini, Bailian (百炼), Kimi, MiniMax (China), GLM Coding Plan, Qwen Token Plan, xAI and OpenRouter. The catalog is local. Availability depends on your account. Adding a model makes no inference request. You can reuse a group's key. Updating or clearing it lists every affected model.
- **Local.** Select [Ollama](https://docs.ollama.com/openai) or [LM Studio](https://lmstudio.ai/docs/developer/rest/quickstart). Use **获取本机模型** to list models on the default port or type the name. Uncheck **本服务不需要密钥** if the server requires a key. Keyless connections send no key. Check whether the local server forwards requests to other services.
- **Custom gateway.** Use a Chat Completions endpoint with streaming tool calls. Enter an HTTP or HTTPS base URL, including LAN addresses, any port and query strings. Trees appends `/v1` to a bare origin. Omit `/models` and `/chat/completions`. Credentials in the address are sent as a Basic Authorization header, not included in the request URL. Enter a model ID or use **获取模型** (Fetch models) to request `GET /models`. This sends the key if supplied. A listing does not guarantee access. Review names, reasoning settings and window sizes before adding the selected models.
- **Reasoning and capacity.** Trees matches the final part of a custom model ID to known reasoning options. Unrecognized names use the service default. Use **编辑模型** (Edit model) to change the service address, override the match or adjust capacity while keeping the key, connection name and sessions. Custom and preset connections can both change their service address, such as pointing to a proxy. For presets, the context window and output reserve may exceed the built-in catalog values, and reasoning can be set to a custom protocol or **服务默认** (Service default). Choose **服务默认** if the gateway rejects reasoning options. For new custom reasoning connections, Trees suggests 16,384 output tokens when the window is unknown or at least 32,000 tokens, otherwise 4,096. The reserve includes reasoning and the answer. When the output limit cuts a response off, a tool call in that response does not run; **继续** (Continue) picks up from there. Large files can be written in parts. To create another connection to the same gateway, use **按此配置新增** and supply the key again.
- **Retries.** In **设置 → 模型 → 自动重试**, choose 0–100 retries and a delay of 1–300 seconds. The default is three retries with a three-second delay. A longer server delay takes precedence up to 300 seconds. Trees pauses for longer delays. Transient network or rate-limit failures can retry before output or tool execution starts. Authentication and parameter errors do not retry. Retries may incur charges.
- **Persistence.** **记住连接地址、模型参数和密钥** saves the connection and key together in `settings.json` in the local data directory (mode 0600). Remembered connections stay usable after a restart; updating or clearing the key rewrites the saved file. Temporary connections stay in memory, are not written to disk and cannot be set as defaults. You can still read the conversation if a connection is missing. When a name points to a different address, protocol or authentication method, or the branch has no confirmed destination, use **核对模型服务** to verify the destination before continuing.
- **Defaults.** In **Settings → Models**, choose **Set as global default** or **Clear global default**. To override it for one project, open **Project settings → Models** on that project's row and choose **Set as project default**. Use **Follow global default** to clear the override. Both project actions require write access. You can choose a different model for a new session. Existing branches keep their selections.

### Configure a compatible endpoint and request limits in the terminal

The launching process can supply one custom connection. Set `TREES_API_KEY` via a local secret manager. The variable stays in the process environment and, with commands enabled, is inherited by child processes. Credentials supplied at startup take precedence over a saved key for the same connection.

| Setting | Meaning |
| --- | --- |
| `TREES_BASE_URL`, `TREES_MODEL`, `TREES_API_KEY` | Supply all three for a keyed service. A bare origin gets `/v1`. Use the model ID accepted by the endpoint. For a saved connection, credentials supplied at startup take precedence. |
| `TREES_REASONING` | Omit for automatic matching. Use `default` to omit reasoning parameters. `effort`, `effort-4` and `effort-5` offer three, four and five levels respectively. `deepseek` and `deepseek-pro` select Flash and Pro options. `toggle` uses `thinking.type` and `qwen` uses `enable_thinking`. Check gateway support first. |
| `TREES_LOCAL_NO_KEY` | Set to `1` for a keyless connection. Omit `TREES_API_KEY`. |
| `TREES_MODEL_ID`, `TREES_PROVIDER` | Optional connection ID (defaults to model name) and display name. To supply a key for a saved connection, match its ID, address, model and protocol. |
| `TREES_CONTEXT_WINDOW`, `TREES_OUTPUT_TOKENS` | Context size and output reserve (default 4096). Trees cannot check against an unknown window in advance. |
| `TREES_BATCH_BYTES` | Optional batch limit in bytes, counting UTF-8 text and the original size of each file. When prompted, accept a smaller batch from the front of the queue. For an oversized agent message, you can accept a reference to the text if the files still fit. The agent receives the files and can read the text in pages. Oversized file-only messages stay queued. |
| `--calls`, `--parallelism` | Session calls are unlimited by default. A specified limit covers tasks, summaries and history questions across all branches of a session. You can add more calls. Each workspace allows four concurrent model requests by default. Call counts do not predict cost. |

The `--calls` option applies to new sessions and sessions without a limit. Reopening a session with a saved limit preserves both the limit and the number of calls used.

## MCP tools

Trees can use external tools, resources and prompts as an [MCP client](https://modelcontextprotocol.io/). Existing project entries still work. Opening a repository does not load server definitions from its files.

- Open **Settings → MCP** to add, import, edit, delete or export reusable definitions, even without an open project. Saving a definition never starts the server or grants access.
- In a trusted project, open **Project settings → MCP** and check the name and path. Add or import a private server here or use a global definition. Read-only projects can still view, edit, disable or remove definitions; testing, enabling, credentials, sign-in and authorization need write access, and local servers also need command permission.

### Add or import a server

Enter one server at a time, paste a configuration or choose a file. Trees accepts Claude Code `mcpServers` JSON, VS Code `servers` JSON and Codex `[mcp_servers.name]` TOML. The example below needs a trusted server already listening at this loopback address.

```json
{"mcpServers":{"Library":{"type":"http","url":"http://127.0.0.1:3000/mcp"}}}
```

1. Review the program, arguments, working directory, URL, environment variables and headers. Check unsupported fields and unresolved variables. Rename, skip or explicitly replace conflicting entries. Cancelling leaves the configuration unchanged. Importing never connects or grants permission.
2. Check which settings panel you opened. A project definition takes precedence over a global one with the same name. Removing the override leaves the global server disabled in that project. Editing or removing a global definition disconnects projects using it, clears the associated credentials and tool permissions, and cancels pending approvals.
3. Saved servers start disabled. Export entries with distinct names. Exports keep plain values and variable names, write secret slots as placeholders or variable references, and omit grants. Check paths, arguments, private URLs and any plain values before sharing.

| Export format | Secrets and variables |
| --- | --- |
| Claude Code JSON | Plain values are exported as written; secret slots become placeholders such as `TREES_MCP_SECRET_1` and environment references stay as variable references. |
| VS Code JSON | Plain values are exported as written; secret slots use password prompts and environment references stay as variable references. |
| Codex TOML | Plain values are exported as written. Bearer tokens and headers can reference variables; secret slots become references to environment variables of the same name. Use JSON for renamed local variables or legacy SSE. |

Importing does not mask or rewrite plaintext credentials: plain values in command arguments, names, URLs, environment variables and headers are kept as written, `${env:NAME}`-style references stay environment references, and `${input:NAME}` becomes a secret slot. An imported variable name might refer to an existing secret on your machine. Review each source and destination before sharing or importing, and do not send exports containing real keys to others.

If a saved entry contains an unsupported target or invalid fields, Trees disables that entry, hides the original URL, program and arguments, shows only a format error in the workbench, and blocks connections and exports for it. Other servers remain available. The old values stay in the configuration file until you re-enter, import a replacement for, or remove the entry. Enable and authorize the repaired service again.

| Transport | What to check |
| --- | --- |
| Local process (`stdio`) | Trusted projects can save definitions first; testing and enabling need command permission. Enter a program name, absolute path or working-directory-relative path such as `node` or `./server`, and one argument per line. The working directory defaults to the project root and can be changed. The child inherits your complete environment (`HOME`, proxies, `SSH_AUTH_SOCK`, language toolchains and so on), with configured variables layered on top. `npx` runs directly with all entered arguments and your npm configuration and cache, so first use may download or build packages. On Windows, `.cmd` and `.bat` files can be configured explicitly. Startup failures show the exit status and a stderr summary. |
| Streamable HTTP | Use the service's HTTP or HTTPS URL; any port and query strings are allowed. Credentials in the address are sent as a Basic Authorization header. Responses can be JSON or SSE streams. Trees follows up to 10 same-host redirects and forwards Authorization only to the same origin; fragments are not sent. |
| Legacy HTTP+SSE | Choose this only for services requiring the older two-endpoint transport. The POST endpoint advertised by the server must use HTTP or HTTPS on the same origin; any path and query string are allowed. A connection failure never switches to this mode automatically. |

**Testing and enabling a local server both start it with your OS permissions.** It can reach files and the network before any tool approval. Review programs, packages and endpoints first. Trees stores definitions in plain text outside the project; plain values in names, URLs, programs, arguments, environment variables and headers are written to the definition file and carried into exports. For sensitive values you can choose Secret (entered when connecting and encrypted when remembered) or an environment variable reference, but plaintext is not blocked. `env` accepts any valid variable name, including `PATH`, `NODE_OPTIONS` and `LD_PRELOAD`, so you choose the child environment. Request headers are forwarded as written, so `Authorization`, `Cookie`, `Origin`, `X-Forwarded-*` and other custom or proxy headers can be entered directly; Trees only fills in `Authorization` from the Bearer token or URL credentials when no `Authorization` header is set. Bearer tokens accept any characters except control characters such as CR or LF.

### Try Edge on Windows

With Microsoft Edge, Node.js and npm installed, run `trees . --allow-shell --single-workspace` in a trusted project directory. Open the workbench link from the terminal. Paste and preview this JSON under **Project settings → MCP**. To reuse the definition in several projects, import it under **Settings → MCP**, then return to **Project settings → MCP** to test it.

```json
{
  "mcpServers": {
    "playwright-edge": {
      "command": "npx",
      "args": ["-y", "@playwright/mcp@0.0.88", "--browser", "msedge", "--headless", "--isolated"]
    }
  }
}
```

Check the package name and pinned version before saving. In the project, choose **Test connection** and look for `browser_tabs` before enabling the server. First use of `npx` uses your npm configuration and cache to download or build packages and may take a while; warm the cache in a terminal or use an already installed command instead. The example opens an isolated headless browser. Ask a branch to “List tabs with playwright-edge”. Check the tool name `browser_tabs` and the arguments `{"action":"list"}` before approving. A fresh instance typically shows only `about:blank`. Disable the server when done.

### Sign in and enable

- Ordinary values are saved with the configuration and appear in exports. For sensitive environment values and headers you can use a secret field, an environment variable reference, or write plaintext at your own risk. Check which variable goes to which target. For Bearer authentication choose a temporary token at connection time, an environment reference, a secret slot or a plaintext value. To send custom authentication or proxy headers, add the header directly.
- Credentials entered in secret slots are not written to the configuration by default. To remember one, encrypt it with a passphrase and unlock it after restarting. Check any storage warning before proceeding. Forgetting removes saved secret slots for that server in this project; plaintext already saved in a definition is not removed.
- For OAuth, check the service and issuer, then sign in through the browser. For a preregistered client, enter the client ID supplied by the provider. A client secret also requires the exact issuer URL, including its path. You can cancel, authorize again or sign out. After sign-in, confirm enabling the server separately.
- Clearing a locked OAuth grant affects only this machine. To attempt remote revocation, unlock first and then sign out of OAuth. Check the provider’s authorization settings for support and confirmation. Forgetting credentials or removing the server cannot guarantee remote revocation either.
- **Test connection** lists capabilities and disconnects. **Enable** makes the service available to sessions and branches in this project. Enable it again after closing the project, changing permissions or restarting the background service. Closing the browser alone leaves the project running.

### Review calls and use content

Find tools by service and keyword. Check the server name when tools share a name. Refreshing the catalog cancels outstanding approvals. By default, each call needs approval and expires in five minutes. You can set a server default and override individual tools. Choose to ask every time, allow, disable, or ask only for writes and unknown operations. That last option skips approval only for tools you have explicitly reviewed as read-only. A server's annotation cannot grant access. New or changed tool definitions cannot inherit automatic approval on reconnect.

Ask one branch to “Look up API A in Library” and another to look up API B. Check the project, session, branch, server, tool and arguments before approving. The service receives approved arguments. Descriptions, arguments and results may reach the model and local history. Expand the record in the requesting branch to see up to 64 KiB of text and structured data per call. [Send a summary](#send-a-summary) to share findings.

Next to the current branch’s message box, choose **+ → MCP resources and prompts**. Search for a resource or template, supply any arguments and preview the result. This works even for servers without tools. Check the source and text. Choose **Insert into draft**, edit the text and send it when ready. Switching branches or cancelling does not insert a late response into another draft. For binary content or previews exceeding 64 KiB, select text or narrow the request.

**Disabling, disconnecting, timing out or cancelling cannot undo a request already sent.** Check the external service before trying again, especially for writes. Reconnecting or reopening a session never automatically repeats the call. Disabling disconnects and cancels pending approvals. Removing the definition preserves existing history.

## Local plugins

Plugins can add commands, model tools, event listeners and workbench views. **Enable only code you trust.** Local code runs as the system user running Trees and can access other directories, credentials, the network and local commands. Custom components run in the workbench page. Project settings control where Trees calls a plugin. The workbench only loads plugins in projects that allow direct local commands.

**Windows and standalone use.** In a directory you have checked, run `trees . --single-workspace --trust-project`. This grants read/write access and direct local commands for this run and loads previously enabled plugins for that project. New plugins still need separate approval. The service does not remember this project trust on exit. Use no other permission flag with it. `--allow-shell` asks before each command and keeps plugins off.

### Import and enable a plugin

1. Choose **Settings → Plugins → Import plugin**. Enter the absolute path to a file or directory, or an npm package with a version, tag or range such as `npm:example@1.2.3`, `npm:example@latest` or `npm:example@^1.2.3`. The shared library works even with no open project. Importing saves a copy without running install scripts or the plugin.
2. Open **Project settings → Plugins** for the intended project. Check the full directory, source and version, then choose **Enable** and **Trust and enable**. You can import a private copy here. Items discovered in `.trees/plugins/` also need explicit import and confirmation. `.trees/plugins/`, discovered plugins and import sources may be symbolic links; importing copies the complete confirmed package contents.
3. Use `/` or the commands menu under **+** to pick a plugin command, fill the fields and choose **Run command**. The agent picks model tools as needed. You can turn commands and tools off separately. Open project pages and side panels from **Extensions** on the project row. Disabling removes the entries and requests cleanup. Check running processes if Trees warns that resources might still be active.

**Try the checklist.** From a source checkout, import [the Todo entry file](../../examples/plugins/todo/index.mjs) alone. Pick `/todo` in a session and enter `add Review the requirements`. Run it again with an empty field to see the numbered list. Choose **Update this plugin** on the same entry and import the entire [todo directory](../../examples/plugins/todo/). Confirm the switch in your project. On the board you can click **完成** or drag a card to mark it done. Existing tool records keep read-only snapshots.

**Try project memory.** Follow the [Handsight setup guide](../../examples/plugins/handsight/README.md) to build the local service and import the plugin directory. In the project row, choose **Extensions → 项目记忆**, then connect. Save a decision and use `/handsight` to insert it into a draft. Disable the plugin’s model tools to keep searches manual.

**Versions and removal.** Reload uses the confirmed copy. Import edits as an update and switch each project separately. A separate import gets a new identity, permissions and data. Switch back to a compatible version if necessary. Removing a shared version disables it everywhere it is in use. The plugin manages any files or external data it stores itself.

**Review before sending.** An insertion preserves your draft and attachments. A prepared task has its own draft. Check the branch and model, edit the text, add files or cancel. Only **Send** delivers the task. If delivery is uncertain, check the original operation first. A suggestion shows the material for your approval before sending it to the model. The [author guide](../../examples/plugins/README.md) covers the API and examples.

## Permissions and data

**Selecting 信任并打开 (Trust and open) in the browser allows file changes and commands without individual approval.** Commands run as your OS user without a system sandbox. They can reach other projects, credentials and the network. Check backups first. For isolation, use a separate runtime environment. [Report security issues privately](../../SECURITY.md).

Choose **添加项目** (Add project) and check the resolved directory. On macOS you can also use the folder picker. Declining trust leaves the project closed. Every session, branch and paired window shares the project's permissions. **Every paired window can manage every project on the same service.**

| Mode | How it works |
| --- | --- |
| Trusted | **信任并打开** allows writes and direct command execution. Use the permission badge to disable commands or switch to read-only. |
| Read-only | `trees .` opens a new directory read-only. Chat, history, instructions and Skills work. Project files and settings stay read-only. Active projects retain their current permissions. |
| Locked read-only | `trees . --read-only` blocks browser permission upgrades for that directory. Child and parent directories can still be opened separately with their own permissions. To enable writes, run `trees . --write` explicitly from the original directory. |
| Write | Confirm **允许写入** in the workbench or use `trees . --write`. File tools can write project files and the targets of links. Commands stay off. |
| Write and approve commands | `trees . --allow-shell` requires approval for each command. Review the path and command. Unanswered requests expire after five minutes. |

Specify a project path when using `--read-only`, `--write`, `--allow-shell` or `--single-workspace`. Use `.` for the current directory. Without a path, these options produce an error and leave projects unchanged.

Local commands require Bash. Trees uses Bash from Git for Windows on Windows and `/bin/bash` on macOS and Linux. If it cannot find Bash, the command fails to start. Commands time out after 120 seconds by default, with a maximum of 1,800 seconds. Stopping a command cannot undo earlier changes.

### Permission changes, file access, stored data and paired windows

- Click the project's permission badge to change access, review commands or close the project. Raising access takes effect immediately: the current model response keeps its round's tools, and new permissions apply from the next round. Reducing access interrupts execution. Closing the project interrupts its tasks and keeps its sessions. Check history and queued messages before resuming. Previous edits remain on disk.
- Closing a project ends active access. Trees remembers trust for up to 20 recent directories across restarts and upgrades. Reopening a remembered directory in the browser restores trusted access. To revoke trust, disable commands, switch to read-only or remove the closed project from recent projects. Reopening a closed project from the terminal on the shared service replaces saved trust with the requested permissions. A standalone foreground service uses separate access rules.
- Different names for the same directory resolve to one project. A parent directory and its child can be open together, each with its own permissions and grant.
- Ordinary file tools no longer block credential filenames, multiple hard links, control directories or symbolic links outside the workspace; `AGENTS.md`, `.agents`, `.trees` and `.git` can be read and edited by the agent. Reads return the requested line range, even for large files; writes keep a single-file size limit. Filename rules cannot identify every secret in code, example configs and outputs, and do not constrain shell commands.
- The `write` tool can overwrite a file that has not been read on this branch. `edit` and `append` require reading the file on the branch first, and a previously read version must still match, to avoid overwriting changes from other branches or windows. When replacing a file on macOS or Linux, Trees uses the system `/bin/cp` (GNU cp on Linux) to preserve access rules and extended attributes. A copy error or warning leaves the original in place. The file tool uses fixed arguments even when shell commands are disabled. When replacing a file on macOS or Linux, Trees uses the system `/bin/cp` (GNU cp on Linux) to preserve access rules and extended attributes. A copy error or warning leaves the original in place. The file tool uses fixed arguments even when shell commands are disabled.
- The shared service searches the current Node directory and standard system directories first, then `~/.local/bin`, `~/.cargo/bin` and `~/go/bin`. It does not inherit the launching shell's custom `PATH`, but with commands enabled child processes inherit the user's complete environment (`TMPDIR`, `SSH_AUTH_SOCK`, proxies, language toolchain variables, and model key variables such as `TREES_API_KEY` and `TREES_KEY_*`). The shared service uses the values from the terminal that first starts it; stop it and start again from the terminal to pick up changes. The standalone foreground service inherits the starting terminal's values. Verify paths for project-specific tools.
- Sessions, settings and preferences default to `~/.trees`. Session data is unencrypted and may contain selected skill text, file contents and command output. Use `--data-dir` for another location. The data directory may sit inside a project or be opened as a project; Git can track its files and file tools can read and write them directly, so decide accordingly. Projects on one service share connections and appearance settings. New files and directories in projects follow the running user’s `umask`, as in the standalone foreground service; data directories, databases and private records remain explicitly owner-only.
- Global instructions come from `AGENTS.md` in the data directory. Project instructions come from the workspace root. Trees loads `.agents/skills/<name>/SKILL.md` from your home directory and the workspace. Project `.trees/settings.json` can select a configured model. In a trusted project, `AGENTS.md`, project skills and `.trees/settings.json` may be symbolic or hard links, such as sharing one instruction file through `AGENTS.md -> CLAUDE.md`. Trees reads and writes the resolved target, including targets outside the project folder, as Codex, Claude Code and pi do for project instructions. Review those links before trusting a project. Settings and global instructions in the data directory, and global skills in your home directory, also follow resolved link targets. Symbolic skill directories are listed. The data directory (`~/.trees`) and subdirectories such as `attachments`, `sessions`, `plugins` and `mcp-credentials` may be symbolic links, and session directories and databases under `sessions` may be symbolic or hard links; Trees uses the resolved paths. If the data directory or a subdirectory has permissions that are too broad (writable by group or others, or owned by another user), or a private record is readable by others, Trees warns with a `chmod 700` or `chmod 600` suggestion instead of refusing to start or read.
- Save any unsent drafts before leaving a shared computer. Choose **Sign out of this browser** at the bottom of **Settings**, whether or not a project is open. This signs out the other tabs in that browser profile. Other browsers and background tasks can continue. Stopping the service alone retains the login. A standalone foreground service offers **Disconnect this window** in the same location. Other independently paired windows stay connected. See the [local security review](../verification/本机安全评估.md) for limitations.

## Install the CLI

Use the `preview` tag to install or update the CLI. Both `trees` and `trees-agent` open the same workbench.

```sh
npm install -g trees-agent@preview
trees --version
```

To install this exact build, use `npm install -g trees-agent@0.4.13-preview.25`. To build your own, run `npm ci` and `npm pack` in the checkout, then `npm install -g ./trees-agent-0.4.13-preview.25.tgz`.

If the default shared service is running, the installer asks to stop and restart it. Press **y** once to confirm. Pressing **n**, Enter or Ctrl+C, or waiting 60 seconds cancels the installation. The previous service keeps running. Without an interactive terminal the prompt cannot proceed. Retry interactively with `--foreground-scripts` if needed.

- Finish tasks before upgrading. The service blocks upgrades during active work, pending approvals, writes and unresolved saves. Back up your data after shutdown.
- Automatic restarts apply to the same global installation and default data directory. Stop a custom service with `trees-agent --stop --data-dir "/your/path"`. Stop foreground services with Ctrl+C. When using `--ignore-scripts`, stop and restart manually.
- Sessions, settings, recent projects and any explicit `--parallelism` and `--calls` limits persist across automatic restarts. Remembered model connections keep their saved keys; temporary connections and unsaved keys do not. To keep models configured through environment variables, stop the service before installing and restart it from the original terminal.
- Signed-in tabs reconnect after upgrades. Idle tabs reload. Tabs with drafts or pending submissions stay open until you refresh them. Copy important drafts before upgrading.

**Workbench recovery.** After a restart or upgrade the shared service reopens projects in their previous order. Each existing tab keeps its own place. A new window without a specific destination returns to the last project, session and branch you used. Closed, missing or replaced directories stay closed. Interrupted tasks and queues wait for your input.

Trees verifies each directory and its saved trust before restoring trusted access. Read-only locks persist on open projects. Temporary write access and command approval mode expire, leaving those projects read-only. Standalone foreground services keep their own access rules.

Before an automatic restart the service saves the open projects, their order and the last selected session and branch. If it cannot save them, the upgrade is cancelled and the service keeps running.

### Open more projects, manage the service or uninstall

`trees` and `trees-agent` use the same service, projects and settings. With nvm, select the Node version used for installation.

Run **`trees`** from any directory to open the workbench. Use **`trees .`** to open the current directory. The same user and data directory share one service. On interactive macOS terminals, Trees tries to open the browser. Otherwise use the private five-minute link in the terminal. **Closing a tab leaves tasks running.** Windows requires foreground mode.

Switch projects in the sidebar or run `trees "/path/to/project-b"`. Existing projects keep working and retain drafts. Browsers may leave a tab in the background. An open confirmation dialog keeps its current action.

| Task | Command |
| --- | --- |
| Specify a directory | `trees "/path/to/project"` or `trees --workspace "/path/to/project"` |
| Open a separate window or tab | `trees --new-window` or **在新窗口打开** in the sidebar |
| Print a link without switching windows | `trees --no-open` |
| Check service version, port and permissions | `trees --status` |
| Stop the shared service and all its projects | `trees --stop` |
| Limit the foreground service to one project | `trees . --read-only --single-workspace`. Open the terminal URL. Press Enter for another or Ctrl+C to stop. |

The shared service remembers a browser profile for 30 days. A new startup link renews the login. Use `trees --new-window` after signing out, clearing site data or changing browsers. Foreground logins last for the current window and process, up to 12 hours.

Trees listens on `127.0.0.1` and tries to reuse the previous port. Use `--port 0` to request an automatic selection or specify an available port. Repeat the same `--data-dir` for startup, status, permission changes and shutdown. The first launch sets environment models and request limits for the lifetime of the service.

To start from source, run `npm start` after `npm ci`. When rebuilding, stop the previous background service with `node dist/bin/trees-agent.js --stop` before running the new build. To uninstall, stop the service and run `npm uninstall -g trees-agent`. Sessions and settings remain.

## Development

The [workbench](../../src/web/App.tsx) calls the [application SDK](../../src/sdk/index.ts) through a [local service](../../src/server/http.ts). [Trees Agent Core](../../src/core/index.ts) schedules branches, [runs each turn and its tools](../../src/core/turn.ts), tracks history and restores sessions. The [model adapter](../../src/pi/index.ts) uses pi-ai for provider protocols and streaming. After upgrading, open your existing sessions with the same model connections and approved plugin versions. Temporary permissions still need fresh approval.

Run `npm test` with Node alone to check the business rules. No installed dependencies, project, service or model are required. After `npm ci`, run `npm run check` for type checking, linting and those tests. `npm run build` writes to `dist/` and `npm run format` formats the code.

### Choose a verification suite and check the package

Use synthetic data. Keep keys, personal paths, pairing URLs and real sessions out of commits. Follow the [development guidelines](../standards/开发与验证规范.md) and record what you verified and what remains untested. An empty test directory fails the run.

| Command | Coverage and requirements |
| --- | --- |
| `npm run test:integration` | Temporary storage, SQLite, subprocesses and the real pi-ai adapter with controlled replies |
| `npm run test:service` | Authorization, commands and reconnection on temporary loopback ports |
| `npm run test:web` | Builds the workbench, starts the local service and runs Chrome with controlled replies. Set `TREES_BROWSER` to override the executable. |
| `npm run test:package` | Builds, packs and installs offline with an empty cache in a temporary prefix. Checks upgrade confirmation and restart, both CLI names, conflicts with an existing `trees` file, permissions, crash recovery, foreground mode, assets, pairing and uninstall. Requires the system `script` utility and loopback ports. No browser or live model. |
| `npm run test:model`, `npm run test:model:web` | Separately authorized [live checks](../verification/首版实测.md) against an explicitly supplied loopback endpoint. They consume model quota. The SDK check runs without Chrome. The web check needs Chrome. |
| `npm run test:design` | Design experiments, draft protocols and requirements coverage |

The package includes the application CLI, web assets and third-party notices. It requires no further runtime downloads or compilation. Core and SDK have no standalone public entry points. Build inputs are pinned as development dependencies, so use `npm audit --include=dev`. Local installation has been tested on macOS with npm 11.

### Explore the repository

The detailed project documents are in Simplified Chinese.

- [Conversation tree](../product/会话树与上下文管理机制.md) · [Product requirements](../product/产品需求文档.md) · [Web prototype](../../prototype/README.md)
- [Documentation index](../README.md) · [Architecture](../architecture/分层架构设计.md) · [Design plan](../plans/设计推进方案.md)
- [Implementation order](../plans/首版验收与实施顺序.md) · [Acceptance coverage](../verification/README.md#验收对照) · [Test results and limits](../verification/首版实测.md)
- [Document structure](../standards/目录与文档组织规范.md) · [Review standards](../standards/文档维护与验收标准.md) · [Agent instructions](../../AGENTS.md)

**License** · [Apache-2.0](../../LICENSE). See [release preparation](../plans/开源与发布准备.md) for package checks and third-party notices.
