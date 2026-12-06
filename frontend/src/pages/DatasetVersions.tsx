import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import DataPreviewTable from './DataPreviewTable'

type Version = { id: string; filename: string; created_at: string; parent_version_id: string | null }
type Difference = {
  previous_rows: number; current_rows: number; rows_added: number | null; rows_removed: number | null
  shared_columns: number; columns_added: string[]; columns_removed: string[]
  metrics: { column: string; before: number; after: number; change: number }[]
}
type RowPage = { columns: string[]; rows: string[][]; more: boolean; column_count: number }
const pageSize = 25

export function DatasetRows({ datasetId }: { datasetId: string }) {
  const [offset, setOffset] = useState<number | null>(null)
  const [page, setPage] = useState<RowPage | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (offset === null) return
    const controller = new AbortController()
    setPage(null)
    setError('')
    apiFetch(`/datasets/${datasetId}/rows?offset=${offset}&limit=${pageSize}`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setPage(data) })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message) })
    return () => controller.abort()
  }, [datasetId, offset, retry])
  return <div className="grid gap-2">
    {offset === null
      ? <button type="button" className="nexus-utility justify-self-start" onClick={() => setOffset(0)}>Browse dataset rows</button>
      : <>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="nexus-utility" disabled={offset === 0 || !page} onClick={() => setOffset(offset - pageSize)}>Previous rows</button>
          <button type="button" className="nexus-utility" disabled={!page?.more} onClick={() => setOffset(offset + pageSize)}>Next rows</button>
          <button type="button" className="nexus-utility" onClick={() => { setOffset(null); setPage(null); setError('') }}>Close rows</button>
        </div>
        {page && <>
          <p className="nexus-muted">{page.rows.length ? `Rows ${offset + 1}–${offset + page.rows.length}` : 'No rows on this page.'}
            {page.column_count > page.columns.length && ` · First ${page.columns.length} columns`}</p>
          <DataPreviewTable columns={page.columns} rows={page.rows} label="Browse dataset rows" />
        </>}
        {!page && !error && <p className="nexus-muted" role="status">Loading rows…</p>}
        {error && <div><p className="nexus-warning" role="alert">{error}</p>
          <button type="button" className="nexus-utility" onClick={() => setRetry((value) => value + 1)}>Retry rows</button></div>}
      </>}
  </div>
}

export default function DatasetVersions({ datasetId, canEdit, onNewVersion, onOpenVersion }: {
  datasetId: string; canEdit: boolean; onNewVersion: () => void; onOpenVersion: (id: string) => Promise<void>
}) {
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [selected, setSelected] = useState('')
  const [difference, setDifference] = useState<Difference | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [checking, setChecking] = useState(false)
  const request = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    apiFetch(`/datasets/${datasetId}/versions`, { signal: controller.signal })
      .then((data: { versions: Version[] }) => {
        if (controller.signal.aborted) return
        setVersions(data.versions)
        setSelected(data.versions.find((version) => version.id === datasetId)?.parent_version_id ??
          data.versions.find((version) => version.id !== datasetId)?.id ?? '')
      })
      .catch((err: Error) => { if (!controller.signal.aborted) setError(err.message) })
    return () => { controller.abort(); request.current?.abort() }
  }, [datasetId, retry, request])

  async function compare() {
    if (!selected || request.current) return
    const controller = new AbortController()
    request.current = controller
    setChecking(true)
    setError('')
    setDifference(null)
    try {
      const data = await apiFetch(`/datasets/${datasetId}/compare-version/${selected}`, { signal: controller.signal })
      if (!controller.signal.aborted) setDifference(data)
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setChecking(false)
    }
  }

  async function openVersion() {
    setChecking(true)
    setError('')
    try {
      await onOpenVersion(selected)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setChecking(false)
    }
  }

  return <section className="nexus-tool__form grid gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Dataset versions</h2>
      {canEdit && <button type="button" className="nexus-utility" onClick={onNewVersion}>Import new version</button>}
    </div>
    {!versions && !error && <p className="nexus-muted" role="status">Loading versions…</p>}
    {versions?.length === 1 && <p className="nexus-muted">This is the only version. Import its next revision to compare changes.</p>}
    {!!versions && versions.length > 1 && <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-sm">Compare current dataset with
        <select value={selected} disabled={checking} onChange={(event) => { setSelected(event.target.value); setDifference(null) }}>
          {versions.filter((version) => version.id !== datasetId).map((version) => <option key={version.id} value={version.id}>
            {version.filename} · {new Date(version.created_at).toLocaleString()}
          </option>)}
        </select>
      </label>
      <button type="button" className="nexus-primary" disabled={checking || !selected}
        onClick={() => void compare()}>{checking ? 'Comparing…' : 'Compare versions'}</button>
      <button type="button" className="nexus-utility" disabled={checking || !selected}
        onClick={() => void openVersion()}>Open version</button>
    </div>}
    {error && <div>
      <p className="nexus-warning" role="alert">{error}</p>
      <button type="button" className="nexus-utility" onClick={() => versions ? void compare() : setRetry((value) => value + 1)}>Retry</button>
    </div>}
    {difference && <div className="grid gap-2">
      <p>Total rows {difference.previous_rows} → {difference.current_rows}</p>
      {difference.rows_added === null
        ? <p className="nexus-muted">Row comparison needs at least one shared column.</p>
        : <p>{difference.rows_added} added · {difference.rows_removed} removed
          <span className="nexus-muted"> · Compared on {difference.shared_columns} shared columns</span></p>}
      {difference.columns_added.length > 0 && <p>Columns added · {difference.columns_added.join(', ')}</p>}
      {difference.columns_removed.length > 0 && <p>Columns removed · {difference.columns_removed.join(', ')}</p>}
      {difference.metrics.length > 0 && <>
        <h3 className="font-semibold">Numeric totals</h3>
        <DataPreviewTable label="Version metric totals" columns={['Metric', 'Earlier version', 'Current version', 'Change']}
          rows={difference.metrics.map((metric) =>
            [metric.column, metric.before.toLocaleString(), metric.after.toLocaleString(), metric.change.toLocaleString()])} />
      </>}
    </div>}
  </section>
}
