import { useEffect, useId, useState } from 'react'
import { labels, type Locale } from '../lib/locale'
import type { WorkspaceTab } from './UploadDataset'

const groups = ['dataTools', 'analysisTools', 'createTools', 'operationsTools'] as const
type ToolGroup = typeof groups[number]

export interface WorkspaceTool {
  id: WorkspaceTab
  group: 'primary' | ToolGroup
  disabled?: 'datasetUnavailable' | 'readOnly'
}

export default function WorkspaceNavigation({ items, active, locale, onSelect }: {
  items: WorkspaceTool[]
  active: WorkspaceTab
  locale: Locale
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
    if (mobileOpen) {
      setMobileOpen(false)
      requestAnimationFrame(() => document.getElementById('workspace-title')?.focus())
    }
  }

  function renderTool(item: WorkspaceTool) {
    return (
      <li key={item.id}>
        <button type="button" className="nexus-nav-link" aria-current={active === item.id ? 'page' : undefined}
          disabled={Boolean(item.disabled)} title={item.disabled ? t[item.disabled] : undefined} onClick={() => select(item.id)}>
          {t[item.id]}
        </button>
      </li>
    )
  }

  return (
    <nav aria-label={t.tools} className="nexus-sidebar" data-mobile-open={mobileOpen}>
      <button type="button" className="nexus-mobile-nav" aria-expanded={mobileOpen}
        aria-controls={`${id}-tools`} onClick={() => setMobileOpen((open) => !open)}>
        {t.tools}
      </button>
      <div className="nexus-nav-menu" id={`${id}-tools`}>
        <ul className="nexus-nav-primary">{items.filter((item) => item.group === 'primary').map(renderTool)}</ul>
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
                  {t[group]}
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
