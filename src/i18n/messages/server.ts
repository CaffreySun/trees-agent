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
  'server.mcp.waiting': 'Waiting for your approval',
  'server.mcp.calling': 'Calling the external service',
  'server.mcp.externalError':
    'Trees sent the request and received a reply from the MCP server. Check for external changes before retrying. The tool error follows.',
  'server.mcp.denied':
    'This call was denied or expired. Nothing was sent. Do not retry without permission.',
  'server.mcp.unavailable':
    'The MCP tool is unavailable. Check the project and connection before trying again.',
  'server.mcp.invalid': 'Check the tool name and arguments. Nothing was sent.',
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
  'server.mcp.waiting': '等待你确认',
  'server.mcp.calling': '正在调用外部服务',
  'server.mcp.externalError':
    'Trees 已发送执行请求，MCP 服务已回复。重试前请核实外部操作结果。以下是这次外部调用的错误信息。',
  'server.mcp.denied': '已拒绝或确认已过期，未发送执行请求。未经许可请勿重试。',
  'server.mcp.unavailable': 'MCP 工具当前不可用。请核对项目和连接状态。',
  'server.mcp.invalid': '请检查工具名和参数，未发送执行请求。',
}

export const server = { en, zhCN }
