<h1 align="center"><img src="../../src/web/icon.svg" width="34" alt=""> Trees Agent</h1>

<p align="center"><strong>在同一个会话里，和 Agent 分头工作。</strong></p>
<p align="center"><a href="../../README.md" lang="en">English</a> · <strong>简体中文</strong></p>

Trees 是一款在本机运行、通过浏览器使用的 AI Agent。你和 Agent 都能从同一段对话分出多条分支，并行推进不同的任务。比如，商定活动安排后，可以让一条分支写邀请函，另一条分支核对日程。

## 会话树如何工作

假设你们约定了「订单满 50 元包邮」，Agent 随后写出了判断条件。想让它从需求出发设计测试，就从确认规则的那一段分叉。**测试分支继承了规则，后面讨论的实现不会自动带进来。**

<picture>
  <source media="(max-width: 600px)" srcset="./branch-zh-mobile.svg">
  <img src="./branch-zh.svg" alt="满 50 元包邮的规则分出实现和测试两条分支。测试分支向实现分支发回一个问题，正好 50 元是否包邮？">
</picture>

Trees 保存整棵会话树的历史。每条分支有自己的上下文，需要时 Agent 也能查阅其他分支的记录。

- **并行工作。** 你可以在实现和测试之间随时切换，接着各自的对话继续。两条分支共享项目文件。
- **只发回关键发现。** 只发回「正好 50 元」这一条用例就够了。需要附上依据时，可以[选一段讨论发摘要](../guide/zh-CN.md#选段发摘要)，接收方能沿引用查看原文。
- **压缩后仍能回查。** 在当前分支把排查过程压缩成摘要。漏了线索，仍可[从压缩前的原文分叉](../guide/zh-CN.md#从压缩前的原文分叉)。

## 试一次分叉

先发「订单满 50 元包邮，请复述规则」。等 Agent 回复后，再发「用 JavaScript 写个判断条件，金额用整数分表示」。看到代码后，试着把分工也交给它。

> 从我们确认包邮规则、还没写代码的地方分叉。让新分支只根据规则设计三个边界用例，把最容易漏掉的那一条发回这里。

也可以自己操作。在确认规则的回复下点「分叉」，把设计用例交给新分支。拿到结果后，点「分支操作 → 分支发消息」，选择原分支，问它「正好 50 元也应该包邮。你的判断条件能通过吗？」

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./workbench-zh-dark.png">
  <img src="./workbench-zh.png" alt="实现方案收到边界测试发来的用例，用 5000 分检查包邮条件。右侧显示分支关系和投递状态。">
</picture>

*Trees Agent 0.2.1 工作台。示例使用脚本模拟模型回复。*

条件写成 `>`，正好 50 元就要付运费。写成 `>=` 才能通过这条测试。点消息下的「查看来源 → 发送位置」，就能回到测试分支发送这条用例的地方。

## 安装预览版

需要 **Node.js 24.14.0 或更高版本**。Trees Agent 目前处于预览阶段。安装 `preview` 版本后，运行 `trees` 打开工作台。

```sh
npm install -g trees-agent@preview
trees
```

如果浏览器没有自动打开，请使用终端里的一次性链接，点「配置模型」接入模型。请勿转发链接。运行 `trees --stop` 可停止后台服务。

在 macOS 或 Linux 上首次试用时，也可以把第二条命令换成 `trees "$(mktemp -d)" --read-only --single-workspace`，只打开一个临时空目录并锁定只读。按 Ctrl+C 停止。只读时项目材料仍可能发给模型。

**信任项目前请先检查文件和指令。** 信任后，Agent 能修改文件，直接以当前系统用户的权限执行命令。命令没有系统沙箱，也无需逐条确认。重启后工作台仍会记住已信任的目录。撤销方法见[权限和数据](../guide/zh-CN.md#权限和数据)。

[安装与升级](../guide/zh-CN.md#用-npm-安装) · [从源码运行](../guide/zh-CN.md#本机试用) · [使用指南](../guide/zh-CN.md) · [会话树机制](../product/会话树与上下文管理机制.md) · [文档索引](../README.md)

## 反馈与许可

欢迎查看[版本变化](../../CHANGELOG.md)，用中文或英文[提交 Issue](https://github.com/CaffreySun/trees-agent/issues/new/choose)，报告问题、提出建议或分享使用体验。目前[仅协作者可以提交 PR](../../CONTRIBUTING.md)。涉及安全或隐私的问题请[私下报告](../../SECURITY.md)。

Trees Agent 采用 [Apache-2.0](../../LICENSE)。第三方组件沿用各自的许可证，构建时会将相关声明写入 `dist/THIRD-PARTY-NOTICES.txt`。
