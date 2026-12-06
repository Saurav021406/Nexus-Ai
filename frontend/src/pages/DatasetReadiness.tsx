import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import { labels, type Locale } from '../lib/locale'
import type { AnalysisResult, WorkspaceTab } from './UploadDataset'

export const dateFormats = [
  { value: '%Y-%m-%d', label: 'YYYY-MM-DD' },
  { value: '%d/%m/%Y', label: 'DD/MM/YYYY' },
  { value: '%m/%d/%Y', label: 'MM/DD/YYYY' },
  { value: '%Y/%m/%d', label: 'YYYY/MM/DD' },
  { value: '%d-%m-%Y', label: 'DD-MM-YYYY' },
  { value: '%m-%d-%Y', label: 'MM-DD-YYYY' },
] as const

export type DateMapping = {
  column: string
  format: typeof dateFormats[number]['value']
  nonblank_rows: number
  parsed_rows: number
  distinct_dates: number
  first_date: string | null
  last_date: string | null
}

interface Tool {
  title: string
  ready: boolean
  detail: string
  open: () => void
}

function ReadinessList({ tools }: { tools: Tool[] }) {
  return <ul className="grid gap-2" aria-label="Dataset tool readiness">
    {tools.map((tool) => (
      <li key={tool.title} className="nexus-surface flex flex-wrap items-center justify-between gap-2 p-3">
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-x-2">
            <h4 className="text-sm font-semibold">{tool.title}</h4>
            <span className={`text-xs ${tool.ready ? 'text-emerald-300' : 'text-amber-300'}`}>
              {tool.ready ? 'Ready to open' : 'Needs setup'}
            </span>
          </div>
          <p className="nexus-muted mt-1">{tool.detail}</p>
        </div>
        {tool.ready && <button type="button" className="nexus-utility" aria-label={`Open ${tool.title}`}
          onClick={tool.open}>Open</button>}
      </li>
    ))}
  </ul>
}

