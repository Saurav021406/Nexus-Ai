import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'

type Entry = { kind: 'view' | 'client_error' | 'server_error'; area: string; events: number; last_seen: string }
const eventLabels = { view: 'Page view', client_error: 'Browser error', server_error: 'API error' }

export default function UsageTelemetry() {
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void apiFetch('/operations/summary', { signal: controller.signal }).then((response) => {
      if (!controller.signal.aborted) setEntries(response.events)
    }).catch(() => {
      if (!controller.signal.aborted) setError('Couldn’t load usage and errors. Try again.')
    })
    return () => controller.abort()
  }, [attempt])

  return <section className="mt-6 space-y-3 rounded-xl border border-[#334e47] p-5" aria-labelledby="operations-summary">
    <h2 id="operations-summary" className="text-xl font-semibold text-white">Usage and errors</h2>
    <p className="nexus-muted">Page views and technical errors from the past seven days.</p>
    {error ? <div className="space-y-3">
      <p role="alert" className="nexus-warning">{error}</p>
      <button type="button" className="nexus-utility" onClick={() => { setError(''); setAttempt(attempt + 1) }}>Try again</button>
    </div> : !entries ? <p role="status" className="nexus-muted">Loading usage and errors…</p>
      : entries.length === 0 ? <p className="nexus-muted">No workspace events have been recorded yet.</p>
        : <div className="overflow-x-auto"><table className="w-full min-w-[24rem] text-left text-sm">
          <thead><tr className="text-slate-400"><th scope="col" className="p-2">Event</th><th scope="col" className="p-2">Area</th><th scope="col" className="p-2">Count</th><th scope="col" className="p-2">Last seen</th></tr></thead>
          <tbody>{entries.map((entry) => <tr className="border-t border-white/10" key={`${entry.kind}/${entry.area}`}>
            <td className="p-2">{eventLabels[entry.kind]}</td><td className="p-2 capitalize">{entry.area.replace(/-/g, ' ')}</td>
            <td className="p-2 tabular-nums">{entry.events}</td><td className="p-2">{new Date(entry.last_seen).toLocaleString()}</td>
          </tr>)}</tbody>
        </table></div>}
  </section>
}
