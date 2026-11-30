import { useEffect, useRef, useState } from 'react'
import { apiRequest } from '../lib/api'
import { labels, type Locale } from '../lib/locale'

export default function Presentations({ locale }: { locale: Locale }) {
  const t = labels[locale]
  const [topic, setTopic] = useState('')
  const [notes, setNotes] = useState('')
  const [count, setCount] = useState(5)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  async function generate(event: React.FormEvent) {
    event.preventDefault()
    if (request.current || !topic.trim() || !notes.trim()) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    try {
      const response = await apiRequest('/presentations/generate', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({ topic: topic.trim(), notes: notes.trim(), slide_count: count, language: locale }),
      })
      const blob = await response.blob()
      if (controller.signal.aborted) return
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${topic.trim().replace(/[<>:"/\\|?*]/g, '_')}.pptx`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <div className="nexus-tool">
    <p className="nexus-muted">{t.deckHelp}</p>
    <form className="nexus-tool__form grid gap-4" onSubmit={generate}>
      <label className="grid gap-2">{t.deckTopic}
        <input className="nexus-field" required maxLength={120} value={topic} disabled={busy} onChange={(event) => setTopic(event.target.value)} />
      </label>
      <label className="grid gap-2">{t.deckNotes}
        <textarea className="nexus-field" required maxLength={8000} rows={7} value={notes} disabled={busy} onChange={(event) => setNotes(event.target.value)} />
      </label>
      <label className="flex flex-wrap items-center gap-3">{t.slideCount}
        <select value={count} disabled={busy} onChange={(event) => setCount(Number(event.target.value))}>
          {Array.from({ length: 8 }, (_, index) => index + 3).map((value) => <option key={value}>{value}</option>)}
        </select>
      </label>
      <button className="nexus-primary justify-self-start" disabled={busy || !topic.trim() || !notes.trim()} type="submit">
        {busy ? t.generatingDeck : t.generateDeck}
      </button>
      {error && <p className="nexus-warning" role="alert">{error}</p>}
    </form>
  </div>
}