function DateColumnForm({ dataset, onSaved }: {
  dataset: AnalysisResult; onSaved: (mapping: DateMapping | null) => void
}) {
  const saved = dataset.date_mapping
  const eligible = (dataset.columns ?? []).filter((column) => column.dtype === 'text' && column.unique_count >= 2)
  const [column, setColumn] = useState(saved?.column ?? '')
  const [format, setFormat] = useState<DateMapping['format']>(saved?.format ?? '%Y-%m-%d')
  const [preview, setPreview] = useState<DateMapping | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const request = useRef<AbortController | null>(null)
  const path = `/datasets/${encodeURIComponent(dataset.dataset_id)}/date-column`

  useEffect(() => () => request.current?.abort(), [])

  function clearPreview() {
    setPreview(null)
    setError('')
    setNotice('')
  }

  async function submit(action: 'preview' | 'save' | 'clear') {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setError('')
    setNotice('')
    setPending(true)
    const mapping = { column, format }

    try {
      if (action === 'preview') {
        setPreview(null)
        const result = await apiFetch(`${path}/preview`, {
          method: 'POST', body: JSON.stringify(mapping), signal: controller.signal,
        })
        if (!controller.signal.aborted) setPreview(result)
      } else {
        const result = await apiFetch(path, {
          method: 'PUT', body: JSON.stringify({ mapping: action === 'clear' ? null : mapping }),
          signal: controller.signal,
        })
        if (!controller.signal.aborted) {
          onSaved(result.date_mapping)
          setPreview(null)
          setNotice(action === 'clear' ? 'Saved date setting removed.' : 'Date column saved.')
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setPending(false)
    }
  }

  if (eligible.length === 0 && !saved) return null

  return <details className="nexus-surface p-3">
    <summary className="cursor-pointer text-sm font-semibold">
      {saved ? `Date column: ${saved.column}` : 'Set a date column'}
    </summary>
    <form className="mt-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); if (column) void submit('preview') }}>
      <p className="nexus-muted">If your dates are stored as text, select the format used in the file. Saving this setting keeps the source values intact.</p>
      {saved && <p className="nexus-muted">
        Using <strong>{saved.column}</strong> for date comparison and forecasting.
        {' '}{saved.parsed_rows} of {saved.nonblank_rows} nonblank values match {dateFormats.find((item) => item.value === saved.format)?.label}.
      </p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-sm">Text column
          <select required value={column} disabled={pending}
            onChange={(event) => { setColumn(event.target.value); clearPreview() }}>
            <option value="">Choose a column</option>
            {eligible.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1.5 text-sm">Date format
          <select value={format} disabled={pending}
            onChange={(event) => { setFormat(event.target.value as DateMapping['format']); clearPreview() }}>
            {dateFormats.map((item) => <option value={item.value} key={item.value}>{item.label}</option>)}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="nexus-utility" disabled={!column || pending}>Check dates</button>
        {preview && preview.distinct_dates >= 2 && <button type="button" className="nexus-primary" disabled={pending}
          onClick={() => void submit('save')}>Use this date column</button>}
        {saved && <button type="button" className="nexus-utility" disabled={pending}
          onClick={() => void submit('clear')}>Clear saved setting</button>}
      </div>
      {preview && <p className="nexus-muted" role="status">
        {preview.parsed_rows} of {preview.nonblank_rows} nonblank values matched.{' '}
        {preview.distinct_dates < 2
          ? 'Choose a column and format with at least two different dates.'
          : `Dates range from ${preview.first_date} to ${preview.last_date}. Blank and invalid dates are skipped by date-based tools.`}
      </p>}
      {pending && <p className="nexus-muted" role="status">Working…</p>}
      {notice && <p className="nexus-muted" role="status">{notice}</p>}
      {error && <p className="nexus-warning" role="alert">{error}</p>}
    </form>
  </details>
}

export default function DatasetReadiness({ dataset, locale, canEdit, onOpen, onCompare, onDateMapping }: {
  dataset: AnalysisResult
  locale: Locale
  canEdit: boolean
  onOpen: (tab: WorkspaceTab) => void
  onCompare: (mode: 'dates' | 'groups') => void
  onDateMapping: (mapping: DateMapping | null) => void
}) {
  const t = labels[locale]
  const columns = dataset.columns ?? []
  const rows = dataset.row_count ?? 0
  const mapping = dataset.date_mapping
  const nativeDate = columns.find((column) => column.dtype === 'datetime' && column.unique_count >= 2)
  const date = mapping?.column ?? nativeDate?.name
  const dateRows = mapping?.parsed_rows ?? (nativeDate ? rows - nativeDate.missing_count : 0)
  const numericRows = Math.max(0, ...columns.filter((column) => column.dtype === 'numeric')
    .map((column) => rows - column.missing_count))
  const groups = columns.filter((column) => column.unique_count >= 2 && column.unique_count <= 100)
  const examples = groups.filter((column) => /^(Version|Run)$/i.test(column.name))
  const groupNames = (examples.length ? examples : groups).slice(0, 2).map((column) => column.name).join(' or ')
  const dateCanCompare = dateRows >= 10 && numericRows >= 10
  const forecastReady = numericRows >= 5 && (!mapping || dateRows >= 5)

  const tools: Tool[] = dataset.kind === 'document' ? [{
    title: t.chat,
    ready: (dataset.chunks_ingested ?? 1) > 0 && (dataset.word_count ?? 1) > 0,
    detail: dataset.chunks_ingested === 0
      ? 'This document has no indexed excerpts yet. Document answers need indexed text.'
      : 'Ask questions about the indexed text in this document.',
    open: () => onOpen('chat'),
  }] : [
    {
      title: 'Compare runs or versions', ready: groups.length > 0,
      detail: groupNames ? `Try grouping by ${groupNames}.` : 'Needs a column with 2–100 distinct values.',
      open: () => onCompare('groups'),
    },
    {
      title: 'Compare date periods', ready: dateCanCompare,
      detail: dateCanCompare ? `Compare a numeric metric across two periods using ${date}.`
        : numericRows < 10 ? 'Needs a numeric metric with at least 10 usable values.'
        : date ? `${date} has fewer than 10 usable dates.`
        : canEdit ? 'Needs a date column. If your file has dates stored as text, assign the format below.'
        : 'Needs a date column. An analyst or admin can assign the format for dates stored as text.',
      open: () => onCompare('dates'),
    },
    {
      title: t.forecast, ready: forecastReady,
      detail: numericRows < 5 ? 'Needs at least 5 values in a numeric column.'
        : !forecastReady ? 'The saved date column needs at least 5 valid dates.'
        : mapping ? `Uses ${mapping.column} to order the numeric series.`
        : 'Uses detected dates when available, or the order of rows in the file.',
      open: () => onOpen('forecast'),
    },
    {
      title: t.visualize, ready: rows > 0 && columns.length > 0,
      detail: 'Create charts using columns in this dataset.',
      open: () => onOpen('visualize'),
    },
    {
      title: t.chat, ready: rows > 0,
      detail: 'Ask questions about the dataset’s statistics.',
      open: () => onOpen('chat'),
    },
  ]

  return <section aria-labelledby="dataset-readiness" className="space-y-3">
    <h3 id="dataset-readiness" className="text-lg font-semibold">What can I do with this dataset?</h3>
    <ReadinessList tools={tools} />
    {canEdit && dataset.kind !== 'document' && <DateColumnForm dataset={dataset} onSaved={onDateMapping} />}
  </section>
}
