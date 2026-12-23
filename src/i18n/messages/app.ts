import type { Message } from '../types.ts'

// Gate, first screen and workbench chrome rendered by App.tsx.
const en = {
  'app.gate.connecting': 'Reconnecting to the local service…',
  'app.gate.title': 'Connect to the local workbench',
  'app.gate.helpBefore': 'Run ',
  'app.gate.newWindow': 'trees --new-window',
  'app.gate.helpMiddle': ' in a local terminal to open the workbench. Or use ',
  'app.gate.noOpen': 'trees --no-open',
  'app.gate.helpAfter':
    ' to get a one-time link. For a standalone foreground service, press Enter in its terminal.',
  'app.gate.linkLabel': 'Open link',
  'app.gate.linkPlaceholder': 'One-time open link',
  'app.gate.submit': 'Connect',
  'app.workbench.locationUnavailable':
    'Couldn’t read or save the workbench location. Check workbench.json in the data directory.',
  'app.sync': 'Syncing folders…',
  'app.welcome.nav': 'Toggle navigation',
  'app.welcome.start': 'Start with a conversation',
  'app.welcome.connectModel': 'Connect your model',
  'app.welcome.missingDefault': 'The project’s default model is no longer available. Choose another.',
  'app.welcome.needKey': 'Add a key for a saved model, or choose another available model.',
  'app.welcome.firstModel':
    'Pick a provider and add a key to get started. You can also connect a model running on this machine.',
  'app.welcome.configure': 'Configure model',
  'app.welcome.blankSession': 'New empty session',
  'app.tree.storagePending': 'Save result needs checking. New actions are paused.',
  'app.tree.reconcile': 'Check save result',
  'app.tree.allowance': 'This session has used {limit} model calls.',
  'app.tree.grantMore': 'Add calls',
} as const

export type AppKey = keyof typeof en
const zhCN: Record<AppKey, Message> = {
  'app.gate.connecting': '正在重新连接本机服务…',
  'app.gate.title': '连接本地工作台',
  'app.gate.helpBefore': '在本机终端运行 ',
  'app.gate.newWindow': 'trees --new-window',
  'app.gate.helpMiddle': ' 打开工作台。也可用 ',
  'app.gate.noOpen': 'trees --no-open',
  'app.gate.helpAfter': ' 获取一次性链接。独立前台服务请在原终端按回车。',
  'app.gate.linkLabel': '打开链接',
  'app.gate.linkPlaceholder': '一次性打开链接',
  'app.gate.submit': '连接',
  'app.workbench.locationUnavailable': '无法读取或保存工作台位置，请检查数据目录中的 workbench.json。',
  'app.sync': '正在同步目录…',
  'app.welcome.nav': '切换导航',
  'app.welcome.start': '从一个会话开始',
  'app.welcome.connectModel': '连接你的模型',
  'app.welcome.missingDefault': '当前项目的默认模型已失效，请重新选择。',
  'app.welcome.needKey': '为已保存的模型补充密钥，或选择其他可用模型。',
  'app.welcome.firstModel': '选一个服务商，填入密钥就可以开始。也可以连接在本机运行的模型。',
  'app.welcome.configure': '配置模型',
  'app.welcome.blankSession': '新建空会话',
  'app.tree.storagePending': '保存结果待核对，已暂停新操作。',
  'app.tree.reconcile': '核对保存结果',
  'app.tree.allowance': '已使用本会话的 {limit} 次模型调用。',
  'app.tree.grantMore': '追加额度',
}

export const app = { en, zhCN }
