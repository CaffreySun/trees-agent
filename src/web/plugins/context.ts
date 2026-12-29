import { createContext, useContext } from 'react'
import type { PluginBranch, PluginCard, PluginStep } from '../../protocol/plugins.ts'
import type {
  Catalog,
  CommandChoice,
  DraftAnchor,
  Entry,
  Navigation,
  Owner,
  PluginIntent,
} from './state.ts'

export type InvocationOptions = {
  anchor?: DraftAnchor
  signal?: AbortSignal
}
export interface Workbench {
  projects: Map<string, Catalog>
  active?: Catalog
  navigation: Navigation
  page?: Entry
  tab?: Entry
  panel?: Entry
  show: (entry: Entry, card?: PluginCard) => boolean
  mode: (mode: 'chat' | 'context') => void
  right: (relations: boolean) => void
  back: () => void
  closePage: () => void
  selectCommand: (choice?: CommandChoice, anchor?: DraftAnchor) => void
  execute: (owner: Owner, intent: PluginIntent, options?: InvocationOptions) => Promise<PluginStep>
  enter: (dest: PluginBranch) => void
  memory: (key: string, instance: string) => Record<string, unknown>
}
export const WorkbenchContext = createContext<Workbench | null>(null)
export function usePlugins() {
  const workbench = useContext(WorkbenchContext)
  if (!workbench) throw Error('no plugin workbench')
  return workbench
}
