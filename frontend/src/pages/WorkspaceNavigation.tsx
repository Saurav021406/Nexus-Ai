import { useEffect, useId, useState } from 'react'
import { labels, type Locale } from '../lib/locale'
import type { WorkspaceTab } from './UploadDataset'
import WorkspaceIcon, { type WorkspaceIconName } from './WorkspaceIcon'

const groups = ['dataTools', 'analysisTools', 'createTools', 'operationsTools'] as const
type ToolGroup = typeof groups[number]
const icons: Partial<Record<WorkspaceTab | ToolGroup, WorkspaceIconName>> = {
  home: 'home', history: 'database', reports: 'report', monitoring: 'alerts',
  dataTools: 'database', analysisTools: 'chart', createTools: 'report', operationsTools: 'operations',
}

export interface WorkspaceTool {
  id: WorkspaceTab
  group: 'primary' | ToolGroup
  disabled?: 'datasetUnavailable' | 'readOnly'
}

export default function WorkspaceNavigation({ items, active, locale, unreadAlerts, onSelect }: {
  items: WorkspaceTool[]
  active: WorkspaceTab
  locale: Locale
  unreadAlerts: number
  onSelect: (tab: WorkspaceTab) => void
}) {
  const t = labels[locale]
  const id = useId()
  const activeGroup = items.find((item) => item.id === active)?.group
  const expandedGroup = activeGroup === 'primary' ? undefined : activeGroup
  const [expanded, setExpanded] = useState<ToolGroup | undefined>(expandedGroup)
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    setExpanded(expandedGroup)
    setMobileOpen(false)
  }, [active, expandedGroup])

  function select(tab: WorkspaceTab) {
    onSelect(tab)
    setMobileOpen(false)
    requestAnimationFrame(() => document.getElementById('workspace-title')?.focus({ preventScroll: true }))
  }

  function renderTool(item: WorkspaceTool) {
    const icon = item.group === 'primary' ? icons[item.id] : undefined
    const label = item.id === 'history' ? t.datasets : item.id === 'monitoring' ? t.alerts : t[item.id]
    const unread = item.id === 'monitoring' ? unreadAlerts : 0
    return (
      <li key={item.id}>
        <button type="button" className="nexus-nav-link" aria-current={active === item.id ? 'page' : undefined}
          aria-label={unread > 0 ? `${label} (${unread})` : undefined}
          disabled={Boolean(item.disabled)} title={item.disabled ? t[item.disabled] : undefined} onClick={() => select(item.id)}>
          {icon && <WorkspaceIcon name={icon} />} <span>{label}</span>
          {unread > 0 && <span className="nexus-unread" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
        </button>
      </li>
    )
  }

  return (
    <nav aria-label={t.tools} className="nexus-sidebar" data-mobile-open={mobileOpen}>
      <ul className="nexus-nav-primary">{items.filter((item) => item.group === 'primary').map(renderTool)}</ul>
      <button type="button" className="nexus-mobile-nav" aria-expanded={mobileOpen}
        aria-controls={`${id}-tools`} onClick={() => setMobileOpen((open) => !open)}>
        <WorkspaceIcon name="menu" /> <span>{t.moreTools}</span>
      </button>
      <div className="nexus-nav-body" id={`${id}-tools`}>
        <div className="nexus-nav-groups">
          {groups.map((group) => {
            const tools = items.filter((item) => item.group === group)
            if (tools.length === 0) return null
            const open = expanded === group
            const panel = `${id}-${group}`
            return (
              <div key={group} className="nexus-nav-group">
                <button type="button" className="nexus-nav-disclosure" aria-expanded={open} aria-controls={panel}
                  data-current={activeGroup === group}
                  onClick={() => setExpanded(open ? undefined : group)}>
                  <WorkspaceIcon name={icons[group] ?? 'menu'} /> <span>{t[group]}</span>
                </button>
                <ul className="nexus-nav-sublist" id={panel} hidden={!open}>{tools.map(renderTool)}</ul>
              </div>
            )
          })}
        </div>
      </div>
    </nav>
  )
}
