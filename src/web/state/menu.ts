import type { Snapshot } from '../../protocol/index.ts'
import type { Folder, Space } from '../types.ts'
import type { Choice, PendingCommand, Token } from './input.ts'

export type Option = Choice & { group: string; hint?: string; folder?: boolean }
export const compression: Record<PendingCommand, { label: string; hint: string }> = {
  replace: { label: '压缩', hint: '发送后直接压缩全部对话' },
  customReplace: { label: '自定义压缩', hint: '发送后弹窗选择范围和方式' },
}
export function candidates(
  token: Token | undefined,
  space: Space,
  s: Snapshot,
  entries: Folder | undefined,
) {
  if (!token) return []
  const options: Option[] = []
  if (token.symbol !== '@')
    options.push(
      ...(['replace', 'customReplace'] as const).map((id) => ({
        id,
        ...compression[id],
        kind: 'command' as const,
        group: '命令',
      })),
      { id: 'fork', label: '分叉', hint: '选择从哪里开始新分支', kind: 'command', group: '命令' },
      { id: 'blank', label: '新建分支', hint: '从空上下文开始', kind: 'command', group: '命令' },
      {
        id: 'direct',
        label: '分支发消息',
        hint: '直接投递给另一个分支',
        kind: 'command',
        group: '命令',
      },
      ...space.skills.map((m) => ({
        id: m.id,
        label: m.name,
        hint: (m.source === 'project' ? '项目' : '全局') + ' · ' + m.description,
        kind: 'skill' as const,
        group: '技能',
      })),
    )
  if (token.symbol !== '/')
    options.push(
      ...s.branches.map((b) => ({
        id: b.id,
        label: b.name,
        hint: b.id.slice(0, 6),
        kind: 'branch' as const,
        group: '分支',
      })),
      ...(entries ?? []).map((e) => ({
        id: e.path,
        label: e.path,
        kind: 'path' as const,
        folder: e.directory,
        group: e.directory ? '目录' : '文件',
      })),
    )
  const query = token.query.toLowerCase()
  return options.filter(
    (x) => x.label.toLowerCase().includes(query) || x.hint?.toLowerCase().includes(query),
  )
}
