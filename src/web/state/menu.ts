import type { Snapshot } from '../../protocol/index.ts'
import type { Folder, Space } from '../types.ts'
import type { Choice, Token } from './input.ts'

export type Option = Choice & { group: string; hint?: string; folder?: boolean }
export function candidates(
  token: Token | undefined,
  space: Space,
  s: Snapshot,
  entries: Folder | undefined,
) {
  if (!token) return []
  const options: Option[] =
    token.symbol === '/'
      ? [
          {
            id: 'replace',
            label: '压缩',
            hint: '选择完整段，生成摘要或主动省略',
            kind: 'command',
            group: '命令',
          },
          { id: 'fork', label: '分叉', hint: '继承到指定段末', kind: 'command', group: '命令' },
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
        ]
      : [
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
        ]
  const query = token.query.toLowerCase()
  return options.filter(
    (x) => x.label.toLowerCase().includes(query) || x.hint?.toLowerCase().includes(query),
  )
}
