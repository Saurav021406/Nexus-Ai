import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import { locales, type Locale } from '../lib/locale'
import type { SavedMetric } from './CustomMetrics'

interface Column {
  name: string
  dtype: string
  unique_count: number
}

interface Choice {
  value: string
  rows: number
}

type Kind = 'count' | 'sum' | 'mean' | 'rate' | 'saved'

interface Group {
  label: string
  rows: number
  usable_rows: number
  value: number
}

interface ComparisonResult {
  baseline: Group
  comparison: Group
  change: number
  relative_pct: number | null
  formula?: string
  segments: Array<{ label: string | null; baseline: number; comparison: number; change: number }>
}

function useColumnValues(datasetId: string, column: string) {
  const [state, setState] = useState({ column: '', values: [] as Choice[], error: '' })
  useEffect(() => {
    if (!column) return
    const controller = new AbortController()
    apiFetch('/root-cause/comparison/values', {
      method: 'POST',
      body: JSON.stringify({ dataset_id: datasetId, column }),
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) setState({ column, values: data.values, error: '' })
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setState({ column, values: [], error: err.message })
      })
    return () => controller.abort()
  }, [datasetId, column])

  if (!column) return { values: [], error: '', loading: false }
  if (state.column !== column) return { values: [], error: '', loading: true }
  return { ...state, loading: false }
}

