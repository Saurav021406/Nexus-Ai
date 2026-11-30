import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'

interface MonitorRule {
  id: string
  name: string
  source_table: string
  metric_column: string
  comparison: 'above' | 'below'
  threshold: number
  email_enabled: boolean
  last_value: number | null
  last_checked_at: string | null
  is_triggered: boolean
  is_active: boolean
}

interface MonitorAlert {
  id: string
  rule_id: string
  rule_name: string
  metric_value: number
  threshold: number
  comparison: 'above' | 'below'
  message: string
  email_status: 'not_requested' | 'pending' | 'sent' | 'failed'
  created_at: string
  acknowledged_at: string | null
}

interface MonitorPreview {
  current_value: number
  source_table: string
  metric_column: string
}

const inputClass = 'block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600'

export default function LiveMonitoring({ canEdit }: { canEdit: boolean }) {
  const [name, setName] = useState('')
  const [sourceTable, setSourceTable] = useState('')
  const [metricColumn, setMetricColumn] = useState('')
  const [comparison, setComparison] = useState<'above' | 'below'>('above')
  const [threshold, setThreshold] = useState('')
  const [emailEnabled, setEmailEnabled] = useState(false)
  const [preview, setPreview] = useState<MonitorPreview | null>(null)
  const [rules, setRules] = useState<MonitorRule[]>([])
  const [alerts, setAlerts] = useState<MonitorAlert[]>([])
  const [browserPermission, setBrowserPermission] = useState<NotificationPermission | 'unsupported'>(
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  )
  const [running, setRunning] = useState(false)
  const [loading, setLoading] = useState(true)
  const [pollSeconds, setPollSeconds] = useState(300)
  const [emailAvailable, setEmailAvailable] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadMonitoringData = useCallback(async () => {
    try {
      const [rulesResponse, alertsResponse] = await Promise.all([
        apiFetch('/monitoring/rules'),
        apiFetch('/monitoring/alerts'),
      ])
      setRules((rulesResponse as { rules: MonitorRule[] }).rules)
      setPollSeconds(rulesResponse.poll_interval_seconds)
      setEmailAvailable(rulesResponse.email_available)
      setAlerts((alertsResponse as { alerts: MonitorAlert[] }).alerts)
      setError(null)
    } catch (requestError) {
      setError((requestError as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadMonitoringData()
    const timer = window.setInterval(() => void loadMonitoringData(), 30_000)
    return () => window.clearInterval(timer)
  }, [loadMonitoringData])

  const previewMatchesInputs =
    preview?.source_table === sourceTable.trim() && preview?.metric_column === metricColumn.trim()

  async function testSource() {
    setRunning(true)
    setError(null)
    setPreview(null)
    try {
      const response = await apiFetch('/monitoring/preview', {
        method: 'POST',
        body: JSON.stringify({
          source_table: sourceTable.trim(),
          metric_column: metricColumn.trim(),
        }),
      })
      setPreview({
        ...(response as { current_value: number }),
        source_table: sourceTable.trim(),
        metric_column: metricColumn.trim(),
      })
    } catch (requestError) {
      setError((requestError as Error).message)
    } finally {
      setRunning(false)
    }
  }

  async function enableBrowserNotifications() {
    if (typeof Notification === 'undefined') {
      setBrowserPermission('unsupported')
      setError('This browser does not support desktop notifications.')
      return
    }

    try {
      const permission = await Notification.requestPermission()
      setBrowserPermission(permission)
      setError(permission === 'granted' ? null : 'Browser notification permission was not granted.')
    } catch (requestError) {
      setError((requestError as Error).message)
    }
  }

  async function createMonitor(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setRunning(true)
    setError(null)
    try {
      await apiFetch('/monitoring/rules', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          source_table: sourceTable.trim(),
          metric_column: metricColumn.trim(),
          comparison,
          threshold: Number(threshold),
          email_enabled: emailEnabled,
        }),
      })
      setName('')
      setThreshold('')
      setEmailEnabled(false)
      setPreview(null)
      await loadMonitoringData()
      window.dispatchEvent(new Event('nexus:alerts-changed'))
    } catch (requestError) {
      setError((requestError as Error).message)
    } finally {
      setRunning(false)
    }
  }

  async function deleteMonitor(ruleId: string) {
    setError(null)
    try {
      await apiFetch(`/monitoring/rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE' })
      await loadMonitoringData()
      window.dispatchEvent(new Event('nexus:alerts-changed'))
    } catch (requestError) {
      setError((requestError as Error).message)
    }
  }

  async function acknowledgeAlert(alertId: string) {
    setError(null)
    try {
      await apiFetch(`/monitoring/alerts/${encodeURIComponent(alertId)}/acknowledge`, { method: 'POST' })
      await loadMonitoringData()
      window.dispatchEvent(new Event('nexus:alerts-changed'))
    } catch (requestError) {
      setError((requestError as Error).message)
    }
  }

  return (
    <div className="nexus-tool">
      <p className="nexus-page-note">
        Check a Supabase metric every {pollSeconds / 60} minutes and get an alert when it crosses your threshold.
      </p>

      {canEdit && <form onSubmit={createMonitor} className="nexus-tool__form space-y-5">
        <h2 className="font-medium text-white">Create a monitor</h2>
        <p className="nexus-muted">
          Use a public table or view with a numeric metric and one row for your <code>user_id</code>.
        </p>
        <label className="block space-y-2 text-sm text-slate-300">
          Monitor name
          <input
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
            placeholder="For example: Revenue threshold"
            className={inputClass}
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-2 text-sm text-slate-300">
            Supabase table or view
            <input
              required
              value={sourceTable}
              onChange={(event) => setSourceTable(event.target.value)}
              maxLength={63}
              placeholder="user_kpi_view"
              className={inputClass}
            />
          </label>
          <label className="space-y-2 text-sm text-slate-300">
            Numeric KPI column
            <input
              required
              value={metricColumn}
              onChange={(event) => setMetricColumn(event.target.value)}
              maxLength={63}
              placeholder="monthly_revenue"
              className={inputClass}
            />
          </label>
        </div>

        <button
          type="button"
          onClick={testSource}
          disabled={running || !sourceTable.trim() || !metricColumn.trim()}
          className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {running ? 'Checking source...' : 'Test source'}
        </button>

        {previewMatchesInputs && (
          <p role="status" className="text-sm text-emerald-300">
            Source connected. Your current value is {preview.current_value}.
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <label className="space-y-2 text-sm text-slate-300">
            Alert when KPI is
            <select
              value={comparison}
              onChange={(event) => setComparison(event.target.value as typeof comparison)}
              className={inputClass}
            >
              <option value="above">At or above</option>
              <option value="below">At or below</option>
            </select>
          </label>
          <label className="space-y-2 text-sm text-slate-300 sm:col-span-2">
            Threshold
            <input
              required
              type="number"
              step="any"
              value={threshold}
              onChange={(event) => setThreshold(event.target.value)}
              placeholder="Enter a numeric threshold"
              className={inputClass}
            />
          </label>
        </div>

        <label className="flex items-start gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={emailAvailable && emailEnabled}
            disabled={!emailAvailable}
            onChange={(event) => setEmailEnabled(event.target.checked)}
            className="mt-1 accent-blue-500"
          />
          <span>
            Also email me at my account address when this alert fires.
            <span className="mt-1 block text-xs text-slate-500">
              {emailAvailable ? 'Email is sent once per threshold crossing.' : 'Configure SMTP on the backend to enable email.'}
            </span>
          </span>
        </label>

        <button
          type="submit"
          disabled={
            running || !previewMatchesInputs || !name.trim() ||
            threshold === '' || !Number.isFinite(Number(threshold))
          }
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {running ? 'Saving monitor...' : 'Create monitor'}
        </button>
      </form>}

      {error && <p role="alert" className="rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-300">{error}</p>}

      <section className="nexus-surface space-y-3 p-5">
        <h4 className="font-medium text-white">Your monitors ({rules.length})</h4>
        {loading && <p className="text-sm text-slate-500">Loading monitors...</p>}
        {!loading && rules.length === 0 && <p className="text-sm text-slate-500">No monitors yet.</p>}
        {rules.map((rule) => (
          <article key={rule.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 p-3">
            <div>
              <p className="text-sm font-medium text-slate-200">{rule.name}</p>
              <p className="mt-1 text-xs text-slate-500">
                {rule.source_table}.{rule.metric_column} {rule.comparison === 'above' ? '≥' : '≤'} {rule.threshold}
                {' · Current: '}{rule.last_value ?? 'not checked'}
                {rule.email_enabled ? ' · Email enabled' : ''}
              </p>
              {rule.last_checked_at && (
                <p className="mt-1 text-xs text-slate-600">Checked {new Date(rule.last_checked_at).toLocaleString()}</p>
              )}
            </div>
            <div className="flex items-center gap-3">
              <span className={`rounded-full px-2 py-1 text-xs ${rule.is_triggered ? 'bg-amber-500/10 text-amber-300' : 'bg-emerald-500/10 text-emerald-300'}`}>
                {rule.is_triggered ? 'Threshold crossed' : 'Normal'}
              </span>
              {canEdit && <button
                type="button"
                onClick={() => void deleteMonitor(rule.id)}
                className="text-xs text-slate-400 transition hover:text-red-300"
              >
                Delete
              </button>}
            </div>
          </article>
        ))}
      </section>

      <section className="nexus-surface space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h4 className="font-medium text-white">In-app alerts ({alerts.length})</h4>
          {browserPermission !== 'unsupported' && (
            <button
              type="button"
              onClick={() => void enableBrowserNotifications()}
              disabled={browserPermission === 'granted'}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 transition hover:bg-slate-800 disabled:cursor-default disabled:opacity-60"
            >
              {browserPermission === 'granted' ? 'Browser notifications enabled' : 'Enable browser notifications'}
            </button>
          )}
        </div>
        {alerts.length === 0 && <p className="text-sm text-slate-500">No alerts yet.</p>}
        {alerts.map((alert) => (
          <article key={alert.id} className={`rounded-lg border p-3 ${alert.acknowledged_at ? 'border-slate-800 bg-slate-900/40' : 'border-amber-700/50 bg-amber-950/20'}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-slate-200">{alert.rule_name}</p>
                <p className="mt-1 text-sm text-slate-300">{alert.message}</p>
                <p className="mt-1 text-xs text-slate-500">{new Date(alert.created_at).toLocaleString()}</p>
                {alert.email_status !== 'not_requested' && (
                  <p className="mt-1 text-xs text-slate-500">
                    Email: {alert.email_status === 'sent' ? 'sent' : alert.email_status === 'failed' ? 'failed' : 'sending'}
                  </p>
                )}
              </div>
              {!alert.acknowledged_at && (
                <button
                  type="button"
                  onClick={() => void acknowledgeAlert(alert.id)}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 transition hover:bg-slate-800"
                >
                  Acknowledge
                </button>
              )}
            </div>
          </article>
        ))}
      </section>
    </div>
  )
}
