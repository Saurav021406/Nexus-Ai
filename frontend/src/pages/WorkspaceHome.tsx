import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import { labels, locales, type Locale } from '../lib/locale'

export const sampleQuestions: Record<Locale, string> = {
  en: 'Compare September and October revenue. Which region and sales channel contributed most to the change?',
  hi: 'सितंबर और अक्टूबर के राजस्व की तुलना करें। किस क्षेत्र और बिक्री चैनल का बदलाव में सबसे ज़्यादा योगदान था?',
  es: 'Compara los ingresos de septiembre y octubre. ¿Qué región y canal de ventas contribuyeron más al cambio?',
}

const copy = {
  en: {
    title: 'Start an analysis', intro: 'Import a file to ask questions, build charts, and create a report.',
    sample: 'Try sample data', sampleTitle: 'Why did sales drop?',
    sampleIntro: 'Explore two months of fictional sales. See how revenue changed across regions and sales channels.',
    resume: 'Continue with', recent: 'Recent datasets', reports: 'Saved reports', all: 'View history',
    noDatasets: 'Your imported datasets will appear here.', noReports: 'Reports will appear here once you generate them.',
    open: 'Open', opening: 'Opening…', retry: 'Retry', loading: 'Loading…', version: 'Version',
    pending: 'Pending review', approved: 'Approved', rejected: 'Rejected',
  },
  hi: {
    title: 'विश्लेषण शुरू करें', intro: 'सवाल पूछने, चार्ट बनाने और रिपोर्ट तैयार करने के लिए फ़ाइल इम्पोर्ट करें।',
    sample: 'नमूना डेटा आज़माएँ', sampleTitle: 'बिक्री क्यों घटी?',
    sampleIntro: 'दो महीनों की काल्पनिक बिक्री देखें। जानें कि क्षेत्रों और बिक्री चैनलों में राजस्व कैसे बदला।',
    resume: 'इस डेटा पर जारी रखें', recent: 'हाल के डेटासेट', reports: 'सेव की गई रिपोर्ट', all: 'इतिहास देखें',
    noDatasets: 'इम्पोर्ट किए गए डेटासेट यहाँ दिखेंगे।', noReports: 'रिपोर्ट बनाने के बाद वे यहाँ दिखेंगी।',
    open: 'खोलें', opening: 'खोल रहे हैं…', retry: 'फिर कोशिश करें', loading: 'लोड हो रहा है…', version: 'संस्करण',
    pending: 'समीक्षा बाकी है', approved: 'स्वीकृत', rejected: 'अस्वीकृत',
  },
  es: {
    title: 'Empieza un análisis', intro: 'Importa un archivo para hacer preguntas, crear gráficos y generar un informe.',
    sample: 'Probar datos de ejemplo', sampleTitle: '¿Por qué cayeron las ventas?',
    sampleIntro: 'Explora dos meses de ventas ficticias y descubre cómo variaron los ingresos por región y canal.',
    resume: 'Continuar con', recent: 'Datos recientes', reports: 'Informes guardados', all: 'Ver historial',
    noDatasets: 'Tus datos importados aparecerán aquí.', noReports: 'Tus informes aparecerán aquí cuando los generes.',
    open: 'Abrir', opening: 'Abriendo…', retry: 'Reintentar', loading: 'Cargando…', version: 'Versión',
    pending: 'Pendiente de revisión', approved: 'Aprobado', rejected: 'Rechazado',
  },
}

export interface RecentReport {
  id: string
  dataset_id: string
  filename: string | null
  version_number: number
  approval_status: 'pending' | 'approved' | 'rejected'
  created_at: string
}

interface Props {
  locale: Locale
  canEdit: boolean
  activeDataset: { dataset_id: string; filename: string } | null
  datasets: { id: string; filename: string; created_at: string }[]
  datasetsLoading: boolean
  datasetsError: string | null
  opening: string | null
  actionError: string
  onImport: () => void
  onHistory: () => void
  onRefreshDatasets: () => void
  onOpen: (id: string, report?: RecentReport) => void
}

