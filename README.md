<h1 align="center"><img src="./src/web/icon.svg" width="34" alt=""> Trees Agent</h1>

<p align="center"><strong>One conversation. Parallel branches.</strong></p>
<p align="center"><strong>English</strong> · <a href="./docs/readme/zh-CN.md" lang="zh-CN">简体中文</a></p>

Trees is an AI agent that runs locally and opens in your browser. You and the agent can branch from an earlier exchange to work on different tasks in parallel. For example, once you’ve agreed on the details of an event, one branch can draft an invitation while another reviews the schedule.

## The conversation tree

Say you agree that orders of $50 or more ship free. The agent writes a check. Now you want tests based on the requirement alone. Fork from the reply that confirmed the rule. **The test branch inherits the rule. It doesn't automatically inherit the code that came later.**

<picture>
  <source media="(max-width: 600px)" srcset="./docs/readme/branch-en-mobile.svg">
  <img src="./docs/readme/branch-en.svg" alt="A free shipping rule branches into implementation and boundary tests. The tests send one question back about an order of exactly $50.">
</picture>

Trees saves the full history of the conversation tree. Each branch has its own context, and the agent can look up records from other branches when it needs them.

- **Work in parallel.** Switch between implementation and testing. Pick up either conversation where you left off. Both branches share project files.
- **Send back one finding.** The test branch can send just the $50 case, or [a summary of selected messages](./docs/guide/en.md#send-a-summary). The recipient can follow the summary back to the original discussion.
- **Revisit an earlier idea.** Summarizing a long investigation changes only that branch’s context. If a clue turns up later, you can still [fork from the original exchange](./docs/guide/en.md#fork-from-the-original-exchange).

## Try a fork

Start with “Orders of $50 or more ship free. Restate the rule.” Wait for the reply, then ask “Write a JavaScript check using integer cents.” Once you have the code, try this prompt.

> Fork from the point where we agreed on the shipping rule, before you wrote the code. Have the new branch design three boundary cases using only the rule. Send the easiest one to miss back here.

You can also do this yourself. Click **分叉** (Fork) under the first reply and give the new branch the testing task. Once it replies, choose **分支操作 → 分支发消息** (Send to branch). Select the original branch and ask, “Exactly $50 should ship free. Does the check pass?”

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/readme/workbench-en-dark.png">
  <img src="./docs/readme/workbench-en.png" alt="The Implementation branch checks 5000 cents against the inclusive threshold. The branch panel shows one message from Boundary tests.">
</picture>

*Trees Agent 0.2.1 with scripted model replies. The interface is in Simplified Chinese.*

A `>` check would charge shipping on a $50 order. The `>=` check passes. Click **查看来源 → 发送位置** (View source → Sent from) to go back to the point where the test branch sent the message.

## Install the preview

Requires **Node.js 24.14.0+**. Trees Agent is in preview. Install the `preview` channel and run `trees` to open the workbench. The interface follows your system language (English or Simplified Chinese) and can be changed under **Settings → Language**.

```sh
npm install -g trees-agent@preview
trees
```

If the browser doesn't open, use the private, one-time link in your terminal. Select **配置模型** (Configure model) to connect a model. Run `trees --stop` to stop the background service.

For a first test on macOS or Linux, run `trees "$(mktemp -d)" --read-only --single-workspace` in place of `trees`. This opens only an empty temporary project. Press Ctrl+C to stop. Even in read-only mode, project data may reach the model.

**Before trusting a project**, check its files and instructions. Trust lets the agent edit files and run commands with your OS permissions, without a sandbox or per-command confirmation. Trees remembers trusted directories across restarts. [Permissions and data](./docs/guide/en.md#permissions-and-data) explains how to revoke access.

[Install and upgrade](./docs/guide/en.md#install-the-cli) · [Run from source](./docs/guide/en.md#quick-start) · [User guide](./docs/guide/en.md) · [Conversation tree (中文)](./docs/product/会话树与上下文管理机制.md) · [Documentation (中文)](./docs/README.md)

## Feedback and license

See the [changelog](./CHANGELOG.md) and [open an issue](https://github.com/CaffreySun/trees-agent/issues/new/choose) for a bug, an idea or a story about using Trees. We welcome feedback in English and Chinese. For now, [pull requests are limited to collaborators](./CONTRIBUTING.md). [Report security issues privately](./SECURITY.md).

Trees Agent is licensed under [Apache-2.0](./LICENSE). Third-party components retain their own licenses. The build writes their notices to `dist/THIRD-PARTY-NOTICES.txt`.
