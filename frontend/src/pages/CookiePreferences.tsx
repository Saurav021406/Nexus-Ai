import { useState } from 'react'
import { getAnalyticsPreference, setAnalyticsPreference } from '../lib/telemetry'

export default function CookiePreferences() {
  const [editing, setEditing] = useState(() => getAnalyticsPreference() === null)

  function save(enabled: boolean) {
    setAnalyticsPreference(enabled)
    setEditing(false)
  }

  if (!editing) return <button type="button" className="text-sm text-slate-400 hover:underline" onClick={() => setEditing(true)}>
    Cookie preferences
  </button>
  return <aside aria-label="Cookie and analytics preferences" className="space-y-3 rounded-lg border border-white/15 p-4 text-sm">
    <p>We use browser storage for sign-in and settings. You can choose whether to share workspace view counts.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="nexus-utility" onClick={() => save(false)}>Essential only</button>
      <button type="button" className="nexus-utility" onClick={() => save(true)}>Allow analytics</button>
    </div>
  </aside>
}
