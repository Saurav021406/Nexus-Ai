import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import type { CleanResult } from './UploadDataset'

interface Finding {
  id: string
  title: string
  action: string
  column: string | null
  affected_rows: number
  samples: Array<{ source_row: number; before: string | null; after: string | null }>
}

interface Preview {
  report: {
    steps_applied: Finding[]
    before: { row_count: number }
    after: { row_count: number }
  }
  preview_token: string
}

type Range = { column: string; minimum: number | null; maximum: number | null }
type FindingPage = { samples: Finding['samples']; total: number; offset: number }

function FindingRows({ item, source }: { item: Finding; source?: { datasetId: string; rule: Range | null } }) {
  const [page, setPage] = useState<FindingPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const requestRef = useRef<AbortController | null>(null)
  const samples = page?.samples ?? item.samples
  const offset = page?.offset ?? 0
  const total = page?.total ?? item.affected_rows
  const pageSize = item.samples.length

  useEffect(() => () => requestRef.current?.abort(), [])

  async function view(position: number) {
    if (!source || requestRef.current) return
    setError('')
    if (position === 0) {
      setPage(null)
      return
    }
    const controller = new AbortController()
    requestRef.current = controller
    setLoading(true)
    try {
      const data = await apiFetch('/clean/review/rows', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({ dataset_id: source.datasetId, rule: source.rule, issue_id: item.id, offset: position }),
      })
      if (!controller.signal.aborted) setPage(data)
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      requestRef.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  return <div className="mt-2 overflow-x-auto">
    {total > pageSize && <p className="nexus-muted">Rows {offset + 1}–{offset + samples.length} of {total} affected rows</p>}
    <table className="w-full text-xs">
      <thead><tr><th scope="col" className="p-1 text-left">Data row</th>
        <th scope="col" className="p-1 text-left">Original</th>
        <th scope="col" className="p-1 text-left">After fix</th>
      </tr></thead>
      <tbody>{samples.map((row) => <tr key={row.source_row} className="border-t border-slate-700">
        <th scope="row" className="p-1 text-left">{row.source_row}</th>
        <td className="max-w-72 whitespace-pre-wrap break-words p-1">{row.before ?? 'Missing'}</td>
        <td className="max-w-72 whitespace-pre-wrap break-words p-1">{row.after ?? (item.column ? 'Missing' : 'Row removed')}</td>
      </tr>)}</tbody>
    </table>
    {source && total > pageSize && <div className="my-2 flex flex-wrap gap-2">
      <button type="button" className="nexus-utility" disabled={loading || offset === 0}
        onClick={() => void view(Math.max(offset - pageSize, 0))}>Previous rows</button>
      <button type="button" className="nexus-utility" disabled={loading || offset + samples.length >= total}
        onClick={() => void view(offset + samples.length)}>Next rows</button>
    </div>}
    {error && <p className="nexus-warning" role="alert">{error}</p>}
  </div>
}

export default function QualityReview({ datasetId, columns, onSaved }: {
  datasetId: string
  columns: Array<{ name: string; dtype: string }>
  onSaved: (result: CleanResult) => void
}) {
  const numeric = columns.filter((item) => item.dtype === 'numeric')
  const [boundColumn, setBoundColumn] = useState('')
  const [min, setMin] = useState('')
  const [max, setMax] = useState('')
  const [scannedRule, setScannedRule] = useState<Range | null>(null)
  const [findings, setFindings] = useState<Finding[] | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const controllerRef = useRef<AbortController | null>(null)
  const invalidRule = Boolean(boundColumn && (!min && !max || min && max && Number(min) > Number(max)))

  useEffect(() => () => controllerRef.current?.abort(), [])

  function resetScan() {
    setFindings(null)
    setPreview(null)
    setSelected([])
    setError('')
    setNotice('')
  }

  async function run(action: 'findings' | 'preview' | 'apply') {
    if (controllerRef.current || (action === 'apply' && !preview)) return
    const controller = new AbortController()
    controllerRef.current = controller
    const signal = controller.signal
    setPending(true)
    setError('')
    setNotice('')
    try {
      const rule = action === 'findings' && boundColumn
        ? { column: boundColumn, minimum: min ? Number(min) : null, maximum: max ? Number(max) : null }
        : action === 'findings' ? null : scannedRule
      const response = await apiFetch(`/clean/review/${action}`, {
        method: 'POST', signal,
        body: JSON.stringify({
          dataset_id: datasetId, rule,
          ...(action === 'findings' ? {} : { issues: selected }),
          ...(action === 'apply' ? { preview_token: preview?.preview_token } : {}),
        }),
      })
      if (signal.aborted) return
      if (action === 'findings') {
        resetScan()
        setScannedRule(rule)
        setFindings(response.findings)
      } else if (action === 'preview') {
        setPreview(response)
      } else {
        setPreview(null)
        setSelected([])
        setNotice(`Saved cleaned version ${response.version_number}. The source dataset is unchanged.`)
        onSaved(response)
      }
    } catch (err) {
      if (!signal.aborted) {
        if (action === 'apply') setPreview(null)
        setError((err as Error).message)
      }
    } finally {
      controllerRef.current = null
      if (!signal.aborted) setPending(false)
    }
  }

  return <section className="nexus-tool__form space-y-3" aria-label="Review specific data issues">
    <div>
      <h3 className="font-semibold">Find and fix data quality issues</h3>
      <p className="nexus-muted">Review duplicates, inconsistent labels, and invalid numbers. Save selected fixes as a new cleaned copy.</p>
    </div>
    {numeric.length > 0 && <form className="grid gap-2 sm:grid-cols-3"
      onSubmit={(event) => { event.preventDefault(); if (!invalidRule) void run('findings') }}>
      <label className="grid gap-1 text-sm">Check allowed range
        <select disabled={pending} value={boundColumn} onChange={(event) => { setBoundColumn(event.target.value); resetScan() }}>
          <option value="">No range rule</option>
          {numeric.map((item) => <option value={item.name} key={item.name}>{item.name}</option>)}
        </select>
      </label>
      {boundColumn && <>
        <label className="grid gap-1 text-sm">Minimum (optional)
          <input className="nexus-field" type="number" step="any" value={min} disabled={pending}
            onChange={(event) => { setMin(event.target.value); resetScan() }} />
        </label>
        <label className="grid gap-1 text-sm">Maximum (optional)
          <input className="nexus-field" type="number" step="any" value={max} disabled={pending}
            onChange={(event) => { setMax(event.target.value); resetScan() }} />
        </label>
      </>}
    </form>}
    {invalidRule && <p className="nexus-muted">Set a minimum or maximum. The minimum must be at or below the maximum.</p>}
    <button type="button" className="nexus-utility" disabled={pending || invalidRule} onClick={() => void run('findings')}>Scan for issues</button>
    {findings?.length === 0 && <p className="nexus-muted" role="status">No issues found by these checks.</p>}
    {findings && findings.length > 0 && <ul className="grid gap-2">
      {findings.map((item) => <li key={item.id} className="nexus-surface p-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={selected.includes(item.id)} disabled={pending}
            onChange={(event) => {
              setPreview(null)
              setNotice('')
              const checked = event.target.checked
              setSelected((current) => checked ? [...current, item.id] : current.filter((id) => id !== item.id))
            }} />
          <span>{item.title}{item.column && ` · ${item.column}`} ({item.affected_rows} rows)</span>
        </label>
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-slate-400">{item.action} · View rows</summary>
          <FindingRows item={item} source={{ datasetId, rule: scannedRule }} />
        </details>
      </li>)}
    </ul>}
    {selected.length > 0 && <button type="button" className="nexus-utility" disabled={pending}
      onClick={() => void run('preview')}>Preview selected fixes</button>}
    {preview && <section className="nexus-surface space-y-2 p-3">
      <h4 className="font-semibold">Fix preview</h4>
      <p className="nexus-muted">{preview.report.before.row_count} original rows · {preview.report.after.row_count} rows in the cleaned copy</p>
      {preview.report.steps_applied.map((item) => <div key={item.id}>
        <h5 className="text-sm font-semibold">{item.title}{item.column && ` · ${item.column}`}</h5>
        {item.affected_rows ? <FindingRows item={item} /> : <p className="nexus-muted">These rows are already removed by another selected fix.</p>}
      </div>)}
      <button className="nexus-primary" type="button" disabled={pending} onClick={() => void run('apply')}>Save cleaned copy</button>
    </section>}
    {pending && <p className="nexus-muted" role="status">Working…</p>}
    {notice && <p className="nexus-muted" role="status">{notice}</p>}
    {error && <p className="nexus-warning" role="alert">{error}</p>}
  </section>
}
