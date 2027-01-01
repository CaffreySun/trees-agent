import type { Snapshot } from '../../protocol/index.ts'
import { t } from '../locale.ts'
import type { Folder, Space } from '../types.ts'
import type { Choice, PendingCommand, Token } from './input.ts'

export type Option = Choice & { group: string; hint?: string; folder?: boolean }
export function commandText(id: PendingCommand) {
  return {
    label: t(`composer.command.${id}.label`),
    hint: t(`composer.command.${id}.hint`),
  }
}
function skillOptions(space: Space): Option[] {
  return space.skills.map((m) => ({
    id: m.id,
    label: m.name,
    hint:
      t(m.source === 'project' ? 'composer.menu.skill.project' : 'composer.menu.skill.global') +
      ' · ' +
      m.description,
    kind: 'skill' as const,
    group: t('composer.menu.group.skills'),
  }))
}
function pathOptions(entries: Folder | undefined): Option[] {
  return (entries ?? []).map((e) => ({
    id: e.path,
    label: e.path,
    kind: 'path' as const,
    folder: e.directory,
    group: t(e.directory ? 'composer.menu.group.folders' : 'composer.menu.group.files'),
  }))
}
function matches(options: Option[], token: Token) {
  const query = token.query.toLowerCase()
  return options.filter(
    (x) => x.label.toLowerCase().includes(query) || x.hint?.toLowerCase().includes(query),
  )
}
export function candidates(
  token: Token | undefined,
  space: Space,
  s: Snapshot,
  entries: Folder | undefined,
  pluginOptions: Option[] = [],
) {
  if (!token) return []
  const options: Option[] = []
  if (token.symbol !== '@') {
    const group = t('composer.menu.group.commands')
    options.push(
      ...(['replace', 'customReplace'] as const).map((id) => ({
        id,
        ...commandText(id),
        kind: 'command' as const,
        group,
      })),
      {
        id: 'fork',
        label: t('composer.command.fork.label'),
        hint: t('composer.command.fork.hint'),
        kind: 'command',
        group,
      },
      {
        id: 'blank',
        label: t('composer.command.blank.label'),
        hint: t('composer.command.blank.hint'),
        kind: 'command',
        group,
      },
      {
        id: 'direct',
        label: t('composer.command.direct.label'),
        hint: t('composer.command.direct.hint'),
        kind: 'command',
        group,
      },
      ...pluginOptions,
      ...skillOptions(space),
    )
  }
  if (token.symbol !== '/')
    options.push(
      ...s.branches.map((b) => ({
        id: b.id,
        label: b.name,
        hint: b.id.slice(0, 6),
        kind: 'branch' as const,
        group: t('composer.menu.group.branches'),
      })),
      ...pathOptions(entries),
    )
  return matches(options, token)
}
// The new-session page has no branch or command yet: only files/folders and skills.
export function openingCandidates(token: Token | undefined, space: Space, entries: Folder | undefined) {
  if (!token) return []
  const options: Option[] = []
  if (token.symbol !== '@') options.push(...skillOptions(space))
  if (token.symbol !== '/') options.push(...pathOptions(entries))
  return matches(options, token)
}
