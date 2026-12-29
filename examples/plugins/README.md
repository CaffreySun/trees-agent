# 给 Trees 写本机插件

如果你会写 Node.js 模块，可以从这里做一个单文件命令，再按需加上工具、事件或 Web 界面。先准备一份允许直接执行本机命令的测试项目，按[使用指南](../../docs/guide/zh-CN.md#本机插件)导入、启用。插件有当前系统用户的权限，自定义组件运行在工作台页面里。只加载自己审查过的包。

## 从一份文件开始

把下面的内容保存为 `snippet.mjs`。选择 `/snippet`，填入文字并执行。用户确认后文字插入原光标处，后续发送由用户决定。

```js
export default function activate(trees) {
  trees.registerCommand({
    name: 'snippet',
    title: '插入片段',
    fields: [{ name: 'text', label: '片段', required: true }],
    async run({ text }, ctx) {
      const result = await ctx.insert(text)
      return result.inserted ? '已插入草稿' : (result.reason ?? '未插入')
    },
  })
}
```

入口可以是异步函数。每个启用的项目调用一次，各窗口共用。单文件只导入这一份文件。带依赖或浏览器资源时导入整个目录，提供 `index.mjs` 或用 `package.json` 的 `main` 指向入口。目录需要自带运行依赖。npm 包须指定确切版本，导入时跳过安装脚本。Trees 在私有副本中加载入口，项目文件请用 `trees.root` 定位，包内文件以 `import.meta.url` 定位。数据不要写回包内副本。

**两个可运行的界面。** 先导入 [todo/index.mjs](./todo/index.mjs)，使用 `/todo` 添加一项。然后在原条目上更新为整个 [todo 目录](./todo/)，确认换版。分支清单保留，已加载的新版会用 [board.mjs](./todo/board.mjs) 和 [board.css](./todo/board.css) 绘制看板。对照入口的 `change` 函数可以看到，命令和工具共用相同的保存规则。

**用外部服务做项目记忆。** [Handsight 示例](./handsight/README.md)用项目页管理记忆，用消息动作保存用户选定的材料，再通过命令插入草稿或让模型按关键词检索。[插件入口](./handsight/index.mjs)只用公开接口。[服务连接](./handsight/service.mjs)复用用户确认的服务安装目录中的 MCP 客户端。停用时通过标准输入结束通知服务保存数据。

## 复验 Handsight 示例

在仓库根目录准备好 Trees 的依赖和浏览器。常规 Web 检查覆盖安装、错误路径和取消。要运行真实服务场景，先按[示例说明](./handsight/README.md)准备指定版本，再在当前终端把 `TREES_HANDSIGHT_TEST_ENTRY` 设为可信的 `dist/index.js` 绝对路径。测试使用临时目录和本地模型替身，结束后清除临时数据。

```sh
npm run build
node --test test/integration/handsight.test.ts test/web/handsight.test.ts
```

检查四项都执行并通过，包括收到保存回执后立即结束测试宿主、验证最后一条记忆已经写入并释放占用。未指定测试入口时，依赖真实服务的三项会明确跳过。

## 怎样选接口

登记在入口返回前完成。可只登记一项。完整签名见 [PluginAPI](../../src/sdk/plugins/api.ts) 和[卡片、动作与回执](../../src/protocol/plugins.ts)。

| 目标               | 在入口中登记                                                      | Trees 什么时候调用                                                                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 用户发起操作       | `registerCommand({name, title, description, usage, fields, run})` | 用户确认参数后调用 `run(args, ctx)`。名称省略斜杠。字段支持 `text`、`number` 和带 `options` 的 `select`，可选字段留空时省略                                                                           |
| 供模型选择的工具   | `registerTool({name, description, parameters, execute})`          | 参数通过对象 JSON Schema 校验和调用前检查后调用 `execute(args, ctx)`。Trees 给名称加插件前缀。用 `ctx.progress(text)` 报进度，返回 `{text, card?, turn?, error?}`。模型只收到文字回执和成功或错误状态 |
| 展示与操作         | `registerView({id, slot, title, scope, render, actions})`         | `render(ctx)` 按需生成卡片，刷新时也会调用，应保持只读。按钮的 `id` 对应 `actions` 中的处理函数，收到 `(data, ctx)`。命令和动作可返回文字或 `{text, card, view}`，其中 `view` 指向处理后续动作的视图  |
| 观察事件或否决工具 | `on(event, handler)`                                              | 返回取消订阅函数，事件见下表。异步工作要响应 `trees.signal` 或本次操作的 `ctx.signal`                                                                                                                 |

工具返回的 `card` 是单次快照，`turn` 是该插件的本轮汇总。同一响应可调用多个工具，按各次保留详情。写工具时请只把适合交给模型的内容放进 `text`。头部、面板、卡片和状态不会自动交给模型。

### 可以订阅哪些事件

| 事件            | 可用信息和返回值                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `beforeTool`    | 项目、会话、发起分支、执行和调用标识、工具名、来源与实际参数 `args`。正常返回放行，返回非空字符串拒绝。第一次拒绝或检查抛错后停止派发 |
| `toolResult`    | 结果保存后按同一执行和调用标识取得 `state`，含失败、停止、未执行或结果未知。不附参数和输出，可能只收到结果事件                        |
| `branchCreated` | 新分支、会话及可用的来源、状态版本或共享执行标识                                                                                      |
| `deactivate`    | 项目实例正在卸载。可在这里或入口返回的清理函数中撤销监听、停止自己启动的服务。不要重复清理同一资源                                    |

关闭视图或浏览器不会停止项目实例。停用、重载、换版或关闭项目时，Trees 取消旧实例并等待异步清理，最长五秒。同步死循环会阻塞宿主。回执不明的外部写入应先查原操作，避免重复执行。

## 界面由谁画

`slot` 决定入口。项目整页用 `project`，会话标签用 `session`。左栏用 `sessionRow`、`branchRow`。消息用 `message`、`selection`，工具详情和本轮末尾随工具回执的 `card`、`turn` 返回。输入区用 `toolbar`、`above`、`status`，另有会话顶栏 `header` 和右侧 `panel`。项目整页与面板默认按项目取数，会话行按会话取数。分支面板应明确设 `scope: 'branch'`。

- **仅登记命令结果。** 如果按钮只出现在命令的返回卡片上，可用 `slot: 'result'` 登记 `actions`，在命令回执中指定同一个 `view` 标识。默认沿用发起命令的分支。
- **内置卡片。** 用 `title`、`text`、`items`、`progress` 和 `actions` 提供内容。每行可带 `text`、`detail`、`done` 和自己的操作。按钮可给 `command` 绑定已有命令，`data` 是其参数。关闭命令后该入口不可执行。
- **自定义组件。** 卡片用 `component` 和可选的 `style` 指向包内独立的浏览器模块和 CSS。把依赖打进模块，避免相对导入。默认导出 `mount(element, options)`，用 `options.data` 绘制，结合 `options.actions` 和 `readOnly` 控制按钮。在用户实际点击或拖放时调用 `options.action(id, data)`。可以返回清理函数或带 `update(options)`、`dispose()` 的对象。窗口内的筛选可放在 `options.state`。保留文字或列表供加载失败时阅读，历史快照只读。
- **主动刷新。** 视图可以只给 `card` 静态内容，也可用 `trees.publish(id, card, target)` 更新特定目标或用 `trees.withdraw(id, target)` 撤下。项目目标用空对象，会话给 `session`，分支同时给 `session` 和 `branch`。自存数据变更后可用 `trees.refresh()` 触发重新取数。后台更新不会替用户切换页面。

## 定位数据和请求操作

`trees.id` 是插件标识，`trees.project` 是项目标识，`trees.name` 是项目目录名。用 `trees.sessions()` 和 `trees.sessions(true)` 分别列普通和归档会话，用 `trees.branches(session)` 取得全部分支的标识、名称、状态和分叉来源。不要用显示名匹配目标。

- **分支状态。** 在入口声明 `trees.stateSchema('list.v1')`。分支目标的 `ctx.state` 含 `version` 和可选的 `value`。命令、用户动作和执行中的本插件工具可用 `await ctx.save(value)` 提交完整 JSON 值。返回 `saved` 或 `unchanged` 及版本。过期、只读或忙碌时会拒绝用户修改。分叉继承当时的状态，空白分支从空状态开始。跨分支的数据由插件另存并按插件和项目标识区分。
- **消息和出处。** 入口指定 `action` 和 `messages`，类型可选 `user`、`branch`、`response`、`summary`。用户触发后从 `ctx.message` 取得原文或选区文字、类型、是否完整和 `origin`。用 `ctx.source(origin)` 查看原出处。需要在归档后查看的动作应设 `readOnly: true`。插件接口不提供对话全文遍历、未发送草稿或凭据。
- **交互。** 用户动作和命令可以等待 `confirm`、`input`、`choose`、`notify`、`insert`、`open`。需要生成文字时把完整材料传给 `ctx.suggest(text)`，用户核对模型和材料后才生成。取消返回空结果。没有交互窗口时需要交互的操作会报错。
- **任务交接。** 用 `ctx.task(text, {session, branch})` 打开独立草稿，也可省去目标让用户自行选。只有用户能发送。回执给出实际目标及 `queued`、`written`、`cancelled`、`failed` 或 `unknown`。已写入只说明消息抵达，任务可能还在执行。插件看不到用户改稿或另加的附件。
- **打开分支。** `ctx.enter({project, session, branch}, options)` 只在发起窗口导航。可带原项目的 `origin`。跨项目时使用双方已同意汇总的自存条目，提供 `directory` 和可选的 `item`。在目标项目的面板用 `locate(item, ctx)` 核对条目并返回卡片。两边都要启用同一个插件。没有跨项目读取历史的接口。

遇到异常时，先在项目设置里看实例状态，确认选中的内容版本和开关。可对照 [SDK 集成用例](../../test/integration/plugin-sdk.test.ts) 检查换版、交互确认、多窗口写入冲突及停用。
