import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import DataPreviewTable from './DataPreviewTable'
import type { DateMapping } from './DatasetReadiness'

export type ChartRecipe = {
  chart_type: string; x: string | null; y: string | null; title: string | null
  color?: string | null; agg?: 'sum' | 'mean' | 'median' | 'count'
}
export type ChartFilters = {
  category_column?: string; category_value?: string
  date_column?: string; date_format?: DateMapping['format']; start?: string; end?: string
}
export type PointSelection = { category: string; row?: never } | { row: number; category?: never }
type PointRows = { columns: string[]; rows: string[][]; total: number; aggregate: number | null; metric: string | null }

export function chartSelection(recipe: ChartRecipe, event: unknown): PointSelection | null {
  const point = (event as { points?: Array<{
    pointNumber?: number; x?: unknown; label?: unknown; customdata?: unknown; data?: { x?: unknown[] }
  }> } | null)?.points?.[0]
  if (!point) return null
  if (['bar', 'pie'].includes(recipe.chart_type)) {
    const category = recipe.chart_type === 'pie' ? point.label : point.data?.x?.[point.pointNumber ?? -1] ?? point.x
    return typeof category === 'string' || typeof category === 'number' ? { category: String(category) } : null
  }
  if (['scatter', 'line', 'area'].includes(recipe.chart_type) &&
      typeof point.customdata === 'number' && Number.isInteger(point.customdata)) return { row: point.customdata }
  return null
}

export function ChartRows({ datasetId, recipe, filters, selection, onClose, onAdd }: {
  datasetId: string; recipe: ChartRecipe; filters?: ChartFilters
  selection: PointSelection; onClose: () => void; onAdd?: (heading: string, body: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [page, setPage] = useState<PointRows | null>(null)
  const [offset, setOffset] = useState(0)
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    const controller = new AbortController()
    setPage(null)
    setError('')
    apiFetch('/viz/drilldown', {
      method: 'POST', signal: controller.signal,
      body: JSON.stringify({ dataset_id: datasetId, recipe, filters, ...selection, offset }),
    }).then((data) => { if (!controller.signal.aborted) setPage(data) })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message) })
    return () => controller.abort()
  }, [datasetId, recipe, selection, filters, offset, retry])

  const heading = selection.category !== undefined ? `${recipe.x} = ${selection.category}`
    : `Source row ${(selection.row ?? 0) + 1}`
  const globalFilters = [
    filters?.category_column ? `${filters.category_column} = ${filters.category_value ?? ''}` : '',
    filters?.start ? `${filters.date_column} from ${filters.start}` : '',
    filters?.end ? `${filters.date_column} through ${filters.end}` : '',
  ].filter(Boolean)
  const summary = page ? [
    heading,
    `${page.total.toLocaleString()} supporting row${page.total === 1 ? '' : 's'}`,
    page.aggregate != null ? `${page.metric} of ${recipe.y ?? 'rows'} = ${page.aggregate.toLocaleString(undefined, { maximumSignificantDigits: 12 })}` : '',
    ...globalFilters,
    selection.row !== undefined && page.rows[0] ? page.columns.slice(1, 7).map((name, i) => `${name} = ${page.rows[0][i + 1]}`).join('\n') : '',
  ].filter(Boolean) : []

  return <dialog ref={dialog} onClose={onClose} aria-label="Chart supporting rows" className="nexus-chart-dialog nexus-chart-rows">
    <div className="grid gap-3">
      <div className="flex flex-wrap justify-between gap-2">
        <div><h2 className="text-lg font-semibold">Supporting rows</h2><p className="nexus-muted break-words">{heading}</p></div>
        <form method="dialog"><button type="submit" className="nexus-utility" autoFocus>Close rows</button></form>
      </div>
      {!page && !error && <p className="nexus-muted" role="status">Loading supporting rows…</p>}
      {error && <div><p className="nexus-warning" role="alert">{error}</p>
        <button className="nexus-utility" type="button" onClick={() => setRetry((n) => n + 1)}>Retry supporting rows</button></div>}
      {page && <>
        <p className="nexus-muted whitespace-pre-line">{summary.slice(1).join('\n')}</p>
        {page.rows.length > 0 && <DataPreviewTable columns={page.columns} rows={page.rows} label="Chart source rows" />}
        <div className="flex flex-wrap gap-2">
          {page.total > 20 && <>
            <button type="button" className="nexus-utility" disabled={offset === 0} onClick={() => setOffset(offset - 20)}>Previous rows</button>
            <button type="button" className="nexus-utility" disabled={offset + 20 >= page.total} onClick={() => setOffset(offset + 20)}>Next rows</button>
          </>}
          {onAdd && page.total > 0 && <button type="button" className="nexus-primary"
            onClick={() => { onAdd(heading, summary.join('\n')); dialog.current?.close() }}>Add finding to report</button>}
        </div>
      </>}
    </div>
  </dialog>
}