export default function WorkspaceHome({
  locale, canEdit, activeDataset, datasets, datasetsLoading, datasetsError, opening, actionError,
  onImport, onHistory, onRefreshDatasets, onOpen,
}: Props) {
  const t = copy[locale]
  const [reports, setReports] = useState<RecentReport[]>([])
  const [reportsLoading, setReportsLoading] = useState(canEdit)
  const [reportsError, setReportsError] = useState('')
  const [reload, setReload] = useState(0)
  const recent = activeDataset ? { id: activeDataset.dataset_id, filename: activeDataset.filename } : datasets[0]
  const formatDate = new Intl.DateTimeFormat(locales[locale].speech, { month: 'short', day: 'numeric', year: 'numeric' })

  useEffect(() => {
    if (!canEdit) return
    const controller = new AbortController()
    async function loadReports() {
      setReportsLoading(true)
      setReportsError('')
      try {
        setReports(await apiFetch('/report/recent', { signal: controller.signal }))
      } catch (error) {
        if (!controller.signal.aborted) setReportsError((error as Error).message)
      } finally {
        if (!controller.signal.aborted) setReportsLoading(false)
      }
    }
    loadReports()
    return () => controller.abort()
  }, [canEdit, reload])

  return <div className="nexus-home">
    <div className="nexus-home-start">
      <section className="nexus-home-card nexus-home-hero">
        <h2>{t.title}</h2>
        <p>{canEdit ? t.intro : labels[locale].readOnly}</p>
        <div className="nexus-home-actions">
          {canEdit
            ? <button type="button" className="nexus-primary" disabled={!!opening} onClick={onImport}>{labels[locale].upload}</button>
            : <button type="button" className="nexus-primary" onClick={onHistory}>{labels[locale].history}</button>}
          {recent && <button type="button" className="nexus-utility nexus-home-resume"
            disabled={!!opening} onClick={() => onOpen(recent.id)}>
            {opening === recent.id ? t.opening : t.resume} <strong>{recent.filename}</strong>
          </button>}
        </div>
      </section>

      {canEdit && <section className="nexus-home-card nexus-home-sample">
        <h2>{t.sampleTitle}</h2>
        <p>{t.sampleIntro}</p>
        <button type="button" className="nexus-utility" disabled={!!opening} onClick={() => onOpen('sample')}>
          {opening === 'sample' ? t.opening : t.sample}
        </button>
      </section>}
    </div>

    {actionError && <p className="nexus-warning" role="alert">{actionError}</p>}

    <div className="nexus-home-recent">
      <section className="nexus-home-card">
        <div className="nexus-home-heading">
          <h2>{t.recent}</h2>
          <button type="button" className="nexus-utility" onClick={onHistory}>{t.all}</button>
        </div>
        {datasetsError && <div>
          <p className="nexus-warning" role="alert">{datasetsError}</p>
          <button type="button" className="nexus-utility" onClick={onRefreshDatasets}>{t.retry}</button>
        </div>}
        {datasetsLoading && !datasets.length && <p role="status">{t.loading}</p>}
        {!datasetsLoading && !datasetsError && !datasets.length && <p>{t.noDatasets}</p>}
        {datasets.length > 0 && <ul className="nexus-home-list">
          {datasets.slice(0, 4).map((dataset) => <li key={dataset.id}>
            <div>
              <strong>{dataset.filename}</strong>
              <time dateTime={dataset.created_at}>{formatDate.format(new Date(dataset.created_at))}</time>
            </div>
            <button type="button" className="nexus-utility" disabled={!!opening}
              aria-label={`${t.open} ${dataset.filename}`} onClick={() => onOpen(dataset.id)}>
              {opening === dataset.id ? t.opening : t.open}
            </button>
          </li>)}
        </ul>}
      </section>

      {canEdit && <section className="nexus-home-card">
        <div className="nexus-home-heading"><h2>{t.reports}</h2></div>
        {reportsError && <div>
          <p className="nexus-warning" role="alert">{reportsError}</p>
          <button type="button" className="nexus-utility" onClick={() => setReload((value) => value + 1)}>{t.retry}</button>
        </div>}
        {reportsLoading && !reports.length && <p role="status">{t.loading}</p>}
        {!reportsLoading && !reportsError && !reports.length && <p>{t.noReports}</p>}
        {reports.length > 0 && <ul className="nexus-home-list">
          {reports.map((report) => <li key={report.id}>
            <div>
              <strong>{report.filename || labels[locale].analysis}</strong>
              <span>{t.version} {report.version_number} · {t[report.approval_status]}</span>
            </div>
            <button type="button" className="nexus-utility" disabled={!!opening}
              aria-label={`${t.open} ${report.filename || labels[locale].analysis}, ${t.version} ${report.version_number}`}
              onClick={() => onOpen(report.dataset_id, report)}>
              {opening === report.id ? t.opening : t.open}
            </button>
          </li>)}
        </ul>}
      </section>}
    </div>
  </div>
}
