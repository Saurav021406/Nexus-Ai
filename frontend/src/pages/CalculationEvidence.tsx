import { useEffect, useRef, useState } from 'react'
import { apiFetch, apiRequest } from '../lib/api'
import type { Locale } from '../lib/locale'

export type Operation = 'count' | 'sum' | 'mean' | 'rate' | 'ratio'
export type MetricDefinition = {
  operation: Operation
  column?: string
  value?: string
  denominator_column?: string
}

export type Calculation = {
  plan: {
    metric: MetricDefinition
    group_by: string | null
    filters: Array<{ column: string; operator: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'; value: string; date_format?: string | null }>
    rank: 'highest' | 'lowest' | null
  }
  formula: string
  unit: 'number' | 'percent'
  total: MetricResult
  groups: Array<MetricResult & { label: string | null }>
}

export type MetricResult = {
  value: number | null
  matched_rows: number
  used_rows: number
  numerator: number
  denominator: number | null
}

type EvidencePage = {
  columns: string[]
  rows: Array<{ source_row: number; values: Array<string | null> }>
  total_rows: number
}

const operators = { eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤' }

export function metricNumber(value: number | null, unit: 'number' | 'percent', locale: Locale) {
  if (value === null) return 'Undefined'
  return new Intl.NumberFormat(locale, { maximumSignificantDigits: 10 }).format(value) + (unit === 'percent' ? '%' : '')
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function CalculationEvidence({ data, datasetId, locale }: {
  data: Calculation; datasetId: string; locale: Locale
}) {
  const [groupIndex, setGroupIndex] = useState('')
  const [page, setPage] = useState<EvidencePage | null>(null)
  const [offset, setOffset] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const selected = groupIndex ? data.groups[Number(groupIndex)] : undefined
  const result = selected ?? data.total

  useEffect(() => () => request.current?.abort(), [])

  async function load(offsetValue: number, download = false) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    const body = JSON.stringify({
      dataset_id: datasetId, plan: data.plan, group: selected?.label ?? null,
      group_selected: selected !== undefined, offset: offsetValue,
    })
    try {
      if (download) {
        const response = await apiRequest('/chat/evidence/csv', { method: 'POST', body, signal: controller.signal })
        const blob = await response.blob()
        if (!controller.signal.aborted) downloadBlob(blob, 'nexus-calculation-evidence.csv')
      } else {
        const next = await apiFetch('/chat/evidence', { method: 'POST', body, signal: controller.signal })
        if (!controller.signal.aborted) {
          setPage(next)
          setOffset(offsetValue)
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <section className="mt-3 space-y-2 rounded-lg border border-slate-700 bg-slate-950/50 p-3" aria-label="Calculation">
    <h4 className="font-semibold text-white">Calculation</h4>
    <p className="break-words text-sm text-slate-300">{data.formula}</p>
    <p className="text-xs text-slate-400">
      {data.plan.filters.length
        ? data.plan.filters.map((filter) => `${filter.column} ${operators[filter.operator]} ${filter.value}`).join(' and ')
        : 'All rows considered'}
      {data.plan.group_by && ` · Grouped by ${data.plan.group_by}`}
    </p>
    {data.groups.length > 0 && <div className="max-h-44 overflow-auto">
      <table className="w-full text-xs">
        <thead><tr className="text-left"><th className="p-1" scope="col">{data.plan.group_by}</th>
          <th className="p-1 text-right" scope="col">Value</th><th className="p-1 text-right" scope="col">Rows used</th></tr></thead>
        <tbody>{data.groups.map((group) => <tr key={JSON.stringify(group.label)} className="border-t border-slate-700">
          <th scope="row" className="p-1 text-left font-normal">{group.label ?? 'Missing'}</th>
          <td className="p-1 text-right">{metricNumber(group.value, data.unit, locale)}</td>
          <td className="p-1 text-right">{group.used_rows}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    <p className="text-xs text-slate-300">
      {selected ? (selected.label ?? 'Missing') : 'Overall'}: {metricNumber(result.value, data.unit, locale)}
      {' · '}{result.used_rows} of {result.matched_rows} matching rows used
      {result.denominator !== null && ` · ${metricNumber(result.numerator, 'number', locale)} ÷ ${metricNumber(result.denominator, 'number', locale)}`}
    </p>
    <div className="flex flex-wrap gap-2">
      {data.groups.length > 0 && <select aria-label="Rows for group" disabled={busy} value={groupIndex}
        onChange={(event) => { setGroupIndex(event.target.value); setPage(null); setError('') }}>
        <option value="">All groups</option>
        {data.groups.map((group, index) => <option value={index} key={JSON.stringify(group.label)}>{group.label ?? 'Missing'}</option>)}
      </select>}
      <button type="button" className="nexus-utility" disabled={busy} onClick={() => void load(0)}>Show source rows</button>
      <button type="button" className="nexus-utility" disabled={busy} onClick={() => void load(0, true)}>Download evidence CSV</button>
    </div>
    {error && <p className="nexus-warning" role="alert">{error}</p>}
    {busy && <p className="nexus-muted" role="status">Loading evidence…</p>}
    {page && <div className="space-y-2">
      <p className="nexus-muted">{page.total_rows ? `Showing ${offset + 1}–${offset + page.rows.length} of ${page.total_rows} source rows` : 'No source rows contributed.'}</p>
      {page.rows.length > 0 && <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr><th scope="col" className="p-1 text-left">Data row</th>
            {page.columns.map((column) => <th scope="col" className="p-1 text-left" key={column}>{column}</th>)}</tr></thead>
          <tbody>{page.rows.map((row) => <tr key={row.source_row} className="border-t border-slate-700">
            <th scope="row" className="p-1 text-left">{row.source_row}</th>
            {row.values.map((value, index) => <td key={index} className="max-w-64 break-words p-1">{value ?? '—'}</td>)}
          </tr>)}</tbody>
        </table>
      </div>}
      {(offset > 0 || offset + page.rows.length < page.total_rows) && <div className="flex flex-wrap gap-2">
        <button type="button" className="nexus-utility" disabled={busy || offset === 0}
          onClick={() => void load(Math.max(offset - 20, 0))}>Previous rows</button>
        <button type="button" className="nexus-utility" disabled={busy || offset + page.rows.length >= page.total_rows}
          onClick={() => void load(offset + page.rows.length)}>Next rows</button>
      </div>}
    </div>}
  </section>
}
