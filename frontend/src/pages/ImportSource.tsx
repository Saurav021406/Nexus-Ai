import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import { labels, type Locale } from '../lib/locale'
import { supabase } from '../lib/supabaseClient'
import type { AnalysisResult } from './UploadDataset'
import { dateFormats, type DateMapping } from './DatasetReadiness'
import DataPreviewTable from './DataPreviewTable'

const accepted = '.csv,.xlsx,.xls,.pdf,.docx,.json,.zip,.png,.jpg,.jpeg,.webp'
const directUploadThreshold = 4_000_000
const reviewable = /\.(csv|xlsx?|json)$/i
type Options = { sheet?: string; numeric_columns: string[]; date?: Pick<DateMapping, 'column' | 'format'> }
type Preview = {
  sheets: string[]; sheet: string | null; columns: { name: string; dtype: string }[]
  column_count: number; rows: string[][]; date_mapping: DateMapping | null
}
type Intent = { upload_id: string; filename: string; size_bytes: number }

export default function ImportSource({ locale, onImport, versionOf, onCancelVersion }: {
  locale: Locale
  onImport: (result: AnalysisResult) => void
  versionOf?: { id: string; filename: string } | null
  onCancelVersion?: () => void
}) {
  const t = labels[locale]
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [sourcesError, setSourcesError] = useState('')
  const [sources, setSources] = useState<string[] | null>(null)
  const [source, setSource] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [review, setReview] = useState<Preview | null>(null)
  const [options, setOptions] = useState<Options>({ numeric_columns: [] })
  const [reviewed, setReviewed] = useState('')
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewMs, setReviewMs] = useState<number | null>(null)
  const signedTransferMs = useRef<number | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const intent = useRef<{ file: File; value: Intent } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    apiFetch('/connectors/database/sources', { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setSources(data.sources) })
      .catch((err: Error) => { if (!controller.signal.aborted) setSourcesError(err.message) })
    return () => { controller.abort(); pending.current?.abort() }
  }, [])

  async function importData(request: (signal: AbortSignal) => Promise<AnalysisResult>, fileImport = true) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setError('')
    setBusy(true)
    const started = performance.now()
    try {
      const result = await request(controller.signal)
      if (!controller.signal.aborted) onImport({
        ...result,
        import_timings: {
          ...result.import_timings, request_ms: Math.round(performance.now() - started),
          preview_ms: fileImport ? reviewMs ?? undefined : undefined,
          transfer_ms: fileImport ? signedTransferMs.current ?? undefined : undefined,
        },
      })
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  async function transfer(file: File, choices: Options | undefined, preview: boolean, signal: AbortSignal) {
    if (file.size <= directUploadThreshold) {
      const body = new FormData()
      body.append('file', file)
      if (choices) body.append('options', JSON.stringify(choices))
      if (!preview && versionOf) body.append('version_of', versionOf.id)
      return apiFetch(preview ? '/datasets/upload/review' : '/datasets/upload', { method: 'POST', body, signal })
    }
    let value = intent.current?.file === file ? intent.current.value : null
    if (!value) {
      const metadata = { filename: file.name, size_bytes: file.size }
      const { upload_id, path, token } = await apiFetch('/datasets/upload/signed', {
        method: 'POST', body: JSON.stringify(metadata), signal,
      })
      signal.throwIfAborted()
      const started = performance.now()
      const { error } = await supabase.storage.from('datasets').uploadToSignedUrl(path, token, file)
      if (error) throw new Error(error.message)
      signedTransferMs.current = Math.round(performance.now() - started)
      signal.throwIfAborted()
      value = { ...metadata, upload_id }
      intent.current = { file, value }
    }
    try {
      return await apiFetch(preview ? '/datasets/upload/review-signed' : '/datasets/upload/complete', {
        method: 'POST', body: JSON.stringify({ ...value, options: choices, version_of: preview ? undefined : versionOf?.id }), signal,
      })
    } catch (error) {
      if ((error as Error).message.includes('uploaded file was not found')) intent.current = null
      throw error
    }
  }

  async function previewFile(file: File, choices: Options) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setReviewBusy(true)
    setError('')
    const started = performance.now()
    try {
      const response: Preview = await transfer(file, choices, true, controller.signal)
      if (controller.signal.aborted) return
      // Let the server keep the original upload when the default worksheet is selected.
      setReviewed(JSON.stringify(choices))
      setReview(response)
      setReviewMs(Math.round(performance.now() - started))
    } catch (error) {
      if (!controller.signal.aborted) setError((error as Error).message)
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setReviewBusy(false)
    }
  }

  function chooseFile(next?: File) {
    if (!next || pending.current) return
    if (versionOf && !/\.(csv|xlsx?|json|zip)$/i.test(next.name)) {
      setError('Choose a CSV, Excel, JSON, or ZIP containing tabular files for this version.')
      return
    }
    setFile(next)
    setReview(null)
    setReviewed('')
    setError('')
    setReviewMs(null)
    signedTransferMs.current = null
    intent.current = null
    const choices = { numeric_columns: [] }
    setOptions(choices)
    if (reviewable.test(next.name)) void previewFile(next, choices)
  }

  const busyAny = busy || reviewBusy
  const reviewedCurrent = JSON.stringify(options) === reviewed
  const needsReview = file && reviewable.test(file.name)

  return (
    <div className="nexus-import">
      {versionOf && <div className="nexus-source">
        <div><h2>Import a new version</h2><p className="nexus-muted break-words">{versionOf.filename}</p></div>
        <button type="button" className="nexus-utility" onClick={onCancelVersion} disabled={busyAny}>Cancel version import</button>
      </div>}
      <div className={`nexus-dropzone${dragging ? ' nexus-dropzone--active' : ''}`}
        onDragOver={(event) => { event.preventDefault(); if (!busyAny) setDragging(true) }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          if (event.dataTransfer.files.length !== 1) {
            setError('Choose one file, or place multiple files in a ZIP.')
            return
          }
          chooseFile(event.dataTransfer.files[0])
        }}
      >
        <div className="nexus-import-icon" aria-hidden="true">＋</div>
        <div>
          <p className="nexus-drop-heading">{t.drop}</p>
          <p className="nexus-muted">{t.formats}</p>
        </div>
        <button type="button" className="nexus-primary" disabled={busyAny} onClick={() => input.current?.click()}>
          {reviewBusy ? 'Reading preview…' : busy ? t.importing : t.browse}
        </button>
        <input ref={input} hidden type="file" accept={versionOf ? '.csv,.xlsx,.xls,.json,.zip' : accepted} onChange={(event) => {
          chooseFile(event.target.files?.[0])
          event.target.value = ''
        }} />
      </div>
      {file && <section className="nexus-tool__form nexus-import-review" aria-label="Review import">
        <div><h2>Review import</h2><p className="nexus-muted break-words">{file.name}</p></div>
        {reviewMs !== null && <p className="nexus-muted">Preview ready in {(reviewMs / 1000).toFixed(2)} seconds.</p>}
        {review && <>
          {review.sheets.length > 0 && <label>Worksheet
            <select value={options.sheet ?? review.sheet ?? ''} disabled={busyAny}
              onChange={(event) => {
                const sheet = event.target.value
                const choices = { sheet: sheet === review.sheets[0] ? undefined : sheet, numeric_columns: [] }
                setOptions(choices)
                void previewFile(file, choices)
              }}>
              {review.sheets.map((sheet) => <option key={sheet}>{sheet}</option>)}
            </select>
          </label>}
          <DataPreviewTable key={review.sheet ?? file.name} label="Import preview"
            columns={review.columns.map(({ name, dtype }) => `${name} (${dtype})`)} rows={review.rows} />
          {review.column_count > review.columns.length && <p className="nexus-muted">Showing the first {review.columns.length} columns.</p>}
          {review.columns.length > 0 && <details className="nexus-preview-columns">
            <summary>Adjust column types</summary>
            <div>
              <fieldset>
                <legend>Read as numbers</legend>
                {review.columns.map(({ name }) => <label key={name}>
                  <input type="checkbox" checked={options.numeric_columns.includes(name)} disabled={busyAny || options.date?.column === name}
                    onChange={(event) => setOptions({
                      ...options, numeric_columns: event.target.checked ? [...options.numeric_columns, name] : options.numeric_columns.filter((col) => col !== name),
                    })} /> {name}
                </label>)}
              </fieldset>
              <label>Date column
                <select value={options.date?.column ?? ''} disabled={busyAny} onChange={(event) => setOptions({
                  ...options, date: event.target.value ? { column: event.target.value, format: options.date?.format ?? '%Y-%m-%d' } : undefined,
                })}>
                  <option value="">Use detected dates</option>
                  {review.columns.filter(({ name, dtype }) => dtype === 'text' && !options.numeric_columns.includes(name))
                    .map(({ name }) => <option key={name}>{name}</option>)}
                </select>
              </label>
              {options.date && <label>Date format
                <select value={options.date.format} disabled={busyAny} onChange={(event) => setOptions({
                  ...options, date: { column: options.date!.column, format: event.target.value as DateMapping['format'] },
                })}>
                  {dateFormats.map(({ value, label }) => <option value={value} key={value}>{label}</option>)}
                </select>
              </label>}
            </div>
          </details>}
          {review.date_mapping && reviewedCurrent && <p className="nexus-muted">
            {review.date_mapping.parsed_rows} of {review.date_mapping.nonblank_rows} nonblank dates matched in the preview.
          </p>}
        </>}
        {error && <p role="alert" className="nexus-warning">{error}</p>}
        <div className="flex flex-wrap gap-2">
          {needsReview && (!reviewedCurrent || !review) && <button type="button" className="nexus-utility" disabled={busyAny}
            onClick={() => void previewFile(file, options)}>{error ? 'Retry preview' : 'Update preview'}</button>}
          <button type="button" className="nexus-primary" disabled={busyAny || !!needsReview && (!reviewedCurrent || !review?.rows.length)}
            onClick={() => void importData((signal) => transfer(file, needsReview ? options : undefined, false, signal))}>
            {busy ? t.importing : error && reviewedCurrent ? 'Retry import' : 'Confirm import'}
          </button>
        </div>
      </section>}
      {!versionOf && <form className="nexus-source" onSubmit={(event) => {
        event.preventDefault()
        if (source) {
          setFile(null)
          signedTransferMs.current = null
          void importData((signal) => apiFetch('/connectors/database/import', {
            method: 'POST', body: JSON.stringify({ source }), signal,
          }), false)
        }
      }}>
        <div>
          <h2>{t.importDb}</h2>
          {sources?.length === 0 && <p className="nexus-muted">{t.noSources}</p>}
          {!sources && !sourcesError && <p className="nexus-muted" role="status">{t.load}</p>}
          {sourcesError && <p className="nexus-muted" role="alert">{sourcesError}</p>}
        </div>
        {!!sources?.length && <div className="nexus-source-fields">
          <select aria-label={t.dbSource} value={source} required disabled={busyAny} onChange={(event) => setSource(event.target.value)}>
            <option value="">{t.dbSource}</option>
            {sources.map((item) => <option key={item}>{item}</option>)}
          </select>
          <button type="submit" className="nexus-utility" disabled={busyAny || !source}>{t.snapshot}</button>
        </div>}
      </form>}
      {busy && <p role="status" className="nexus-muted">{t.importing}</p>}
      {!file && error && <p className="nexus-warning" role="alert">{error}</p>}
    </div>
  )
}