export default function GroupComparison({ datasetId, columns, savedMetrics, locale }: {
  datasetId: string; columns: Column[]; savedMetrics: SavedMetric[]; locale: Locale
}) {
  const groupColumns = columns.filter((item) => item.unique_count >= 2 && item.unique_count <= 100)
  const [group, setGroup] = useState(() => (
    groupColumns.find((item) => /^(version|run)$/i.test(item.name.trim()))?.name ?? ''
  ))
  const [baseline, setBaseline] = useState('')
  const [comparison, setComparison] = useState('')
  const [kind, setKind] = useState<Kind>('count')
  const [metric, setMetric] = useState('')
  const [savedMetricId, setSavedMetricId] = useState('')
  const [value, setValue] = useState('')
  const [segment, setSegment] = useState('')
  const [result, setResult] = useState<ComparisonResult | null>(null)
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const request = useRef<AbortController | null>(null)
  const groups = useColumnValues(datasetId, group)
  const metricValues = useColumnValues(datasetId, kind === 'rate' ? metric : '')
  const breakdowns = columns.filter((item) => item.name !== group && item.name !== metric && item.unique_count <= 30)
  const metrics = columns.filter((item) =>
    item.name !== group && (kind === 'rate' ? item.unique_count > 0 && item.unique_count <= 100 : item.dtype === 'numeric')
  )
  const numbers = new Intl.NumberFormat(locales[locale].speech, { maximumFractionDigits: 4 })
  const formatted = (number: number, suffix = '') => numbers.format(number) + suffix
  const signed = (number: number, suffix = '') => (number > 0 ? '+' : '') + formatted(number, suffix)
  const operation = kind === 'saved' ? savedMetrics.find((item) => item.id === savedMetricId)?.definition.operation : kind
  const isPercent = operation === 'rate' || operation === 'ratio'
  const unit = isPercent ? '%' : ''
  const changeUnit = isPercent ? ' pp' : ''

  useEffect(() => () => request.current?.abort(), [])

  function clearResult() {
    setResult(null)
    setError('')
  }

  async function run(event: React.FormEvent) {
    event.preventDefault()
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setRunning(true)
    clearResult()
    try {
      const data = await apiFetch('/root-cause/compare', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({
          dataset_id: datasetId,
          group_column: group,
          baseline,
          comparison,
          segment_column: segment || null,
          metric: kind === 'saved' ? { kind, metric_id: savedMetricId }
            : kind === 'count' ? { kind } : kind === 'rate' ? { kind, column: metric, value } : { kind, column: metric },
        }),
      })
      if (!controller.signal.aborted) setResult(data)
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setRunning(false)
    }
  }

  if (groupColumns.length === 0) {
    return <p className="nexus-muted">This dataset needs a group column with 2–100 distinct values to compare, such as Version or Run.</p>
  }

  return <div className="space-y-4">
    <p className="nexus-muted">Choose a baseline and a comparison group. Compare counts, numeric metrics, or the rate of an outcome such as a “Yes” answer.</p>
    <form onSubmit={run} className="nexus-tool__form !p-4">
      <fieldset disabled={running} className="grid gap-4 disabled:opacity-70">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1.5 text-sm">
            Group by
            <select value={group} required onChange={(event) => {
              const next = event.target.value
              setGroup(next)
              setBaseline('')
              setComparison('')
              if (metric === next) { setMetric(''); setValue('') }
              if (segment === next) setSegment('')
              clearResult()
            }}>
              <option value="">Choose a column</option>
              {groupColumns.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm">
            Baseline
            <select value={baseline} required disabled={groups.values.length < 2}
              onChange={(event) => { setBaseline(event.target.value); clearResult() }}>
              <option value="">{groups.loading ? 'Loading values…' : 'Choose a group'}</option>
              {groups.values.map((item) => (
                <option key={item.value} value={item.value} disabled={item.value === comparison}>
                  {item.value} ({formatted(item.rows)} rows)
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm">
            Compare with
            <select value={comparison} required disabled={groups.values.length < 2}
              onChange={(event) => { setComparison(event.target.value); clearResult() }}>
              <option value="">{groups.loading ? 'Loading values…' : 'Choose a group'}</option>
              {groups.values.map((item) => (
                <option key={item.value} value={item.value} disabled={item.value === baseline}>
                  {item.value} ({formatted(item.rows)} rows)
                </option>
              ))}
            </select>
          </label>
        </div>
        {group && !groups.loading && !groups.error && groups.values.length < 2 && (
          <p className="nexus-muted">Choose a column with at least two distinct nonblank values.</p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1.5 text-sm">
            Metric
            <select value={kind} onChange={(event) => {
              setKind(event.target.value as Kind)
              setMetric('')
              setValue('')
              clearResult()
            }}>
              <option value="count">Row count</option>
              <option value="sum">Sum of a numeric column</option>
              <option value="mean">Average of a numeric column</option>
              <option value="rate">Percentage matching a value</option>
              {savedMetrics.length > 0 && <option value="saved">Saved custom metric</option>}
            </select>
          </label>
          {kind === 'saved' && <label className="grid gap-1.5 text-sm">
            Custom metric
            <select required value={savedMetricId} onChange={(event) => { setSavedMetricId(event.target.value); clearResult() }}>
              <option value="">Choose a saved metric</option>
              {savedMetrics.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>}
          {kind !== 'count' && kind !== 'saved' && <label className="grid gap-1.5 text-sm">
            Metric column
            <select value={metric} required onChange={(event) => {
              const next = event.target.value
              setMetric(next)
              setValue('')
              if (segment === next) setSegment('')
              clearResult()
            }}>
              <option value="">{metrics.length ? 'Choose a column' : 'No eligible columns'}</option>
              {metrics.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
          </label>}
          {kind === 'rate' && <label className="grid gap-1.5 text-sm">
            Count rows matching
            <select value={value} required disabled={metricValues.values.length === 0}
              onChange={(event) => { setValue(event.target.value); clearResult() }}>
              <option value="">{metricValues.loading ? 'Loading values…' : 'Choose a value'}</option>
              {metricValues.values.map((item) => <option key={item.value} value={item.value}>{item.value}</option>)}
            </select>
          </label>}
          <label className="grid gap-1.5 text-sm">
            Break down by (optional)
            <select value={segment} onChange={(event) => { setSegment(event.target.value); clearResult() }}>
              <option value="">No breakdown</option>
              {breakdowns.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
          </label>
        </div>
        <button className="nexus-primary justify-self-start" type="submit"
          disabled={running || !group || !baseline || !comparison || groups.loading ||
            (kind === 'saved' ? !savedMetricId : kind !== 'count' && !metric) ||
            (kind === 'rate' && (!value || metricValues.loading))}>
          {running ? 'Comparing…' : 'Compare groups'}
        </button>
      </fieldset>
    </form>
    {[groups.error, metricValues.error, error].filter(Boolean).map((message, index) => (
      <p key={index} role="alert" className="nexus-warning">{message}</p>
    ))}
    {result && <section className="space-y-3" aria-label="Comparison results">
      {result.formula && <p className="nexus-muted">{result.formula}</p>}
      <div className="grid gap-2 sm:grid-cols-3">
        {([['Baseline', result.baseline], ['Comparison', result.comparison]] as const).map(([title, item]) => (
          <div className="nexus-surface min-w-0 p-3" key={title}>
            <p className="nexus-muted">{title}</p>
            <p className="break-words font-semibold">{item.label}</p>
            <p className="my-1.5 text-2xl">{formatted(item.value, unit)}</p>
            <p className="nexus-muted">{formatted(item.rows)} rows
              {item.usable_rows !== item.rows && ` · ${formatted(item.usable_rows)} with usable metric values`}
            </p>
          </div>
        ))}
        <div className="nexus-surface p-3">
          <p className="nexus-muted">Change</p>
          <p className="my-1.5 text-2xl">{signed(result.change, changeUnit)}</p>
          {result.relative_pct !== null && <p className="nexus-muted">{signed(result.relative_pct, '%')} relative to baseline magnitude</p>}
          {isPercent && <p className="nexus-muted">Percentage points</p>}
        </div>
      </div>
      {result.segments.length > 0 && <div className="nexus-surface space-y-2 p-3">
        <h3 className="font-semibold">Contributors by {segment}</h3>
        <p className="nexus-muted">
          {operation === 'mean' || isPercent
            ? 'Each segment uses the full group denominator. The impacts add up to the overall change before rounding.'
            : 'The impacts add up to the overall change before rounding.'}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[25rem] text-sm">
            <thead><tr className="text-left text-slate-400">
              <th scope="col" className="p-2">Segment</th>
              <th scope="col" className="p-2 text-right">Baseline portion</th>
              <th scope="col" className="p-2 text-right">Comparison portion</th>
              <th scope="col" className="p-2 text-right">Impact</th>
            </tr></thead>
            <tbody>{result.segments.map((item) => (
              <tr key={JSON.stringify(item.label)} className="border-t border-slate-700/60">
                <th scope="row" className="max-w-64 break-words p-2 text-left font-medium">{item.label ?? 'Missing value'}</th>
                <td className="p-2 text-right tabular-nums">{formatted(item.baseline, unit)}</td>
                <td className="p-2 text-right tabular-nums">{formatted(item.comparison, unit)}</td>
                <td className="p-2 text-right font-medium tabular-nums">{signed(item.change, changeUnit)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>}
    </section>}
  </div>
}
