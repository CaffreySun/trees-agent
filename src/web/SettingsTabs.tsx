import type { LucideIcon } from 'lucide-react'
import { type ComponentType, type ReactNode, useState } from 'react'
import type { MessageKey } from '../i18n/index.ts'
import { useT } from './i18n.tsx'
import { Modal } from './ui.tsx'

type Scope = 'global' | 'project'
export interface SettingsSection<S extends Scope> {
  scope: S
  label: MessageKey
  icon: LucideIcon
  page: ComponentType
  medium?: boolean
}

// The host selects the scope. A page reads its own scoped context, including
// when it opens a child dialog. Navigation never passes a workbench through.
export function SettingsTabs<S extends Scope, K extends string>({
  scope,
  title,
  sections,
  initial,
  heading,
  actions,
}: {
  scope: S
  title: string
  sections: Record<K, SettingsSection<NoInfer<S>>>
  initial: NoInfer<K>
  heading?: ReactNode
  actions?: ReactNode
}) {
  const tr = useT()
  const [tab, select] = useState(initial)
  const { page: Page, medium } = sections[tab]
  return (
    <Modal title={title} medium={medium}>
      {heading}
      <div className="switches settings-tabs" data-scope={scope}>
        {(Object.keys(sections) as K[]).map((key) => {
          const { icon: Icon, label } = sections[key]
          return (
            <button key={key} type="button" aria-pressed={tab === key} onClick={() => select(key)}>
              <Icon />
              {tr(label)}
            </button>
          )
        })}
      </div>
      <Page />
      {actions}
    </Modal>
  )
}
