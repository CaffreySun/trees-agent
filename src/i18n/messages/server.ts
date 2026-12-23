import type { Message } from '../types.ts'

// Text the program generates for users and saves: default names, omission
// notices, attachment labels and system dialog prompts.
const en = {
  'server.branch.initial': 'Start',
  'server.branch.default': 'Branch {count}',
  'server.omit.notice': {
    one: 'Record omitted: {count}. Originals available.',
    other: 'Records omitted: {count}. Originals available.',
  },
  'server.attachment.default': 'Attachment',
  'server.segments.attachments': 'Attachments: {names}',
  'server.segments.response': 'Response',
  'server.list.join': ', ',
  'server.folderPicker.prompt': 'Trees · Choose a project folder, then confirm in the workbench',
  'server.activity.preparingTools': 'Preparing tool arguments',
} as const

export type ServerKey = keyof typeof en
const zhCN: Record<ServerKey, Message> = {
  'server.branch.initial': '起始分支',
  'server.branch.default': '分支 {count}',
  'server.omit.notice': '已主动省略 {count} 条记录，可查看原文',
  'server.attachment.default': '附件',
  'server.segments.attachments': '附件：{names}',
  'server.segments.response': '响应',
  'server.list.join': '、',
  'server.folderPicker.prompt': 'Trees · 选择项目文件夹，返回工作台后确认打开',
  'server.activity.preparingTools': '准备工具参数',
}

export const server = { en, zhCN }
