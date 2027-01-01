# Trees Issue 回归记录

这里按用户场景保留可重放的反例和复盘措施。新一轮分工和验收见 [Issue 协作流程](../standards/Issue协作流程.md)。GitHub 上是否关闭、当轮待办和临时日志分别由原 Issue 和项目经理会话跟踪。

> 注：本文件保留各次交付当时的检查名称和结论。凭据筛查、MCP 请求头与旧配置隔离等规则后来按「信任是用户对 Trees 的授权」的原则放开，现行行为以[本机安全评估](./本机安全评估.md)和当前测试为准；历史条目不改写。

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
| 1 月 1 日，验收 #23 时对 `/operations/*` 注入 800 毫秒延迟，移位后的「重试」「取消操作」被连续点击或触摸误触 | [队列按钮守卫](../../src/web/Queue.tsx)在按钮离开原位后仍保持 500 毫秒；[压缩恢复测试](../../test/web/compression-recovery.test.ts)在页面内即时等待行移位，并增加两个「查询较慢时」800 毫秒场景。基线 `3674cf7` 两个慢场景失败于第 172 行断言，候选通过；移除守卫的临时副本 6 个场景都检出多余的 `retryJob` 或 `cancelJob` |
| 12 月 23、24、25、28 日，macOS 任务未分配执行器，未开始安装 | 已由[预览版发布后检查](../../.github/workflows/preview-macos.yml)单独核实发布包。[preview.12 安装成功](https://github.com/CaffreySun/trees-agent/actions/runs/52221149917/job/161487126206)。未分配时单独补跑，不能记作安装失败或通过 |

## MCP 工具的授权与回执

[#10](https://github.com/CaffreySun/trees-agent/issues/10) 在 Windows、Node.js 24.14.1 和 Edge 上用隔离项目复查。测试连接真实的 stdio 子进程和回环 HTTP 服务，工具、资料和模型响应均为合成样本。用服务收到的 `tools/call` 次数核对执行，不据此判断真实模型的选择。

- [项目权限测试](../../test/service/projects.test.ts)检查打开项目不会执行自带声明中的程序，启用服务只对当前项目生效。[工作台测试](../../test/web/mcp.test.ts)检查每次调用都要审批。拒绝执行或在降权后补交旧批准，服务收到的执行请求均为零。
- [分支集成](../../test/integration/mcp-project.test.ts)让两条分支使用相同调用编号，乙先返回，各自的历史和模型输入只含本次查询结果。服务写入后丢失回执，重连和重开会话后该笔写入仍只有一次。[协议测试](../../test/integration/mcp-client.test.ts)另查 HTTP 421 不重发，属于开发阶段发现，未固定失败提交。
- 退回的两项协议反例分别涉及混淆审批目标的工具名和不能原样写入请求头的参数。下列前两条命令中，旧版在断言失败前分别多发 1 次和 2 次执行请求。修复后这两组异常输入均为零次。对合法中文和 emoji，另查请求头与正文一致。
- 工作台对真实拒绝不提示核实，丢回执时只提示一次。另让服务执行一次后返回与拒绝或参数错误相同的文本。旧版把它记成未发送。修复后历史和模型输入标明已发出并保留外部原文，工作台只提示核实一次。旧记录没有来源标识，无法据此追认执行情况。
- 分别在服务名和工具名中加第二个空格。旧版 DOM 原文正确，审批框却把两个空格显示成一个。实测两项名称的渲染宽度，只有多了空格的一项应变宽。连同原名和长工具名共批准四次，核对服务收到的目标与原请求逐一相符。在 320 像素宽的窗口重载后，历史仍能区分目标。
- 两个分支分别请求 A11、B22。暂缓两个窗口的目录刷新，以便在审批成功、目录尚未更新时检查两个入口。模拟首次提交返回 503，A11 未执行且可重试。重试成功后，旧版项目徽标仍显示「2 待批」。修复后，当前窗口的徽标和「检查请求」提示均只计一笔，打开都是 B22。另一窗口补批 A11 时宿主返回 409。B22 须单独批准，服务最终收到 A11、B22 各一次。

按[对照两个提交](../standards/Issue协作流程.md#对照两个提交)准备环境。依次复查协议、工作台、同文错误、审批目标和连续审批。

```sh
npm run verify:fix -- e66f968 11ea8a8 test/integration/mcp-client.test.ts:371 "HTTP 在发现阶段拒绝会混淆审批目标的工具名"
npm run verify:fix -- e66f968 11ea8a8 test/integration/mcp-client.test.ts:401 "HTTP 拒绝无法按原值写入参数头的字符串，中文和 emoji 在请求头与正文中一致"
npm run verify:fix -- c0deeed 229c120 test/web/mcp.test.ts:98 "工作台从分支调用真实 MCP 服务，拒绝不发送，再次允许只执行一次并返回原分支"
npm run verify:fix -- c0deeed 229c120 test/web/mcp.test.ts:120 "已发出的 MCP 请求丢失响应时提示核实，另一窗口的设置自动显示断开"
npm run verify:fix -- 229c120 2120f1b test/integration/mcp-project.test.ts:191 "外部 MCP 错误与宿主未发送提示同文时，历史和模型仍能区分实际发送的请求"
npm run verify:fix -- 229c120 2120f1b test/web/mcp.test.ts:135 "外部 MCP 服务返回与拒绝同文的错误，工作台保留原文并提示已发送和核实一次"
npm run verify:fix -- b1135ba 3f56ead test/web/mcp.test.ts:204 "MCP 审批分别保留服务名和工具名的第二个空格，重开窄窗历史仍可辨认"
npm run verify:fix -- 3f56ead 5545cee test/web/mcp.test.ts:509 "审批成功后目录刷新前两个入口都排除已办请求，失败可重试，旧窗口不能批准下一笔"
```

## MCP 配置、许可与登录

2026 年 12 月 28 日在 Windows、Node.js 24.14.1 和桌面 Edge 上复查 [#11](https://github.com/CaffreySun/trees-agent/issues/11)。使用临时项目、实际本机进程、回环服务、合成凭据和受控模型响应。按[对照两个提交](../standards/Issue协作流程.md#对照两个提交)准备环境。下面四项均在 `7290397` 的指定断言失败，在 `f8b3862` 通过。

```sh
npm run verify:fix -- 7290397 f8b3862 test/integration/mcp-config.test.ts:204 "命令行凭据值不进导入预览，直接保存、批量导入和三种导出均拒绝"
npm run verify:fix -- 7290397 f8b3862 test/integration/mcp-project.test.ts:1336 "隔离含明文凭据的旧 MCP 目标，其他定义照常使用，仅明确修复或删除才改变旧条目"
npm run verify:fix -- 7290397 f8b3862 test/integration/mcp-project.test.ts:1246 "仅破坏性提示或输出结构变化也撤销免询，其余工具照常执行"
npm run verify:fix -- 7290397 f8b3862 test/web/mcp-workbench.test.ts:484 "OAuth 发现和回调失败后可在同一弹窗显式重试，退出后焦点回到服务"
```

| 防止漏检的场景 | 正常入口和已核对结果 |
| --- | --- |
| 参数中的密钥在预览、保存或分享时暴露 | `npm test` 的[参数规则](../../test/business/mcp-config.test.ts)配合 `npm run test:integration` 的[配置转换](../../test/integration/mcp-config.test.ts)。另对离线安装的 CLI 逐个检查 `--secret-access-key`、`--private-key`、`--secret-key`、`--access-key`、`--passwd`。预览不回显，添加和批量导入均拒绝，15 次检查后清单为空。合成请求头经 Claude Code、VS Code、Codex 三种格式导出再导入后仍为密钥占位。 |
| 校验变严后旧文件泄露或整份无法使用 | `npm run test:integration` 的[项目回归](../../test/integration/mcp-project.test.ts)直接放入旧版数组，核对有问题的目标不能连接、替换或导出，正常服务可继续启用。修改其他服务仍保留原项，逐项修复或移除后重开。 |
| 只比较工具摘要会漏掉权限变化 | [项目回归](../../test/integration/mcp-project.test.ts)仅改变破坏性提示和输出结构。刷新后两项工具都须询问，拒绝后各执行零次，未变工具按原许可执行一次。另在真实审批队列中推进模拟时钟，五分钟到期后迟到批准无效，服务收到零次调用。 |
| OAuth 失败后同一弹窗仍用旧版本 | `npm run test:web` 的[工作台回归](../../test/web/mcp-workbench.test.ts)用回环授权方触发发现失败和回调失败，原弹窗再次授权成功，退出后焦点回到服务。另由 `npm run test:service` 的[项目路由回归](../../test/service/projects.test.ts)核对授权方、取消和降权。 |

另在 `npm run test:service` 中用两个配对窗口核对已记住的 OAuth 授权。让回环授权方暂时不支持 PKCE，重新授权失败后恢复支持并解锁。旧版已解锁仍显示失败。修复后只在同一目标恢复原授权时清除对应错误，服务保持停用，解锁不产生网络请求。错误口令、仅解锁请求头或其他窗口的过期操作均不能代替恢复授权。显式退出时，回环服务分别收到一次刷新令牌撤销和一次访问令牌撤销。

```sh
npm run verify:fix -- 98a6b79 03cbfb4 test/service/projects.test.ts:1169 "OAuth 重新授权失败后，只有解锁同一目标的原授权才清除错误，不自动连接或覆盖另一窗口的选择"
```

上述结果仅说明 Windows 上列出的场景。没有登录真实第三方账户，未验证付费模型行为。

## 全局设置与项目设置

[#12](https://github.com/CaffreySun/trees-agent/issues/12) 的旧检查只在空工作台要求隐藏项目入口，语言切换检查反而要求有项目时显示「项目与技能」。两项都通过也无法证明设置的[作用范围](../product/产品需求文档.md#23-配置项目指令与-skills)正确。旧版 `2626cff` 在英文全局设置多出项目页签，空工作台缺少 MCP。打开项目后，从「设置」读取 MCP 会带上项目身份，请求 `/v1/mcp`。

2026 年 12 月 28 日在 Windows、Node.js 24.14.1、Edge 159 上复查。使用隔离目录、合成技能和服务定义，未连接外部服务。`6c0d882` 与 `c4c4433` 的七项[设置测试](../../test/web/settings-scope.test.ts)均通过。下列四个场景在旧版各自的指定断言处失败，在两个候选上均通过。另在临时副本插入下述改名控件，类型检查通过，依赖检查只报告项目权限控件越界，还原后通过。这里只记录开发复查，合并与发布保护另行核实。

日常运行 `npm run check:settings` 和 `npm run test:web:required`，按[必需检查](../plans/开源与发布准备.md#核对必需检查)确认七个场景各通过一次。要复查旧版，按[对照两个提交](../standards/Issue协作流程.md#对照两个提交)准备环境，从包含 `979b75b` 的整合候选运行下列命令。该提交为七个必测场景的标题加上稳定标识，未改动断言和行号。若测试行号变化，先确认失败原因再更新位置。

```sh
npm run verify:fix -- 2626cff HEAD test/web/settings-scope.test.ts:34 "[settings:entry] 打开项目后软件设置只保留全局页签，权限快捷入口进入项目设置"
npm run verify:fix -- 2626cff HEAD test/web/settings-scope.test.ts:57 "[settings:catalog] 软件设置打开 MCP 时只读取全局定义，不借用当前项目授权"
npm run verify:fix -- 2626cff HEAD test/web/settings-scope.test.ts:133 "[settings:matrix] 无项目、单项目与同名项目切换时遍历全局页签，核对实际内容和请求"
npm run verify:fix -- 2626cff HEAD test/web/settings-scope.test.ts:401 "[settings:context] 全局设置和子弹窗无法取得项目上下文，项目设置能取得指定目标"
```

- `npm run check:settings` 先跑[正反例](../../test/settings/guard.mjs)，再按实际导出追踪全局设置的依赖，检查两张设置项表和调用目标。合法项目页面可以使用共享模块中的项目功能。把同一功能通过别名或重导出带入全局页、漏写作用范围、借项目身份读写，都应失败。
- 局部复查时，在 `npm run build` 后运行 `node --test --test-timeout=30000 test/web/settings-scope.test.ts`。用同名项目 `red/app` 和 `blue/app` 的指令路径、技能和私有服务核对来源。在各页签检查实际内容与请求，区分工作台自身的目录和会话列表刷新。全局 MCP 列表只请求 `/v1/global/mcp`，不带工作区标识。另让第二窗口改权或关闭甲，确认旧授权失效，迟到的甲服务列表不能覆盖乙。
- 单独检查弹窗是否继承了项目数据。此用例在内存中构建工作台，用同一套 React 上下文观察弹窗，保留原组件和实际服务。旧版全局弹窗能取得工作区上下文。全局设置和「断开本窗口」子弹窗都应拿不到工作区、会话树和项目设置上下文。项目设置应能取得指定项目。
- 故障注入只在临时副本中进行。先让正常检查通过。将 `Projects.tsx` 的 `ProjectAccess` 经另一模块重导出，改名为 `Contrast` 后放入全局「外观」的 `AppearanceTab`。运行 `npm run typecheck` 和边界检查。即使类型正确，后者也须报出 `project capability Projects.tsx:ProjectAccess`。还原后重新检查。这个反例只验证拦截能力，旧版对照另算。

## 单轮执行、工具与旧会话升级

[#14](https://github.com/CaffreySun/trees-agent/issues/14) 以 `0.4.13-preview.16` 为升级起点。先在没有安装依赖的检出目录运行 `npm test`，再按[开发指南](../guide/zh-CN.md#开发与验证)安装和运行集成、服务、浏览器及安装包检查。分别记录模型收到的请求、实际派发次数和已保存的终态。

| 需要复查的行为 | 复验方法 |
| --- | --- |
| 共享响应和停止 | 在[插件集成检查](../../test/integration/plugin-core.test.ts)中，同一插件写入 B、C，另一插件查询 Q。让 Q 先保存。在 B 已保存时停止发起方，C 连调用前检查都不应进入。只停等待方时 C 继续，模型依次收到 B、C、Q。关闭 SQLite 后重开，历史和快照仍可查，旧结果不重复通知 |
| 请求和参数 | [模型请求检查](../../test/integration/pi.test.ts)在重试等待中原地改动同一连接对象的密钥，旧版发送了两次，应只发一次。[原生工具](../../test/integration/plugin-pi.test.ts)仍检查原始参数，重复或超过 20 个附件时返回可纠正的具体原因。[插件与 MCP](../../test/integration/plugin-sdk.test.ts)分别核对用户拒绝、插件拒绝、同批读取成功和三项终态 |
| 文件与命令 | [工作区工具检查](../../test/integration/workspace-tools.test.ts)分别覆盖 2,000 行末尾有换行、超限末行和 2 MiB 处截断汉字。Windows 上反复在子进程写出自身编号后取消，另测超时。既要核对该进程退出，也要检查下一条命令没有写入文件。正常的非零命令仍能接续下一条。曾出现进程退出后下一条命令抢先执行，单看退出状态会漏报 |
| 独立前台退出 | [命令行测试](../../test/web/cli-language.test.ts)在中英文停止提示出现后立即发送 Ctrl+C，均须正常退出。移除旧工具包间接带入的信号监听后，曾出现进程被信号直接终止。复查时可在隔离进程把提示写出后暂停在本次输出返回前，核对 Trees 此时已能响应停止请求 |
| 安装包 | 从空依赖目录安装后运行 `npm run test:workflow`，确认 YAML 解析器有直接声明。用[安装包测试](../../test/package/install.test.ts)核对锁文件、构建来源生成的声明和实际安装结果。移除的两个包不应由其他开发依赖带回 |

**旧版对照。** 在隔离目录用发布的 CLI、回环模型和本机 MCP 建两条会话。一条写入两张插件卡片，记录 MCP 拒绝、成功和连接丢失，正文输出到一半时排入补充消息并停止。另一条在 MCP 已收到请求且未回执时排入消息，再结束自建进程。保留原始数据目录和项目身份，分别从原样副本重开，避免用上一轮已恢复的数据做下一组对照。

先不操作，检查原消息、卡片、授权和队列。只有在途调用新增一次「结果未知」，外部服务没有新请求。分别验证「继续」到第二轮才带上补充消息，「恢复处理队列」在首轮就带上。最后从同一出处分叉，压缩后回查原记录，再明确批准一笔新的调用，核对只增加一次派发。回环响应可验证执行顺序，无法据此推断真实模型的意图理解。

## Windows 私有记录与文件链接

[#15](https://github.com/CaffreySun/trees-agent/issues/15) 的旧版对照是 `a666cc3`。在普通 Windows 账户下，即使手工把文件限制为仅本人可读写，服务依然拒绝自己写入的记录。另有用例在准备符号链接时就遇到 `EPERM`。复查时在同一身份、同一磁盘分别运行 `npm run test:integration` 和 `npm run test:service`。按用例名对照旧版的 17 项和 8 项失败，另计新增用例和跳过原因。

| 入口 | 复查动作和应有结果 |
| --- | --- |
| [项目与工作台](../../test/integration/projects.test.ts) | 记住项目、重开、撤销，再提交旧预览。重开时能恢复有效信任，撤销后不能复用。只有路径的旧列表不授权。保存中途放宽原件权限或替换临时文件都应中止，原件内容不变。 |
| [浏览器登录](../../test/service/browser-logins.test.ts) | 通过回环 HTTP 配对，重启后登录仍生效。退出后同一凭据失效，其他浏览器继续可用。用[真实文件权限](../../test/support/private-file.ts)增加普通用户组的读取权限，读取和覆盖均须失败。恢复权限后再登录。 |
| [升级](../../test/service/projects.test.ts) | 空闲时保存并准备升级。任务、审批或保存尚未完成时拒绝。工作台无法保存时旧服务仍可用，恢复文件权限后重试，保存最后一次位置和权限变更。 |
| [数据库和恢复](../../test/integration/sdk.test.ts)、[设置](../../test/integration/settings.test.ts)、[工具](../../test/integration/workspace-tools.test.ts)与[静态资源](../../test/service/http.test.ts) | 在 Windows 用目录联接验证目录改向，文件硬链接单独检查。仅创建文件符号链接返回 `EPERM` 时跳过该项，在 Linux 补验真实符号链接。核对链接外的文件未被读出、覆盖或清理。 |

对工作台和登录记录，在权限检查之后、打开文件之前换入内容相同的新文件。两者都必须拒绝本次读取。另查工作台启动时记录已损坏的情况。直接升级不能用空清单覆盖损坏文件，用户重新打开项目后可以保存新清单。

[日常检查](../../.github/workflows/checks.yml)在拉取请求、主分支和候选分支推送时用 Windows 运行这七个文件。Linux 继续运行完整集成和服务测试。Windows 的持久登录和升级用例直接启动本地服务，命令行独立前台的安装验证另计。

## 项目控制文件链接

[#16](https://github.com/CaffreySun/trees-agent/issues/16) 的旧版对照是 `cc25278`。旧版把已信任项目根目录的 `AGENTS.md -> CLAUDE.md`、指向项目内文件的 `SKILL.md` 和 `.trees/settings.json` 都拒为 `unsafe_control_file`。修复后按解析后的目标读写，符号链接和硬链接都适用，目标可以在项目目录外，与其他编程 Agent 对项目指令的处理一致。数据目录设置、全局指令和主目录技能当时仍要求独立文件（#18 起均已放开，见下节）。

| 入口 | 复查动作和应有结果 |
| --- | --- |
| [设置与配置](../../test/integration/settings.test.ts) | 项目根目录 `AGENTS.md`、项目技能 `SKILL.md` 和 `.trees/settings.json` 分别以硬链接和同目录符号链接指向普通文件，打开后能读到指令、技能正文和项目默认模型。保存项目默认时，符号链接保留并更新目标，硬链接路径改为独立文件。三类链接指向项目外文件时同样可读取，保存项目默认会更新项目外的目标文件。全局设置、数据目录 `AGENTS.md` 与主目录 `.agents/skills` 中的链接当时仍返回 `unsafe_control_file`，#18 起也按解析目标读写。 |

```sh
TMPDIR=/private/tmp npm run verify:fix -- cc25278 5732bdc test/integration/settings.test.ts:244 "已信任项目的控制文件可以链接到项目内的硬链接文件"
TMPDIR=/private/tmp npm run verify:fix -- cc25278 5732bdc test/integration/settings.test.ts:244 "已信任项目的控制文件可以链接到项目内的符号链接文件"
```

macOS 上 `TMPDIR` 默认指向 `/tmp`，栈中的实际路径为 `/private/tmp`；对照脚本要求两者一致，否则会误报「unexpected error」。符号链接用例在未授予文件符号链接权限的 Windows 账户下跳过，硬链接用例在 Windows 也可复查。

## 共享后台 umask 与命令环境

[#20](https://github.com/CaffreySun/trees-agent/issues/20) 的旧版对照是 `6ff68cf`。旧版共享后台在 `host()` 设置 `process.umask(0o077)`，项目里新建的文件和目录变成 `0600`、`0700`，与独立前台按用户 `umask` 得到的 `0644`、`0755` 不一致；命令子进程的环境中只有 `PATH`、`LANG`、`HOME`、`TMPDIR`，`SSH_AUTH_SOCK`、代理和 `AWS_PROFILE` 等用户环境都丢失了，而且命令行入口读取 `TREES_API_KEY`、`TREES_KEY_*` 后会从环境里删除，用户无法在命令里使用自己的模型密钥。修复后已信任项目按启动用户的 `umask` 创建文件和目录，数据目录、数据库与私有记录仍显式限制为仅当前用户可访问；启用命令后子进程继承用户的完整环境（包括 `TREES_API_KEY`、`TREES_KEY_*`），`commandSearchPath` 存在时 `PATH` 仍使用该值。

| 入口 | 复查动作和应有结果 |
| --- | --- |
| [工作区工具](../../test/integration/workspace-tools.test.ts) | 在进程环境设置 `TREES_TOOL_TEST_KEY`、`TREES_API_KEY` 和 `TREES_KEY_TEST` 后执行命令，三个变量都原样传给子进程。另设 `commandSearchPath` 运行命令，`PATH` 等于该值，其他用户环境变量照常继承。 |
| [共享后台](../../test/web/background.test.ts) | 以 `umask 022` 从首个终端启动共享后台，再由另一个项目执行命令：`SSH_AUTH_SOCK`、`AWS_PROFILE`、`TREES_API_KEY` 和 `TREES_KEY_PROBE` 都来自启动终端，`TMPDIR` 也继承该终端的值；`PATH` 仍为共享搜索路径，不含首个终端的私有目录或项目目录。项目内新建目录为 `0755`、文件为 `0644`，数据目录 `.trees` 及其全部记录的组和其他用户权限位都为零。 |

```sh
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf 13fa9be test/integration/workspace-tools.test.ts:375 "命令从工作区启动且继承完整用户环境，包括模型密钥变量，超长输出标记截断，取消会收到进程退出"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf 13fa9be test/integration/workspace-tools.test.ts:408 "命令沿用调用方设置的工具搜索路径，同时继承其他用户环境"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf 13fa9be test/web/background.test.ts:488 "正式命令行复用配对网页，项目指令、工具与草稿相互独立，能使用后台启动后安装的用户工具"
```

macOS 上 `TMPDIR` 默认指向 `/tmp`，栈中的实际路径为 `/private/tmp`；对照脚本要求两者一致，否则会误报「unexpected error」。后台用例在旧版先停在写入 `env.txt` 后的断言（第 488 行），项目文件和目录的权限由同一用例后面的 `statSync` 断言（第 498、499 行）核对，不在旧版对照中单独失败。若测试行号变化，先确认失败原因再更新位置。

## 新建会话页面

[#17](https://github.com/CaffreySun/trees-agent/issues/17) 的旧版对照基线是 `cc25278`，候选是 `da244dc`（含实现提交 `aa025c3`）。2026 年 12 月 31 日在 macOS、Node.js 24.14.0、无头 Chrome（playwright-core）和临时工作区复查。用例使用合成模型响应，没有连接真实模型，也未在 Windows 上运行。

`TMPDIR` 为空时 macOS 的 `/tmp` 指向 `/private/tmp`，`verify:fix` 的断言路径比较会找不到失败位置。运行对照和完整工作台检查前把 `TMPDIR` 设为实际目录（如 `TMPDIR=/private/tmp`）。这一现象在未改动的 `main`（`cc25278`）上同样出现，与本次改动无关。

```sh
npm run verify:fix -- cc25278 da244dc test/web/workbench.test.ts:135 "从侧栏新建会话在主阅读区打开页面，侧栏可用，取消回到原分支并保留草稿"
```

- 旧版点击侧栏「+」后调用 `Modal` 创建原生 `<dialog>` 模态层。同一用例在基线 `cc25278` 的第 135 行断言失败（找到 1 个 dialog），在候选 `da244dc` 通过。
- 该用例同时核对：主阅读区显示新建会话页且无任何 dialog、页面标题与项目高亮、侧栏保持可见、名称和首条任务都为空时禁用创建、刷新不保留临时的新建会话页而回到进入前的会话、切换回原会话再进入仍保留名称与首条任务草稿、Esc 不离开页面、取消回到进入前的会话和分支、390 px 窄屏从导航进入不横向溢出并保留工作区草稿。
- 其余工作台回归在[附件](../../test/web/attachments.test.ts)、[模型](../../test/web/models.test.ts)、[生命周期](../../test/web/lifecycle.test.ts)、[后台与页面](../../test/web/background.test.ts)、[插件交接](../../test/web/plugin-handoffs.test.ts)、[独立插件](../../test/web/plugin-standalone.test.ts)、[项目](../../test/web/projects.test.ts)、[超时](../../test/web/timeout.test.ts)与[英文界面](../../test/web/language.test.ts)测试中改为页面入口；产品需求、设计文档、中英文指南、原型说明与验收对照摘要已同步。

验证范围与结果：

- `TMPDIR=/private/tmp npm run test:web:required`（实现提交 `aa025c3`）：254 项，252 项通过，2 项按环境条件跳过，0 项失败；日志另报告七个设置回归用例各通过一次。`da244dc` 补入刷新断言后，工作台测试文件 9 项单独重跑全部通过；类型检查和 Biome 在测试改动后重新运行并通过。
- `TMPDIR=/private/tmp npm run check`（`aa025c3`）：类型检查、Biome、业务测试（含 i18n 目录检查）、设置作用范围检查和工作流测试均通过。
- `npm run test:design`（`aa025c3`）：原型与验收对照检查通过，验收原文摘要已随 PRD 验收场景的措辞更新而重算；20 + 46 + 7 + 36 项与 43 个子项仍各自映射一次。
- 未运行需要真实模型的 `test:model:web`；没有验证 Windows、真实系统字体渲染或真实屏幕阅读器中的表现。

## 已信任项目的文件访问、控制文件与链接

[#18](https://github.com/CaffreySun/trees-agent/issues/18) 的旧版对照是 `6ff68cf`。旧版在普通文件工具、项目打开、数据目录和插件导入阶段以 `linked_file`、`protected_path`、`outside_workspace`、`unsupported_file`、`unsafe_control_file`、`unsafe_data_directory`、`unsafe_data_permissions`、`data_in_workspace`、`unsafe_database_file`、`invalid_plugin_package_source` 等拒绝硬链接、项目内外的符号链接、控制目录、凭据文件名、`AGENTS.md`/`.agents` 写入、数据目录及子目录链接与权限放宽、会话目录/数据库链接与硬链接、私有记录权限放宽或硬链接、数据目录与项目互相包含、超过 16 MiB 文件的按范围读取，以及插件包内 `.bin`、`.package-lock.json`、npm 标签/范围和数据目录内来源。候选分支 `fix/trust-file-access` 按「信任即授权」放开这些限制：数据目录、子目录、私有记录权限过宽时只提示 `chmod 700`/`chmod 600`，会话目录与数据库跟随符号链接和硬链接，私有记录跟随硬链接，移除 `data_in_workspace`，数据目录可放在项目内或作为项目打开；工作区与命令提示词改为描述性说明；保留未信任只读、只读/逐条确认、项目之间的重叠检查、数据目录运行中被替换或删除（`unsafe_data_directory`）、目录身份核对、私有记录新写入的私有权限和静态资源的链接检查。

| 入口 | 复查动作和应有结果 |
| --- | --- |
| [工作区工具](../../test/integration/workspace-tools.test.ts) | 硬链接文件可读取、被 `@` 列出、编辑和写入，写入只替换当前名字；项目内指向项目外的文件与目录符号链接、项目目录外的普通路径均可读写和浏览，符号链接项正常列出；`AGENTS.md`、`.agents`、`.trees`、`.git` 与 `.env*`、`id_rsa`、`*.pem`、`credentials.json` 等普通文件同等可读写；超过 16 MiB 的日志按 `offset`/`limit` 分页读取，编辑和写入仍受 16 MiB 上限限制；原有的版本核对、只读、取消和效果审计保持不变。 |
| [设置与配置](../../test/integration/settings.test.ts) | 项目与数据目录中的全局控制文件及主目录技能可以是硬链接或指向外部目标的符号链接，符号链接技能目录正常列出；数据目录本身及子目录的符号链接会解析真实路径；数据目录、子目录和私有记录权限放宽时提示 `chmod 700`/`chmod 600` 而不拒绝启动或读取；数据目录可以放在项目内或作为工作区打开（`data_in_workspace` 已移除），运行中被替换仍返回 `unsafe_data_directory`；工作区和命令提示只保留授权边界与描述性说明，不再要求永不传输密钥或先取得系统操作授权。 |
| [项目与目录](../../test/integration/projects.test.ts) | `.ssh`、`.aws`、`.git` 及包含敏感路径段的具体目录可以打开并信任；数据目录及其子目录可作为项目打开，父子项目重叠仍由 `overlapping_workspace` 拒绝；数据目录可放在工作区内部；工作台和最近记录权限放宽仍可读取并返回 `chmod 600` 提示，硬链接或权限放宽不破坏已记住信任，损坏内容仍报 `invalid_workbench`/`invalid_recent`。 |
| [附件](../../test/integration/attachments.test.ts)、[会话](../../test/integration/sdk.test.ts)、[凭据](../../test/integration/mcp-credentials.test.ts)与[插件](../../test/integration/plugin-packages.test.ts) | `attachments`、`sessions`、`mcp-credentials`、`plugins` 子目录可为符号链接，会话目录和 `state.db` 等数据库可为符号链接或硬链接，保存、解锁、删除和重开都作用于解析后的路径；子目录权限放宽时提示并继续使用；插件发现和本地导入跟随符号链接，`.trees/plugins` 可为符号链接，导入完整复制 `.env`、`.npmrc`、`credentials.json`、`.bin`、`.package-lock.json` 等文件；npm 来源接受标签与范围，数据目录内不递归的独立来源可导入；数据迁移后目录身份变化或运行中缓存目录改向仍拒绝。 |

```sh
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/workspace-tools.test.ts:356 "文件工具跟随项目内外的符号链接读写和浏览，目录链接列出目标内容"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/workspace-tools.test.ts:538 "硬链接文件可读、列出、编辑和写入，写入只替换当前名字"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/workspace-tools.test.ts:574 "超过 16 MiB 的文件按请求的行范围读取，编辑和写入仍受大小上限限制"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/settings.test.ts:204 "数据目录与全局控制文件的硬链接按目标读写"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/settings.test.ts:204 "数据目录与全局控制文件的符号链接按目标读写"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/plugin-packages.test.ts:330 "只读当前副本中受信任的资源，拒绝入口越界、数据目录链接和副本更改，完整复制包内容"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/plugin-packages.test.ts:390 "插件发现与导入跟随符号链接，.trees/plugins 可为符号链接，指向数据目录仍拒绝"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/projects.test.ts:623 "数据目录可作为项目打开"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/settings.test.ts:61 "只允许项目选择已授权的模型，指令和技能保留来源与版本，连接凭据不进入视图"
TMPDIR=/private/tmp npm run verify:fix -- 6ff68cf fix/trust-file-access test/integration/settings.test.ts:244 "数据目录可以放在项目目录内"
```

其余数据目录（含子目录）符号链接和插件包链接用例在旧版会在打开或导入阶段直接抛出 `unsafe_data_directory`、`outside_workspace` 或 `invalid_plugin_package_source`（不是断言失败），候选上均通过。候选分支验证：`TMPDIR=/private/tmp npm run check`（业务 135 项、workflow 6 项及类型、lint、设置检查）、`TMPDIR=/private/tmp npm run test:integration`（358 项，357 项通过，1 项 Handsight 未配置 `TREES_HANDSIGHT_TEST_ENTRY` 跳过）、`npm run test:service`（39 项）、`TMPDIR=/private/tmp npm run test:package`（13 项）和 `npm run test:design`（8 项及协议、覆盖检查）通过。

## 参考窗口与自动压缩

[#21](https://github.com/CaffreySun/trees-agent/issues/21) 的旧版对照基线是 `1fe7bd1`，候选是 `e8c3bb8`（实现与测试提交 `67851d8`，随后仅补指南文档并 amend）。2027 年 1 月 1 日在 macOS（Darwin 25.6.0 arm64）、Node.js 24.14.0 上用临时项目和合成模型响应复查，没有连接真实模型或网关，也未在 Windows 上运行。

旧版对未填写上下文窗口、但模型名匹配本地同名预设的自定义模型（如 `org/gpt-4o`、`demo-lab/deepseek-v4.1-flash`）只在界面用 `windowReference` 显示占用，`contextUsage` 仍返回 `window: undefined`，容量判断、90% 自动省略、自动摘要压缩和超限暂停都不生效。修复后 `resolveModel` 另返回用于容量估算的有效 `window`：预设有内置窗口，自定义优先已配置窗口，未配置时借用本地同名预设的参考窗口；Pi 的测量和请求前检查使用它。流式请求模型仍保留 `contextWindow: 0`，公开连接仍保持 `contextWindow: undefined` 与 `windowReference`，参考提示继续显示且不伪装成用户配置；发给服务商的请求字段、工具和重试规则不变。未匹配到参考窗口时仍显示未知百分比，不做压缩或超限判断。

macOS 上 `TMPDIR` 默认指向 `/tmp`，栈中的实际路径为 `/private/tmp`；对照脚本要求两者一致，否则会误报「unexpected error」。运行对照和完整工作台检查前把 `TMPDIR` 设为实际目录（如 `TMPDIR=/private/tmp`）。这一现象在未改动的 `main`（`1fe7bd1`）上同样出现，与本次改动无关。

```sh
TMPDIR=/private/tmp npm run verify:fix -- 1fe7bd1 e8c3bb8 test/integration/sdk.test.ts:43 "网关前缀后的完整模型名借用参考窗口估算容量，配置状态和参考来源保持区分"
TMPDIR=/private/tmp npm run verify:fix -- 1fe7bd1 e8c3bb8 test/integration/sdk.test.ts:84 "未填写窗口但匹配参考窗口时，自动省略较早的工具结果腾出请求空间"
TMPDIR=/private/tmp npm run verify:fix -- 1fe7bd1 e8c3bb8 test/integration/sdk.test.ts:107 "未填写窗口但匹配参考窗口时，接近上限仍会先自动摘要压缩再推进请求"
TMPDIR=/private/tmp npm run verify:fix -- 1fe7bd1 e8c3bb8 test/integration/sdk.test.ts:131 "未填写窗口但匹配参考窗口时，估算超限按现有规则暂停分支且不照常发送请求"
```

四条命令在基线 `1fe7bd1` 均停在指定行的断言，在候选 `e8c3bb8` 均通过：

- 第 43 行：旧版 `contextUsage.window` 为 `undefined`（期望 `1048576`）；修复后引用窗口用于估算，`reserve` 仍为连接配置的输出预留，已配置窗口连接返回自己的值，未匹配的模型仍为 `undefined`，公开连接 `contextWindow` 仍为空。
- 第 84 行：旧版没有按参考窗口腾空间，5 页已确认工具结果都不会被省略（第 84 行 `omitted` 为 `undefined`）；修复后较早结果被省略为回查提示，请求中带 `Successful result omitted`，模型仍收到全部 5 次读取和最终答复。
- 第 107 行：旧版不触发自动摘要，`replacements` 没有 `automatic` 条目，第二条大消息直接发出；修复后先生成摘要（不带工具的独立请求）再以摘要继续，`packets` 从 1 变为 3。
- 第 131 行：旧版不按参考窗口拦截，分支没有暂停（`stopped` 为 `undefined`），还向测试服务商发送了 300,000 字符的消息并收到回复；修复后按现有超限规则暂停为 `queue_overflow`，保留 1 条排队消息和 `overflow.limit`，请求数为 0。
- 同一文件新增守卫用例「匹配不到参考窗口时不压缩也不按未知窗口判为超限」：未匹配模型发送 300,000 字符后仍照常请求一次、分支未暂停、`contextUsage.window` 为 `undefined`、没有替换记录。

工作台回归在[交互测试](../../test/web/interaction.test.ts)的「已有网关显示参考窗口，可在输入框旁校准，保留草稿且不请求模型」中核对：未配置窗口的 `demo-lab/deepseek-v4.1-flash` 显示参考 OpenRouter 与 `1,048,576 tokens`，不出现「窗口大小未知」，草稿保留且不请求模型；在用量菜单填入 `64000` 后显示配置窗口并去掉参考提示。

验证范围与结果：

- `TMPDIR=/private/tmp npm run verify:fix -- 1fe7bd1 e8c3bb8 …`：上述四条均输出 `RED: expected assertion failed` 和 `GREEN: same test passed`。
- `TMPDIR=/private/tmp npm run check`（`e8c3bb8`）：类型检查、Biome（0 错误，11 条既有警告）、业务 136 项、设置作用范围检查和 workflow 6 项通过。
- `TMPDIR=/private/tmp npm run test:web`（实现提交 `67851d8`）：包含类型检查与构建，工作台 256 项中 254 项通过，2 项按环境条件跳过，0 项失败。`e8c3bb8` 仅改动指南文档，其后重新运行了 `check` 和 `test:design`。
- `npm run test:integration`（`67851d8`）：378 项中 376 项通过，2 项按环境条件跳过，0 项失败。
- `npm run test:service`（`67851d8`）：39 项通过。
- `npm run test:design`（`e8c3bb8`）：设计实验 8 项、协议检查和验收对照通过；验收摘要已随产品需求文档第六章改动重算，20 + 46 + 7 + 36 项与 43 个子项仍各映射一次。
- 未运行需要真实模型的 `test:model` 和 `test:model:web`；参考窗口仍是本地预设的估算值，未验证真实网关实际支持的窗口、真实模型对压缩后摘要的理解，或服务商在参考窗口之外另行拒绝超限时的实际返回（沿用现有 `provider_context_limit` 规则与检查）。未在 Windows、其他 Node 版本或实体手机窄屏中复查。

## 新建会话页与项目首页版式

[#22](https://github.com/CaffreySun/trees-agent/issues/22) 的旧版对照基线是 `e84980d`，候选是 `99f4cc0`。2027 年 1 月 1 日在 macOS、Node.js 24.14.0、无头 Chrome（playwright-core）和临时工作区复查。用例使用合成模型响应，没有连接真实模型，也未在 Windows 上运行。

新建会话页的主容器曾带 `compose` 类，与[对话输入框](../../src/web/conversation.css)的 `.compose` 同名。构建后的 `app.css` 中 `.compose` 排在 `.welcome` 之后，同优先级下覆盖了欢迎页布局：整页被画成带 1px 边框、19px 圆角和投影的卡片，聚焦时边框变绿，内容落入两列网格，项目图标也因 `compose` 状态被隐藏。

无头 Chrome 实测（`getComputedStyle`，1440×900，同一临时项目，先看空项目首页，再创建会话后经侧栏「+」进入新建会话页）：

| 页面 | 主容器 class | border | 圆角 | 投影 | grid-template-columns | padding | 项目图标 | `.opening-form` 位置与宽度 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 项目首页 | `welcome opening-page` | 0px | 0px | none | `1120px` | `56px 16px 32px` | 1 | x=527，y=202.95，宽 674 |
| 新建会话页（旧 `e84980d`） | `welcome opening-page compose` | 1px | 19px | `rgba(30, 41, 59, 0.05) 0px 4px 20px 0px` | `593.641px 523.359px` | `56px 12px 10px` | 0 | x=301，y=143.95，宽 593.6 |
| 新建会话页（`99f4cc0`） | `welcome opening-page`，`data-compose="true"` | 0px | 0px | none | `1120px` | `56px 16px 32px` | 1 | x=527，y=202.95，宽 674 |

旧版聚焦会话名称输入框时，主容器边框变为 `color(srgb 0.44451 0.688039 0.620784)` 并保留投影；修复后聚焦时主容器 border 0px、shadow none。修复后两页的 `section` 直接子元素相同（项目图标、标题、项目行、表单），只有标题文字和「取消」按钮不同。

修复把主容器的状态改为独立的 `data-compose` 属性，不再复用输入框类名，并让新建会话页显示与项目首页相同的项目图标。页面里其它聊天区类名一并处理：拖放覆盖层 `.compose-drop` 改为 `attachment-drop`（输入框与新建会话页共用），移除已无元素使用的 `.starter`、`.start-note` 样式。

```sh
TMPDIR=/private/tmp npm run verify:fix -- e84980d 99f4cc0 test/web/workbench.test.ts:237 "新建会话页与项目首页版式一致，主容器不套用聊天输入框样式"
```

- 同一用例在基线 `e84980d` 第 237 行断言失败（主容器 `borderTopWidth` 为 `1px`，期望 `0px`），在候选 `99f4cc0` 通过。
- 用例同时核对：空项目首页与新建会话页的主容器版式对象一致（border 0、圆角 0、无投影、单列网格、display 与 padding 相同）、`section` 结构一致、项目图标与权限标记存在、表单位置与宽度一致、聚焦会话名称后主容器仍无边框和投影、页面不含 `.compose`、`.compose-wrap`、`.compose-top`、`.compose-actions`、`.compose-drop`、`.starter` 或 `.start-note`、只有新建会话页显示「取消」。#17 的行为断言（非模态、侧栏可用、取消返回、刷新不保留新建会话页、草稿保留、空名称与首条任务禁用、窄屏不溢出、Esc 不离开页面）在原用例中保持通过。

验证范围与结果：

- `TMPDIR=/private/tmp npm run verify:fix -- e84980d 99f4cc0 …`：输出 `RED: expected assertion failed` 与 `GREEN: same test passed`。
- `TMPDIR=/private/tmp npm run check`（`99f4cc0`）：类型检查、Biome（0 错误，10 条既有警告）、业务 136 项、设置作用范围检查和 workflow 6 项通过。
- `TMPDIR=/private/tmp npm run test:web:required`（`99f4cc0`）：257 项中 255 项通过，2 项按环境条件跳过，0 项失败；日志另报告七个设置回归用例各通过一次。
- `npm run test:design`（`99f4cc0`）：设计实验 8 项、协议检查和验收对照通过（20 + 46 + 7 + 36 项与 43 个子项各映射一次）。
- 未运行需要真实模型的 `test:model` 和 `test:model:web`；没有验证 Windows、真实系统字体渲染或真实屏幕阅读器中的表现；2 项跳过沿用原有环境条件。

## Linux CI 上的浏览器压缩用例竞态

[#23](https://github.com/CaffreySun/trees-agent/issues/23) 的两条浏览器用例在 Linux CI 的 `test:web:required` 中偶发失败（run 53078843260、53082645905 与 53081923262），基线 `be3d455`。2027 年 1 月 1 日在 macOS（Darwin 25.6.0）、Node.js 24.14.0、无头 Chrome（playwright-core 1.66.0）和临时工作区复查；用例使用合成模型响应，没有连接真实模型，也未在 Linux CI 或 Windows 上直接重跑。两条都是测试的等待或计数方式与异步时序竞态，产品逻辑不需要改动。

**连续触摸发送压缩。** `test/web/compression-recovery.test.ts` 先用 `doubleClick(..., 'touch')` 在发送按钮上触摸一次并等待命令标签隐藏，再在同一坐标触摸第二次。第一次触摸启动压缩，`compressAll()` 同步置 `submitting`、`busy`，并以 `samePending` 禁用发送按钮；受理回执返回后命令标签清除，按钮恢复可用，草稿仍保留。等待标签隐藏把两次触摸的间隔拉长到「两次本地请求 + 压缩任务 + React 渲染」的耗时。在慢环境里该间隔超过浏览器的多击判定窗口时，第二次触摸被浏览器算成新的单击（`click.detail === 1`），此时命令已清除，`send()` 把保留的草稿作为普通消息发出，得到 `['replace', 'send']`。在 macOS 上用临时副本给 `**/commands` 注入 800ms 延迟即可稳定复现该断言失败；临时探针显示正常速度下第二次触摸的 `click.detail === 2`，被发送按钮的 `e.detail > 1` 保护忽略，且压缩等待期间按钮为禁用状态。

修复不改产品行为：用例在 `**/commands` 上暂存响应，保证第二次触摸发生在同一次连续触摸且命令仍在处理中；核对两次触摸坐标都命中发送按钮、等待期间标签可见且发送按钮禁用；放行响应后断言只提交一次 `replace`、草稿保留且历史仅一条摘要；回执清除标签后，再以浏览器多击后续点击（`detail === 2`）触发同一坐标，断言仍不会发送草稿；最后由 Enter 正常发出保留的草稿。

**回执丢失后的自动查询。** `test/web/compress.test.ts` 的失败用例等待 POST `/commands` 的响应后中止它。页面 `fetch` 拒绝时，`Tree.send`（`src/web/App.tsx`）在不确定分支自动 GET `/operations/{operationId}` 核对原操作，这不是 `useQueryCompression` 或 `CompressionSync` 的轮询。界面出现「压缩失败」提示、命令标签清除和「重试」按钮都以这次查询已返回为条件。用例用 `page.on('request')` 统计 `/operations/` 请求数，却在界面等待之后立刻断言 `checks === 1`；Playwright 的请求事件由浏览器网络事件异步送达，可能晚于页面读完查询响应并完成渲染，于是 CI 出现界面已显示结果而 `checks` 仍为 0。`times: 1` 的命令路由在首次处理后会解除拦截，查询请求可绕过 Fetch 拦截直连本地服务，进一步失去事件顺序保证。同一文件里相邻的「自动查询到完成」用例有同样的计数方式，一并修正。

修复在放行响应前用 `page.waitForRequest` 监听 `/operations/` 请求，先等到事件到达再断言界面和 `checks === 1`，保留原有请求次数、历史、草稿和发送按钮断言。没有增加固定等待。

两条都是纯测试改动，产品代码在 `be3d455` 和候选之间相同，`verify:fix` 在旧版和候选运行同一测试无法区分，因此改用可重放证据：

```sh
# 在临时副本中给 **/commands 注入 800ms 延迟：旧版用例在第 156 行失败，实际 ['replace', 'send']；候选用例通过
TMPDIR=/private/tmp node --test --test-timeout=30000 --test-concurrency=1 --test-name-pattern="连续触摸发送压缩时|首次受理回执丢失后自动查询到" test/web/compression-recovery.test.ts test/web/compress.test.ts
```

- 上述命令循环 20 次，每次 3 项通过、0 项失败；另在 4 个 CPU 占用进程下循环 5 次，同样全部通过。
- 旧版基线用例注入 800ms 延迟后复现 `AssertionError ... actual: [ 'replace', 'send' ], expected: [ 'replace' ]`（原有 CI 失败 run 53078843260、53082645905 的同一断言）；候选用例在受理前后各注入 800ms 延迟后通过。
- `TMPDIR=/private/tmp npm run check`（候选）：类型检查、Biome（0 错误，10 条既有警告）、业务 136 项、设置作用范围检查和 workflow 6 项通过。
- `TMPDIR=/private/tmp npm run test:web:required`（候选）：257 项中 255 项通过，2 项按环境条件跳过，0 项失败；日志另报告七个设置回归用例各通过一次。
- `npm run test:design`（候选）：设计实验 8 项、协议检查和验收对照通过（20 + 46 + 7 + 36 项与 43 个子项各映射一次）。
- 本次只改测试和本记录，没有改变产品行为，因此未改设计文档和 CHANGELOG；未运行需要真实模型的 `test:model` 和 `test:model:web`，未在 Linux CI 或 Windows 上直接重跑。同一文件的触摸移位用例（查询失败后取消操作）依赖 `Queue.guardClick` 的 500ms 移位窗口，首击只等待一次本地查询，本次未出现失败也未改动。

## 删除分支与运行中先停后删

[#24](https://github.com/CaffreySun/trees-agent/issues/24) 的旧版对照基线是 `afd1d62`，候选是 `772b86d`。2027 年 1 月 1 日在 macOS（Darwin 25.6.0 arm64）、Node.js 24.14.0、无头 Chrome（playwright-core）和临时工作区复查。用例使用合成模型响应，没有连接真实模型，也未在 Windows 上运行。

候选新增 `control.deleteBranch` 与快照字段 `busy`、`deletedBranches`。分支是否正在运行的判定与「停止分支」可用条件同口径：未停止且有执行（含等待共享响应）、队列、手动作业、自动压缩或可继续工作。运行中分支的删除命令必须带 `stop: true` 和 `confirmed: true`，否则返回 `stop_required` 且不停止、不改变状态；确认后的同一提交先按停止规则停下该分支（发起共享响应时中止整次执行，只等待共享响应时不中止发起方），再取消目标队列、发往它的待投递摘要和手动作业，清理运行时字段并标记删除。外部中止信号等待提交确认后才发出，保存被拒时保留分支、队列和执行。删除后活动快照、目录摘要与置顶、关系、搜索范围、替换历史和 `@` 候选不再返回该分支；记录、节点、出处和已写入消息保留，旧历史引用、摘要出处和来源仍可回查，界面显示已删除分支名称。删除起始分支时同一提交把起始分支顺延到最早仍存在的分支；仅剩一条分支返回 `last_branch`；归档会话返回 `archived`，只读项目的 SDK 拒绝为 `branch_read_only`。最终文档、索引和本记录在后续文档提交补齐。

```sh
TMPDIR=/private/tmp npm run verify:fix -- afd1d62 772b86d test/business/branch-delete.test.ts:69 "空闲分支删除后从分支列表、搜索和操作中消失，子分支保留，共享出处仍可回查"
TMPDIR=/private/tmp npm run verify:fix -- afd1d62 772b86d test/web/branch-delete.test.ts:33 "空闲分支删除先二次确认，取消不改变状态，删除后两窗口回退并清理草稿、搜索、引用和来源"
```

两条命令在基线 `afd1d62` 均停在指定行的断言，在候选 `772b86d` 均输出 `RED: expected assertion failed` 和 `GREEN: same test passed`：

- 业务第 69 行：旧版分支快照没有 `busy` 字段，`undefined` 不等于 `false`；候选返回 `false`，随后删除分支并核对子分支保留、专属搜索消失、共享出处与直接记录仍可回查。
- 工作台第 33 行：旧版「分支操作」菜单没有「删除分支」入口（计数为 0，期望 1）；候选通过后继续核对确认窗口、取消/Esc 不变、删除后两窗口回退、草稿/置顶/搜索/`@` 候选清理、来源与拓扑显示删除名称且不提供打开活分支。

旧行为对照：在基线 `afd1d62` 与候选 `772b86d` 的独立工作树中分别运行同一既有测试（相同 Node 与 Chrome、合成响应）：

- 业务：基线 136 项通过；候选 143 项通过（新增 7 项全部通过，既有 136 项通过数不变）。
- 集成：基线 378 项中 376 项通过、2 项按环境跳过；候选 380 项中 378 项通过、2 项跳过（新增 2 项，既有行为数量不变）。
- 服务：基线 39 项通过；候选 40 项通过（新增 1 项）。
- 工作台：基线 257 项中 255 项通过、2 项按环境跳过、0 项失败；候选 262 项中 260 项通过、2 项跳过、0 项失败（新增 5 项，七个设置回归用例各通过一次）。既有删除会话、停止、队列、归档和侧栏用例的结果一致。

验证范围与结果：

- `TMPDIR=/private/tmp npm run check`（`772b86d`）：类型检查、Biome（0 错误，10 条既有警告）、业务测试 143 项、设置作用范围检查和 workflow 6 项通过。
- `TMPDIR=/private/tmp npm run test:integration`（`772b86d`）：380 项中 378 项通过、2 项按环境跳过、0 项失败。
- `TMPDIR=/private/tmp npm run test:service`（`772b86d`）：40 项通过。
- `TMPDIR=/private/tmp node scripts/test.mjs web --test-timeout=60000`（`772b86d`）：262 项中 260 项通过、2 项按环境跳过、0 项失败；七个设置回归用例各通过一次。首次 `npm run test:web:required` 使用默认 30 秒超时时，既有的 `test/web/models.test.ts`「对话中的长模型列表可在窄屏和浅窗口内滚动、搜索，点击菜单外不改变模型」超时（其余 259 项通过、2 项跳过），该用例单独以 60 秒超时重跑 1.05 秒通过，随后上述全量重跑通过；未修改该用例。
- `npm run test:design`（`772b86d`）：设计实验 8 项、协议检查和验收对照通过；验收原文摘要随 PRD 新增第 21 条验收例重算，21 + 46 + 7 + 36 项与 43 个子项各映射一次。
- 未运行需要真实模型的 `test:model` 和 `test:model:web`；没有在 Windows 上复验，也没有专门模拟不响应中止的真实外部命令（沿用现有停止规则与既有工作区工具/超时用例）。2 项跳过沿用既有环境条件。

## 慢响应后移位按钮的连续点击

[#25](https://github.com/CaffreySun/trees-agent/issues/25) 是 [#23](#linux-ci-上的浏览器压缩用例竞态) 验收时发现的同类慢环境脆弱点，基线 `3674cf7`。2027 年 1 月 1 日在 macOS（Darwin 25.6.0）、Node.js 24.14.0、无头 Chrome（playwright-core 1.66.0）和临时工作区复查。用例使用合成模型响应，没有连接真实模型，也未在 Linux CI 或 Windows 上直接重跑。

**现象与根因。**「连续触摸查询失败的压缩，不能误点移到原位置的取消操作」等 4 个参数化场景依赖[队列按钮守卫](../../src/web/Queue.tsx)判断连击。守卫原先只从首次点击起计 500 毫秒，并在 8 像素内比较不同按钮。验收在 `/operations/*` 持久注入 800 毫秒延迟后：第一次点击启动的查询在约 800 毫秒后返回并清除命令标签、移除压缩待查行，失败任务行里的「重试」「取消操作」下移到原「查询压缩结果」按钮的位置；此时距首次点击已超过 500 毫秒，守卫失效，紧接着的点击或触摸会发出 `retryJob` 或 `cancelJob`，断言得到 `['replace', 'retryJob']` 或 `['replace', 'cancelJob']`。这是产品侧的慢路径：查询期间按钮虽禁用，用户在原位置重复点击时，行在等待期间移位，落下的一次点击不再受保护。另有一个测试侧因素叠加：`Locator.waitFor({ state: 'hidden' })` 的重试等待最长 500 毫秒，慢响应时把第二击推迟到移位后约 0.5 秒，既使用例结果依赖 Playwright 的等待节奏，也夸大了切换间隔。

**修复。** [Queue.tsx](../../src/web/Queue.tsx) 在每次渲染后的布局副作用中检查上次点击的按钮是否已离开 DOM 并记录移位时刻；同一位置（8 像素内）换成其他按钮时，首次点击后 500 毫秒内或按钮移位后 500 毫秒内都忽略该点击。500 毫秒窗口没有放宽，正常更晚的点击照常生效。测试侧新增页面内即时等待旧控件隐藏，避免轮询延迟；参数化用例保留原有 4 个快速场景，另增「查询较慢时」两个 800 毫秒延迟场景（两次快速单击重试、连续触摸取消操作），让 CI 直接覆盖慢路径。产品行为变化同步到[工作台交互与状态](../design/web/工作台交互与状态.md#三工作过程中显示哪些进度)中的「处理迟到的结果」和 [CHANGELOG](../../CHANGELOG.md)。

```sh
TMPDIR=/private/tmp npm run verify:fix -- 3674cf7 5cc7744 test/web/compression-recovery.test.ts:172 "查询较慢时两次快速单击查询失败的压缩，不能误点移到原位置的重试"
TMPDIR=/private/tmp npm run verify:fix -- 3674cf7 5cc7744 test/web/compression-recovery.test.ts:172 "查询较慢时连续触摸查询失败的压缩，不能误点移到原位置的取消操作"
```

- 两条命令在基线 `3674cf7` 均停在指定行断言，实际为 `['replace', 'retryJob']` 与 `['replace', 'cancelJob']`，在候选 `5cc7744` 通过（输出 `RED: expected assertion failed` 与 `GREEN: same test passed`）。
- 原有 4 个快速场景在基线和候选都通过；在临时副本把守卫改为直接返回后，6 个场景全部失败并检出多余的 `retryJob` 或 `cancelJob`，说明这些检查仍有辨别力。

验证范围与结果：

- `TMPDIR=/private/tmp npm run check`（`5cc7744`）：类型检查、Biome（0 错误，10 条既有警告）、业务 136 项、设置作用范围检查和 workflow 6 项全部通过。
- `TMPDIR=/private/tmp npm run test:web:required`（`5cc7744`）：259 项中 257 项通过，2 项按环境条件跳过，0 项失败；日志另报告七个设置回归用例各通过一次。
- `npm run test:design`（`5cc7744`）：设计实验 8 项、协议检查和验收对照通过（20 + 46 + 7 + 36 项与 43 个子项各映射一次）。
- 慢环境重复：`TMPDIR=/private/tmp node --test --test-timeout=30000 --test-concurrency=1 --test-name-pattern="查询失败的压缩" test/web/compression-recovery.test.ts` 循环 20 次，每次 6 项通过、0 项失败；另在 4 个 CPU 占用进程下循环 5 次，同样全部通过。
- 未在 Linux CI 或 Windows 上直接重跑；未运行需要真实模型的 `test:model` 和 `test:model:web`。产品守卫保持 500 毫秒窗口：按钮移位 500 毫秒之后对同一位置新按钮的点击按普通新点击生效，这是有意保留的边界。

## 新建会话页的单一输入框

[#26](https://github.com/CaffreySun/trees-agent/issues/26) 是产品口径变更，不是回归缺陷。旧版对照基线为 `1d732dc`（0.4.13-preview.23），实现候选为 `7ebc163`。2027 年 1 月 1 日在 macOS（Darwin）、Node.js 24.14.0、无头 Chrome（playwright-core）和临时工作区复查。用例使用合成模型响应，没有连接真实模型，也未在 Windows 上运行。历史 [#17](#新建会话页面) 和 [#22](#新建会话页与项目首页版式) 条目保留当时的检查与结论，不改写。

**需求变化。** 产品负责人不再接受旧版 `OpeningPage` / `OpeningForm` 的整套表单：新建会话页（含空项目首页）不再显示会话名称输入、首条任务标签、项目路径与权限行、页面标题或项目图标、创建/创建并发送/取消按钮和表单卡片，主阅读区中间只显示一个与分支对话输入框（Composer）同款的输入框。旧版 `1d732dc` 在空项目首页渲染 `img[src="/icon.svg"]`、`div.welcome-project row`、`form.opening-form`、`会话名称`、`首条任务（可选）` 以及创建按钮（从侧栏「+」进入时另有「取消」按钮）；候选页面没有这些元素，只有 `.compose-wrap > .content-width > .compose`，输入框、`+` 菜单、模型与推理等级、发送箭头与分支共用同一套组件和样式。页面仍然保留窄屏的导航开关按钮和浏览器标签页标题（`新建会话 · 项目名 · Trees`），不额外显示项目名提示或项目图标。

**行为。** 新建会话页与项目首页是同一个输入框页面。进入后焦点在输入框；Enter 发送、Shift+Enter 换行、中文输入法选词不误发；`+`、`/`、`@` 菜单通过共享的 `usePromptMenu` 只列出文件、目录与技能，不列分支、压缩、自定义压缩、分叉、新建分支、分支发消息或 MCP 浏览命令；模型菜单沿用 `ModelChoice` 和项目/全局默认模型规则。空内容（无文字且无附件）时发送按钮禁用；可粘贴截图或拖入文件，也可只发送附件。发送才创建会话（名称有附件时取首张附件名，否则取首条消息首行前 28 个字符），把输入作为首条消息投递到起始分支并进入该分支；空内容不能提交，所以此页不再创建空会话（SDK 与 HTTP `POST /sessions` 的空会话能力保留）。页面与项目首页按工作区共用文字、技能、引用、模型、思考等级和附件草稿；新建会话页仍是临时位置，不写入本标签页或共享后台位置，刷新、新窗口或其他窗口恢复时回到原会话或项目首页。模型不可用时输入禁用并在框上方给出「配置模型」「补充密钥」「调整默认模型」入口；未信任工作区显示只读说明并禁用输入；离线提示且不能发送；正在创建或等待核对（已有创建操作 ID）时输入只读，框上方保留「查看创建结果」和同一请求的核对提示，确认创建后按既有回执规则提示首条消息待核对，不自动重发。

**可观察差异（需求变更，不做旧版失败/新版通过的缺陷对照）。** 旧版从侧栏「+」或空项目首页进入时存在整套表单、标题、项目图标、路径和权限行及创建按钮（从侧栏「+」进入时还有「取消」按钮）；候选只有输入框与必要的简短状态提示，无法从页面创建空会话。旧版测试使用「会话名称」「首条任务（可选）」「创建会话」「创建并发送」「取消」和 `.opening-form` 操作新建会话页；候选测试统一改为在新建会话输入框（`textbox` 名称为「消息」）填写/添加附件后按 Enter 或点「发送消息」，并新增不存在上述表单项、单一同款输入框、计算样式与分支 Composer 一致的断言。

**测试与入口。** 新增 [新建会话页交互](../../test/web/opening.test.ts) 7 项：`+` 菜单只列文件目录与技能并可写入路径引用；Shift+Enter 换行、输入法组合期间 Enter 不创建会话、发送后按首行自动命名；`/` 选择技能后首条消息带技能；Esc 只关闭候选项；离线保留输入并禁用发送；创建仍在处理时输入只读、显示「查看创建结果」且确认后只投递一次；草稿按工作区保留和切换不串用。改写 [工作台](../../test/web/workbench.test.ts) 的第 #17/#22 对应场景并新增只读/未信任/模型不可用、首页与新建会话页单一输入框、计算样式对照、其他窗口/刷新不保留新建会话位置、窄屏不溢出等检查；更新 [业务状态与候选](../../test/business/workbench.test.ts)、[附件](../../test/web/attachments.test.ts)、[模型](../../test/web/models.test.ts)、[生命周期](../../test/web/lifecycle.test.ts)、[后台与真实命令行](../../test/web/background.test.ts)、[项目授权](../../test/web/projects.test.ts)、[设置作用范围](../../test/web/settings-scope.test.ts)、[插件交接](../../test/web/plugin-handoffs.test.ts)、[独立前台插件](../../test/web/plugin-standalone.test.ts)、[超时排查](../../test/web/timeout.test.ts)、[英文界面](../../test/web/language.test.ts) 和 [真实模型命令行入口](../../test/live-web/cli.test.ts)。需要保留“空会话中测试插件/后台恢复”意图的既有用例（`background.test.ts`、`plugin-standalone.test.ts`、`plugin-handoffs.test.ts`）通过新增的测试辅助函数直接调用已登录工作台的 HTTP `POST /sessions` 创建空会话，覆盖 SDK 保留的能力；不再经由页面表单或伪造名称。`settings-scope` 等依赖旧页面权限行或 `.welcome-project` 的断言改为侧栏项目标记/设置入口，因为权限行已按需求移除。

**未覆盖项。** 未运行需要真实模型的 `test:model` 和 `test:model:web`（新建会话页的技能/路径/附件行为由合成模型响应核对）；未在 Windows、其他 Node 版本、实体手机窄屏或真实屏幕阅读器上复查；未验证真实输入法的系统候选窗口，只验证了 composition 事件序列下 Enter 不误发。新建会话页的临时位置在单工作区测试中通过会话存储与页面返回验证；共享后台的 `workbench.json` 位置保存由后台恢复用例覆盖。未新增或修改 SDK、服务端协议和设置项，因此不需要改变服务边界或设置声明。

验证范围与结果（候选 `7ebc163`，TMPDIR 设为 `/private/tmp`）：

- `TMPDIR=/private/tmp npm run test:web:required`：271 项中 269 项通过，2 项按环境条件跳过，0 项失败；日志另报告七个设置回归用例各通过一次。此前一次全量运行中，新增的后台测试因等待共享位置回执的时序失败、已有的 `interaction.test.ts` 相邻引用用例在 30 秒限制下超时；改为等待页面分支标题并单独复跑该交互用例通过后，全量重跑得到上述结果，未修改产品代码或既有交互用例断言。
- `TMPDIR=/private/tmp npm run check`：类型检查和 Biome 通过（0 错误，9 条既有警告）；业务测试 144 项通过（新增 1 项）；设置作用范围检查通过；workflow 6 项通过。
- `npm run test:design`：设计实验 8 项、协议检查和验收对照通过（21 + 46 + 7 + 36 = 110 个主条目与 43 个子项各映射一次）；PRD 第六章验收场景措辞更新后已按 `coverage.mjs` 重新计算摘要。
- `TMPDIR=/private/tmp npm run test:integration`：380 项中 378 项通过，2 项按环境条件跳过，0 项失败。
- `TMPDIR=/private/tmp npm run test:service`：40 项全部通过。
- 未运行需要真实模型的 `test:model`/`test:model:web`，也未在 Windows 上运行。

## 新建会话页恢复项目 logo 与欢迎标题

[#27](https://github.com/CaffreySun/trees-agent/issues/27) 是 preview.24 用户反馈后的界面修正：在单一输入框页面上方恢复项目 logo 与欢迎标题，不恢复[单一输入框](#新建会话页的单一输入框)去掉的表单元素。基线为 `534741c`（0.4.13-preview.24），实现候选为 `c897d01`。2027 年 1 月 1 日在 macOS（Darwin）、Node.js 24.14.0、无头 Chrome（playwright-core）和临时工作区复查。用例使用合成模型响应，没有连接真实模型，也未在 Windows 上运行。历史 #26 条目及更早的 #17、#22 条目保留当时的检查与结论，不改写。

**反馈与修改。** #26 之后页面只剩一个输入框，用户反馈「真就一个输入框……之前新添加项目后的界面不是有 logo 吗」。候选在 `OpeningPage` 中恢复 `main.welcome.opening-page > section.opening-body`，自上而下居中显示 `img[src="/icon.svg"]`（44×44、`alt=""`）、`h1` 与原有的单一 `OpeningComposer`；标题按进入方式和模型状态显示：未信任工作区为 `error.untrusted_workspace`，侧栏「+」进入为 `shell.session.new`（新建会话），项目首页已有可用模型为 `app.welcome.start`（从一个会话开始），没有可用模型时 `app.welcome.connectModel`（连接你的模型）；后两个 i18n key 按 #26 之前的原文案恢复中英文。`.opening-body` 继承 `.welcome section` 的居中网格与 `16px` 间距（保留旧欢迎页 `margin-bottom: 7vh` 的轻微上移），只把宽度改为铺满主区，因此 `.compose-wrap > .content-width > .compose` 的宽度仍与分支 Composer 一致（最大 812px，窄屏 `calc(100% - 28px)`）。主容器仍无整页边框、圆角和投影，没有会话名称、首条任务、项目路径与权限行、创建/创建并发送/取消按钮、`.opening-form` 或弹窗；发送创建、自动命名、只发附件、粘贴拖入、`+`/`@`/`/` 候选、模型与推理等级、草稿、刷新与窗口恢复、状态提示等 #26 行为不变。

**测试与入口。** 更新 [工作台](../../test/web/workbench.test.ts)：删除旧的 `main.opening-page h1, main.opening-page img` 为零断言，改为检查 logo 44×44、标题文案（首页「从一个会话开始」、侧栏「+」进入「新建会话」）、logo/标题/输入框的水平居中和自上而下顺序，以及仍无旧表单元素；窄屏循环覆盖 390 和 320 宽度，检查 `scrollWidth`、元素不越界和 logo/标题居中。更新 [新建会话页交互](../../test/web/opening.test.ts)：新增无可用模型时首页显示「连接你的模型」与 logo 的用例，以及英文界面「Start with a conversation」和「New session」用例。更新 [生命周期](../../test/web/lifecycle.test.ts)：未信任工作区同时核对一级标题、框上方说明和 logo。输入框计算样式、首页与新建会话页的版式对比、草稿/发送/状态等既有断言保持不变。

**视觉实测。** 临时无头 Chrome 脚本测得：1440×900 下主区 `display: grid`、单列、border 0、圆角 0、shadow none，`section.opening-body` 宽 100%、`gap: 16px`、`text-align: center`、`justify-items: center`；logo 44×44，logo 底边到标题顶边 16px，标题字号 24px，标题底边到 `.compose-wrap` 顶边 16px（加其 6px 上内边距后到输入框边框 22px）；logo、标题和输入框水平中心一致，整块相对视口中心上移 3.5vh（沿用旧欢迎页 `margin-bottom: 7vh`）。390/320 下 `scrollWidth` 等于视口宽度（390/320），输入框宽 362/292，logo 与标题中心分别在 195/160；没有可用模型时 320 下框上方提示宽 288，不溢出。图标加载完成（naturalWidth 150，按 44×44 显示）。临时脚本与截图已清理。

验证范围与结果（候选 `c897d01`，TMPDIR 设为 `/private/tmp`）：

- `TMPDIR=/private/tmp npm run check`：类型检查和 Biome 通过（0 错误，9 条既有警告）；业务测试 144 项通过；设置作用范围检查通过；workflow 6 项通过。
- `npm run test:design`：设计实验 8 项、协议检查和验收对照通过（21 + 46 + 7 + 36 = 110 个主条目与 43 个子项各映射一次）；PRD 第六章验收场景措辞更新后已按 `coverage.mjs` 重新计算摘要。
- `TMPDIR=/private/tmp npm run test:integration`：380 项中 378 项通过，2 项按环境条件跳过，0 项失败。
- `npm run test:service`：40 项全部通过。
- `TMPDIR=/private/tmp npm run test:web:required`：273 项中 271 项通过，2 项按环境条件跳过，0 项失败；新增 2 个用例，日志另报告七个设置回归用例各通过一次（`test/web/settings-scope.test.ts passed 7 tests`）。未重跑。
- 未运行需要真实模型的 `test:model`/`test:model:web`，也未在 Windows、实体设备或真实屏幕阅读器上运行；无头截图只做了临时几何测量，未做人工视觉复核。
