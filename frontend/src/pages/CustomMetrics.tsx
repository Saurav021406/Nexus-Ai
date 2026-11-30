import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import type { Locale } from '../lib/locale'
import CalculationEvidence, { type Calculation, type MetricDefinition, type Operation } from './CalculationEvidence'

const Plot = lazy(() => import('./WorkspacePlot'))

export type SavedMetric = { id: string; name: string; definition: MetricDefinition }

export default function CustomMetrics({ datasetId, columns, saved, locale, canEdit, onSaved }: {
  datasetId: string
  columns: Array<{ name: string; dtype: string; unique_count: number }>
  saved: SavedMetric[]
  locale: Locale
  canEdit: boolean
  onSaved: (metrics: SavedMetric[]) => void
}) {
  const [selected, setSelected] = useState(saved[0]?.id ?? '')
  const [group, setGroup] = useState('')
  const [name, setName] = useState('')
  const [operation, setOperation] = useState<Operation>('ratio')
  const [column, setColumn] = useState('')
  const [denominator, setDenominator] = useState('')
  const [value, setValue] = useState('')
  const [editing, setEditing] = useState(canEdit && saved.length === 0)
  const [result, setResult] = useState<Calculation | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const controllerRef = useRef<AbortController | null>(null)
  const selectedMetric = saved.find((metric) => metric.id === selected)
  const metricColumns = columns.filter((item) => operation === 'rate' || item.dtype === 'numeric')
  const groups = columns.filter((item) => item.unique_count >= 2 && item.unique_count <= 100)
  const definition: MetricDefinition = {
    operation,
    ...(operation !== 'count' ? { column } : {}),
    ...(operation === 'ratio' ? { denominator_column: denominator } : {}),
    ...(operation === 'rate' ? { value } : {}),
  }
  const defined = operation === 'count' || Boolean(column && (operation !== 'ratio' || denominator) &&
    (operation !== 'rate' || value.trim()))
  const path = `/datasets/${encodeURIComponent(datasetId)}/metrics`
  const chartGroups = result?.groups.filter((item) => item.value !== null) ?? []

  useEffect(() => () => controllerRef.current?.abort(), [])

  function clear() {
    setResult(null)
    setError('')
    setNotice('')
  }

  function edit(metric?: SavedMetric) {
    clear()
    setEditing(true)
    setSelected(metric?.id ?? '')
    setName(metric?.name ?? '')
    setOperation(metric?.definition.operation ?? 'ratio')
    setColumn(metric?.definition.column ?? '')
    setValue(metric?.definition.value ?? '')
    setDenominator(metric?.definition.denominator_column ?? '')
  }

  async function act(action: 'calculate' | 'save' | 'delete') {
    if (controllerRef.current) return
    const controller = new AbortController()
    controllerRef.current = controller
    setError('')
    setNotice('')
    setPending(true)
    const signal = controller.signal
    try {
      if (action === 'calculate') {
        const next = await apiFetch(`${path}/evaluate`, {
          method: 'POST', signal,
          body: JSON.stringify({ ...(editing ? { definition } : { metric_id: selected }), group_by: group || null }),
        })
        if (!signal.aborted) setResult(next)
      } else {
        const itemPath = selected ? `${path}/${encodeURIComponent(selected)}` : path
        const response = await apiFetch(itemPath, {
          method: action === 'delete' ? 'DELETE' : selected ? 'PUT' : 'POST',
          body: action === 'save' ? JSON.stringify({ name: name.trim(), definition }) : undefined,
          signal,
        }) as { metrics: SavedMetric[] }
        if (signal.aborted) return
        onSaved(response.metrics)
        setEditing(false)
        setResult(null)
        setSelected(action === 'save'
          ? (response.metrics.find((item) => item.name === name.trim())?.id ?? '')
          : (response.metrics[0]?.id ?? ''))
        setNotice(action === 'save' ? 'Metric saved for this dataset.' : 'Metric removed.')
      }
    } catch (err) {
      if (!signal.aborted) setError((err as Error).message)
    } finally {
      controllerRef.current = null
      if (!signal.aborted) setPending(false)
    }
  }

  return <div className="nexus-tool">
    <p className="nexus-muted">Define a calculation once, then chart it by group or choose it in Compare runs or versions.</p>
    <form className="nexus-tool__form grid gap-4" onSubmit={(event) => { event.preventDefault(); void act('calculate') }}>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1.5 text-sm">Saved metric
          <select value={selected} disabled={pending} onChange={(event) => {
            clear()
            setSelected(event.target.value)
            setEditing(false)
          }}>
            <option value="">{saved.length ? 'Choose a saved metric' : 'No saved metrics'}</option>
            {saved.map((metric) => <option key={metric.id} value={metric.id}>{metric.name}</option>)}
          </select>
        </label>
        {canEdit && <button className="nexus-utility" type="button" disabled={pending} onClick={() => edit()}>New metric</button>}
        {canEdit && selectedMetric && !editing && <>
          <button className="nexus-utility" type="button" disabled={pending} onClick={() => edit(selectedMetric)}>Edit</button>
          <button className="nexus-utility" type="button" disabled={pending} onClick={() => {
            if (window.confirm(`Remove the saved metric “${selectedMetric.name}”?`)) void act('delete')
          }}>Remove</button>
        </>}
      </div>
      {canEdit && editing && <fieldset className="grid gap-3 sm:grid-cols-2" disabled={pending}>
        <label className="grid gap-1.5 text-sm">Name
          <input className="nexus-field" value={name} maxLength={80} onChange={(event) => { setName(event.target.value); clear() }} />
        </label>
        <label className="grid gap-1.5 text-sm">Calculation
          <select value={operation} onChange={(event) => {
            setOperation(event.target.value as Operation); setColumn(''); setDenominator(''); setValue(''); clear()
          }}>
            <option value="ratio">Ratio of two sums (%)</option>
            <option value="rate">Percentage matching a value</option>
            <option value="sum">Sum</option><option value="mean">Average</option><option value="count">Row count</option>
          </select>
        </label>
        {operation !== 'count' && <label className="grid gap-1.5 text-sm">{operation === 'ratio' ? 'Numerator column' : 'Column'}
          <select value={column} onChange={(event) => { setColumn(event.target.value); clear() }}>
            <option value="">Choose a column</option>
            {metricColumns.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
        </label>}
        {operation === 'ratio' && <label className="grid gap-1.5 text-sm">Denominator column
          <select value={denominator} onChange={(event) => { setDenominator(event.target.value); clear() }}>
            <option value="">Choose a column</option>
            {metricColumns.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
        </label>}
        {operation === 'rate' && <label className="grid gap-1.5 text-sm">Exact value to match
          <input className="nexus-field" value={value} maxLength={500}
            onChange={(event) => { setValue(event.target.value); clear() }} placeholder="Yes" />
        </label>}
      </fieldset>}
      <label className="grid gap-1.5 text-sm sm:max-w-sm">Chart by (optional)
        <select value={group} onChange={(event) => { setGroup(event.target.value); clear() }} disabled={pending}>
          <option value="">Overall value</option>
          {groups.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="nexus-utility" disabled={pending || (editing ? !defined : !selectedMetric)}>Calculate</button>
        {canEdit && editing && <button type="button" className="nexus-primary" disabled={pending || !defined || !name.trim()}
          onClick={() => void act('save')}>Save metric</button>}
      </div>
      {pending && <p className="nexus-muted" role="status">Working…</p>}
      {notice && <p className="nexus-muted" role="status">{notice}</p>}
      {error && <p className="nexus-warning" role="alert">{error}</p>}
    </form>
    {result && chartGroups.length > 0 && <Suspense fallback={<p role="status">Loading chart…</p>}>
      <Plot data={[{
        type: 'bar', x: chartGroups.map((_, index) => index), y: chartGroups.map((item) => item.value),
        customdata: chartGroups.map((item) => item.label ?? 'Missing'),
        hovertemplate: '%{customdata}: %{y}<extra></extra>',
        marker: { color: '#91edcb' },
      }]} layout={{
        autosize: true, height: 300, paper_bgcolor: '#101c1f', plot_bgcolor: '#101c1f', font: { color: '#e2eeeb' },
        xaxis: { title: { text: group }, tickmode: 'array', tickvals: chartGroups.map((_, index) => index),
          ticktext: chartGroups.map((item) => item.label ?? 'Missing'), automargin: true },
        yaxis: { ticksuffix: result.unit === 'percent' ? '%' : '', automargin: true },
        margin: { l: 55, r: 15, t: 15, b: 50 },
      }} useResizeHandler style={{ width: '100%' }} config={{ displayModeBar: false, responsive: true }} />
    </Suspense>}
    {result && <CalculationEvidence data={result} datasetId={datasetId} locale={locale} />}
  </div>
}