export function DashboardSettings({ columns, filters, onChange, pins, onPins }: {
  columns: string[]; filters: ChartFilters; onChange: (filters: ChartFilters) => void
  pins: ChartRecipe[]; onPins: (charts: ChartRecipe[]) => void
}) {
  function move(index: number, shift: -1 | 1) {
    const next = [...pins]
    const [item] = next.splice(index, 1)
    next.splice(index + shift, 0, item)
    onPins(next)
  }
  return <div className="grid gap-3">
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="grid gap-1 text-sm">Category column
        <select value={filters.category_column ?? ''} onChange={(event) =>
          onChange({ ...filters, category_column: event.target.value || undefined, category_value: undefined })}>
          <option value="">All categories</option>
          {columns.map((column) => <option key={column}>{column}</option>)}
        </select>
      </label>
      {filters.category_column && <label className="grid gap-1 text-sm">Category value
        <input className="nexus-field" value={filters.category_value ?? ''} maxLength={4000}
          onChange={(event) => onChange({ ...filters, category_value: event.target.value })} />
      </label>}
      <label className="grid gap-1 text-sm">Date column
        <select value={filters.date_column ?? ''} onChange={(event) =>
          onChange({ ...filters, date_column: event.target.value || undefined,
            start: event.target.value ? filters.start : undefined, end: event.target.value ? filters.end : undefined })}>
          <option value="">All dates</option>
          {columns.map((column) => <option key={column}>{column}</option>)}
        </select>
      </label>
      {filters.date_column && <div className="grid grid-cols-2 gap-2">
        <label className="grid min-w-0 gap-1 text-sm">From
          <input className="nexus-field" type="date" value={filters.start ?? ''} max={filters.end}
            onChange={(event) => onChange({ ...filters, start: event.target.value || undefined })} />
        </label>
        <label className="grid min-w-0 gap-1 text-sm">Through
          <input className="nexus-field" type="date" value={filters.end ?? ''} min={filters.start}
            onChange={(event) => onChange({ ...filters, end: event.target.value || undefined })} />
        </label>
      </div>}
    </div>
    {pins.length > 0 && <ol className="grid gap-2">
      {pins.map((pin, index) => <li key={index} className="nexus-source">
        <span className="break-words">{pin.title || [pin.chart_type, pin.x, pin.y].filter(Boolean).join(' · ')}</span>
        <div className="flex flex-wrap gap-1">
          <button type="button" className="nexus-utility" disabled={index === 0} onClick={() => move(index, -1)}>Move up</button>
          <button type="button" className="nexus-utility" disabled={index === pins.length - 1} onClick={() => move(index, 1)}>Move down</button>
          <button type="button" className="nexus-utility" onClick={() => onPins(pins.filter((_, i) => i !== index))}>Unpin</button>
        </div>
      </li>)}
    </ol>}
  </div>
}
