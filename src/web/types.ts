import type { Line } from '../core/index.ts'
import type { Access } from '../policy/project-access.ts'
import type { Snapshot } from '../protocol/index.ts'
import type { App, Session, SessionInfo } from '../sdk/index.ts'
import type { ServiceSettings } from '../sdk/settings.ts'
export type GlobalSettings = ReturnType<ServiceSettings['view']> & {
  grant: string
  appearance: Appearance
  language: Language
}
export type Space = Awaited<ReturnType<App['workspace']>> & {
  canOpen: boolean
  label?: string
  grant?: string
  access?: Access
  approvals?: string[]
}
export type Provider = ReturnType<App['settings']['presets']>[number]
export type Connection = Space['connections'][number]
export type Folder = Awaited<ReturnType<App['browse']>>
export type Appearance = Awaited<ReturnType<App['settings']['appearance']>>
export type Language = Awaited<ReturnType<App['settings']['language']>>
export type Impact = Awaited<ReturnType<Session['impact']>>
export type ReferenceProgress = Awaited<ReturnType<Session['referenceProgress']>>
export type TurnInput = Awaited<ReturnType<Session['turn']>>
export type Branch = Snapshot['branches'][number]
export type Relation = Snapshot['relations'][number]
export type Listing = Awaited<ReturnType<App['sessions']['list']>>
export type { Segment } from '../protocol/index.ts'
export type Page = {
  source: string
  lines: Line[]
  start: number
  end: number
  total: number
  version: number
}
export type LocalFolder = { space: Space; active: SessionInfo[]; archive: SessionInfo[] }
export type Position = { workspace: string; session?: string; branch: string; compose?: boolean }
export type EditTarget = 'fork' | 'blank' | 'replace' | 'direct' | 'sendSummary'
export type PickRange = { source: string; first?: string; last?: string }
