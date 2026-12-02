import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import { labels, type Locale } from '../lib/locale'
import { supabase } from '../lib/supabaseClient'
import type { AnalysisResult } from './UploadDataset'

const accepted = '.csv,.xlsx,.xls,.pdf,.docx,.json,.zip,.png,.jpg,.jpeg,.webp'
const directUploadThreshold = 4_000_000

export default function ImportSource({ locale, onImport }: {
  locale: Locale; onImport: (result: AnalysisResult) => void
}) {
  const t = labels[locale]
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [sourcesError, setSourcesError] = useState('')
  const [sources, setSources] = useState<string[] | null>(null)
  const [source, setSource] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    apiFetch('/connectors/database/sources', { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setSources(data.sources) })
      .catch((err: Error) => { if (!controller.signal.aborted) setSourcesError(err.message) })
    return () => { controller.abort(); pending.current?.abort() }
  }, [])

  async function importData(request: (signal: AbortSignal) => Promise<AnalysisResult>) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setError('')
    setBusy(true)
    try {
      const result = await request(controller.signal)
      if (!controller.signal.aborted) onImport(result)
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  function sendFile(file?: File) {
    if (!file) return
    void importData(async (signal) => {
      if (file.size <= directUploadThreshold) {
        const body = new FormData()
        body.append('file', file)
        return apiFetch('/datasets/upload', { method: 'POST', body, signal })
      }
      const metadata = { filename: file.name, size_bytes: file.size }
      const { upload_id, path, token } = await apiFetch('/datasets/upload/signed', {
        method: 'POST', body: JSON.stringify(metadata), signal,
      })
      signal.throwIfAborted()
      const { error } = await supabase.storage.from('datasets').uploadToSignedUrl(path, token, file)
      if (error) throw new Error(error.message)
      return apiFetch('/datasets/upload/complete', {
        method: 'POST', body: JSON.stringify({ ...metadata, upload_id }), signal,
      })
    })
  }

  return (
    <div className="nexus-import">
      <div className={`nexus-dropzone${dragging ? ' nexus-dropzone--active' : ''}`}
        onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true) }}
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
          sendFile(event.dataTransfer.files[0])
        }}
      >
        <div className="nexus-import-icon" aria-hidden="true">＋</div>
        <div>
          <p className="nexus-drop-heading">{t.drop}</p>
          <p className="nexus-muted">{t.formats}</p>
        </div>
        <button type="button" className="nexus-primary" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? t.importing : t.browse}
        </button>
        <input ref={input} hidden type="file" accept={accepted} onChange={(event) => {
          sendFile(event.target.files?.[0])
          event.target.value = ''
        }} />
      </div>
      <form className="nexus-source" onSubmit={(event) => {
        event.preventDefault()
        if (source) void importData((signal) => apiFetch('/connectors/database/import', {
          method: 'POST', body: JSON.stringify({ source }), signal,
        }))
      }}>
        <div>
          <h2>{t.importDb}</h2>
          {sources?.length === 0 && <p className="nexus-muted">{t.noSources}</p>}
          {!sources && !sourcesError && <p className="nexus-muted" role="status">{t.load}</p>}
          {sourcesError && <p className="nexus-muted" role="alert">{sourcesError}</p>}
        </div>
        {!!sources?.length && <div className="nexus-source-fields">
          <select aria-label={t.dbSource} value={source} required disabled={busy} onChange={(event) => setSource(event.target.value)}>
            <option value="">{t.dbSource}</option>
            {sources.map((item) => <option key={item}>{item}</option>)}
          </select>
          <button type="submit" className="nexus-utility" disabled={busy || !source}>{t.snapshot}</button>
        </div>}
      </form>
      {busy && <p role="status" className="nexus-muted">{t.importing}</p>}
      {error && <p className="nexus-warning" role="alert">{error}</p>}
    </div>
  )
}
