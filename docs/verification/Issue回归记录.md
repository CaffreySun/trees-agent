# Trees Issue 回归记录

这里按用户场景保留可重放的反例和复盘措施。新一轮分工和验收见 [Issue 协作流程](../standards/Issue协作流程.md)。GitHub 上是否关闭、当轮待办和临时日志分别由原 Issue 和项目经理会话跟踪。

## 侧栏与分支附件

2026 年 12 月 28 日复核。#8 的排序规则随 [preview.11](https://github.com/CaffreySun/trees-agent/releases/tag/v0.4.13-preview.11) 交付，#5、#6、#7、#9 随 [preview.12](https://github.com/CaffreySun/trees-agent/releases/tag/v0.4.13-preview.12) 交付。下述补强测试在 preview.12 发布后加入仓库。使用 Windows、Node.js 24.14.1、桌面 Edge、临时工作区、合成文件和受控模型响应，不能据此判断真实模型是否会主动选对工具。

| Issue | 验收口径 | 复查入口 |
| --- | --- | --- |
| [#5](https://github.com/CaffreySun/trees-agent/issues/5) 展开 | 未选中的会话能展开，切换后保留手动展开。跨工作区跳到指定分支，主动折叠后恢复默认行为 | [侧栏测试](../../test/web/sidebar.test.ts)的手动展开场景 |
| [#6](https://github.com/CaffreySun/trees-agent/issues/6) 活动 | 未选中的会话同时显示执行和异常，统计包含隐藏分支。标题截断时仍能看见图标、操作置顶按钮 | [侧栏测试](../../test/web/sidebar.test.ts)的复合状态和长标题场景 |
| [#7](https://github.com/CaffreySun/trees-agent/issues/7) 转发 | 发送方传原附件 ID，收件方获得原图、文本和二进制文件说明。跨工作区 ID 被拒绝。正文转引用时文件仍可下载 | [附件集成](../../test/integration/attachments.test.ts)和[投递界面](../../test/web/delivery.test.ts) |
| [#8](https://github.com/CaffreySun/trees-agent/issues/8) 排序 | 乙改名排到甲前面后，甲的 Agent 分叉、投递和回复都不抢回首位。查看分支也不改变已有次序 | [会话排序](../../test/integration/sdk.test.ts)和[分支排序](../../test/web/workbench.test.ts) |
| [#9](https://github.com/CaffreySun/trees-agent/issues/9) 置顶 | 跨窗口、刷新和服务重启保留置顶。取消置顶后，会话回到用户操作顺序，分支按创建时间排序。后者采用与 #8 一致的[现行需求](../product/产品需求文档.md)，与原建议的最近查看顺序有差异 | [侧栏测试](../../test/web/sidebar.test.ts)的键盘、重启和第十一条分支场景 |

### 真实旧版对照

以下命令固定了用例所在的提交和断言位置。按[对照两个提交](../standards/Issue协作流程.md#对照两个提交)准备环境。在新候选上复验时，核实相同断言的行号，再替换第二个提交。

```sh
npm run verify:fix -- v0.4.13-preview.11 ff807e6 test/integration/attachments.test.ts:223 "Agent 凭原 ID 向另一分支转发附件，接收方读到原图和文本内容"
npm run verify:fix -- v0.4.13-preview.10 3110b54 test/integration/sdk.test.ts:788 "Agent 工具创建分支、投递消息和回复不改变会话排序与已有分支顺序"
npm run verify:fix -- v0.4.13-preview.10 3110b54 test/web/workbench.test.ts:42 "侧栏分支按创建顺序稳定排列，查看和切换分支不改变顺序，新分支只新增条目"
```

- #7 在 preview.11 把 `message.attachments` 拒为未知字段，目标队列为空。修复后入队一条，接收方读到同一消息和附件。另把 `ff807e6` 补强的[投递测试](../../test/web/delivery.test.ts)放到 `db562e3`，来信里缺下载按钮。到 `9b18cfc`，来信和刷新后的详情都能下载 `编号.txt`，字节对应 `T-417`。`885ceba` 进一步限定了刷新后等待的主标题。
- #8 在 preview.10 待甲的 Agent 完成后，列表从「乙改名、甲」回跳到「甲、乙改名」。修复后保持「乙改名、甲」。用受控模型开始请求的信号隔开发送受理和后台回信，避免更早的异步更新遮住要查的现象。分支列表的旧版反例发生在首次显示，新版按创建时间倒序，切换以后次序不变。

### 返工与预防

| 证据 | 沉淀的检查与边界 |
| --- | --- |
| 12 月 18 日和 25 日，空分支主标题和空历史标题同名，导致严格匹配失败。两次修正见 `7084360`、`5569ebd` | 用[主标题定位](../../test/support/browser.ts)等待当前分支。移除一级标题限制时，空分支切换会匹配两个标题。不要用第一个匹配项掩盖歧义 |
| 12 月 28 日，侧栏和附件测试有覆盖缺口 | 在临时副本左移置顶按钮 16 像素，检查能检出 6 像素重叠。将两处下载分别替换成同长度的 `T-418`，两处字节断言分别失败。两项均为故障注入 |
| 12 月 28 日，Windows 文件候选使用本机分隔符，三个用例等待固定的正斜杠路径而超时 | [键盘操作](../../test/web/keyboard.test.ts)和[候选选择](../../test/web/interaction.test.ts)按平台精确核对实际相对路径，确认草稿、发送正文和提及的文件 ID 一致。用户传给工具的原始路径另行断言 |
| 12 月 28 日，并行工作树在 Windows 自动换行时出现 202 个格式错误 | [Git 属性](../../.gitattributes)统一代码换行。[流程测试](../../test/workflow/git.test.mjs)实际执行 Windows 换行配置下的检出，并验证对照命令拒绝错误断言、跳过和收尾失败等情况。运行 `npm run test:workflow`，本机 `npm run check` 和[持续集成](../../.github/workflows/checks.yml)均包含此项 |
| 12 月 28 日，独立验收在 `cf3d6cd` 发现带 `ERR_ASSERTION` 的普通异常也会被当成旧版断言 | `cacde44` 复核 Node 测试进程传回的断言属性和失败位置。[流程测试](../../test/workflow/git.test.mjs)分别用只有错误码、同时有名称和错误码的普通异常复查。仅对受信任提交使用 |
| 12 月 28 日，Linux 运行时查询按钮宽约 59 像素，固定偏移 60 像素会点到外面。另有重试用例第二击落空仍通过 | [压缩恢复测试](../../test/web/compression-recovery.test.ts)按两个按钮的水平交集选点，检查两次命中对象。原保护下 Windows 和 Linux 各 12 项通过。在临时副本移除防误触保护，4 个场景都检出额外重试或取消请求 |
| 12 月 23、24、25、28 日，macOS 任务未分配执行器，未开始安装 | 已由[预览版发布后检查](../../.github/workflows/preview-macos.yml)单独核实发布包。[preview.12 安装成功](https://github.com/CaffreySun/trees-agent/actions/runs/52221149917/job/161487126206)。未分配时单独补跑，不能记作安装失败或通过 |
