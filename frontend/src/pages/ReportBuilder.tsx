import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import type { WorkspaceFigure } from './WorkspacePlot'
import type { ReportContent } from './UploadDataset'

export type ReportItem = { id: string; heading: string; body: string; figure?: WorkspaceFigure }
export type ReportDraft = { title: string; items: ReportItem[] }

export const emptyReportDraft: ReportDraft = { title: '', items: [] }
export const maxReportItems = 12

export default function ReportBuilder({ datasetId, draft, onChange, onSave }: {
  datasetId: string
  draft: ReportDraft
  onChange: (draft: ReportDraft) => void
  onSave: (report: ReportContent) => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  function updateItem(id: string, update: Partial<ReportItem>) {
    onChange({ ...draft, items: draft.items.map((item) => item.id === id ? { ...item, ...update } : item) })
  }

  function moveItem(index: number, direction: -1 | 1) {
    const items = [...draft.items]
    const [item] = items.splice(index, 1)
    items.splice(index + direction, 0, item)
    onChange({ ...draft, items })
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setSaving(true)
    setError('')
    try {
      const renderChart = draft.items.some((item) => item.figure)
        ? (await import('./WorkspacePlot')).renderChartImage : undefined
      const sections = []
      for (const item of draft.items) {
        sections.push({
          heading: item.heading.trim(), body: item.body.trim(),
          image_base64: item.figure && renderChart ? await renderChart(item.figure) : undefined,
        })
        controller.signal.throwIfAborted()
      }
      const report = await apiFetch('/report/composed', {
        method: 'POST', body: JSON.stringify({ dataset_id: datasetId, title: draft.title.trim(), sections }), signal: controller.signal,
      })
      if (!controller.signal.aborted) onSave(report)
    } catch (caught) {
      if (!controller.signal.aborted) setError((caught as Error).message)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  const ready = draft.title.trim() && draft.items.length && draft.items.every((item) =>
    item.heading.trim() && (item.body.trim() || item.figure),
  )

  return <form className="nexus-tool" onSubmit={submit}>
    <p className="nexus-page-note">Add findings from Ask your data and charts from Visualize, or write a note here. Arrange them before saving a draft for approval.</p>
    <label className="grid gap-2">Report title
      <input className="nexus-field" required maxLength={120} disabled={saving} value={draft.title}
        onChange={(event) => onChange({ ...draft, title: event.target.value })} />
    </label>
    <ol className="grid gap-3">
      {draft.items.map((item, index) => <li key={item.id} className="nexus-tool__form grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>{item.figure ? 'Chart' : 'Finding'} {index + 1}</strong>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="nexus-utility" disabled={saving || index === 0} onClick={() => moveItem(index, -1)}>Move up</button>
            <button type="button" className="nexus-utility" disabled={saving || index === draft.items.length - 1} onClick={() => moveItem(index, 1)}>Move down</button>
            <button type="button" className="nexus-utility" disabled={saving}
              onClick={() => onChange({ ...draft, items: draft.items.filter((entry) => entry.id !== item.id) })}>Remove</button>
          </div>
        </div>
        <label className="grid gap-2">Heading
          <input className="nexus-field" required maxLength={160} value={item.heading} disabled={saving}
            onChange={(event) => updateItem(item.id, { heading: event.target.value })} />
        </label>
        <label className="grid gap-2">{item.figure ? 'Chart notes' : 'Finding'}
          <textarea className="nexus-field" rows={3} required={!item.figure} maxLength={3000} value={item.body} disabled={saving}
            onChange={(event) => updateItem(item.id, { body: event.target.value })} />
        </label>
      </li>)}
    </ol>
    {error && <p className="nexus-warning" role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className="nexus-utility" disabled={saving || draft.items.length >= maxReportItems}
        onClick={() => onChange({ ...draft, items: [...draft.items, { id: crypto.randomUUID(), heading: '', body: '' }] })}>Add note</button>
      <button type="submit" className="nexus-primary" disabled={saving || !ready}>
        {saving ? 'Preparing draft…' : error ? 'Retry saving draft' : 'Save report draft'}
      </button>
    </div>
  </form>
}
