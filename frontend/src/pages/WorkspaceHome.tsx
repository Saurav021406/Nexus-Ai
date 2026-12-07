import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/api'
import { labels, locales, type Locale } from '../lib/locale'
import WorkspaceIcon from './WorkspaceIcon'

const copy = {
  en: {
    title: 'Start an analysis', intro: 'Import a file to ask questions, build charts, and create a report.',
    resume: 'Continue analysis', lastDataset: 'Last dataset', recent: 'Recent datasets', reports: 'Saved reports',
    all: 'View datasets', viewReports: 'Open reports', workspaceLoading: 'Finding your last dataset…',
    noDatasets: 'Your imported datasets will appear here.', noReports: 'Reports will appear here once you generate them.',
    emptyDatasets: 'No datasets yet', emptyReports: 'No reports yet',
    open: 'Open', opening: 'Opening…', retry: 'Retry', loading: 'Loading…', version: 'Version',
    pending: 'Pending review', approved: 'Approved', rejected: 'Rejected',
  },
  hi: {
    title: 'विश्लेषण शुरू करें', intro: 'सवाल पूछने, चार्ट बनाने और रिपोर्ट तैयार करने के लिए फ़ाइल इम्पोर्ट करें।',
    resume: 'विश्लेषण जारी रखें', lastDataset: 'पिछला डेटासेट', recent: 'हाल के डेटासेट', reports: 'सेव की गई रिपोर्ट',
    all: 'डेटासेट देखें', viewReports: 'रिपोर्ट खोलें', workspaceLoading: 'पिछला डेटासेट खोज रहे हैं…',
    noDatasets: 'इम्पोर्ट किए गए डेटासेट यहाँ दिखेंगे।', noReports: 'रिपोर्ट बनाने के बाद वे यहाँ दिखेंगी।',
    emptyDatasets: 'अभी कोई डेटासेट नहीं है', emptyReports: 'अभी कोई रिपोर्ट नहीं है',
    open: 'खोलें', opening: 'खोल रहे हैं…', retry: 'फिर कोशिश करें', loading: 'लोड हो रहा है…', version: 'संस्करण',
    pending: 'समीक्षा बाकी है', approved: 'स्वीकृत', rejected: 'अस्वीकृत',
  },
  es: {
    title: 'Empieza un análisis', intro: 'Importa un archivo para hacer preguntas, crear gráficos y generar un informe.',
    resume: 'Continuar análisis', lastDataset: 'Último conjunto de datos', recent: 'Datos recientes', reports: 'Informes guardados',
    all: 'Ver datos', viewReports: 'Abrir informes', workspaceLoading: 'Buscando tus últimos datos…',
    noDatasets: 'Tus datos importados aparecerán aquí.', noReports: 'Tus informes aparecerán aquí cuando los generes.',
    emptyDatasets: 'Aún no hay datos', emptyReports: 'Aún no hay informes',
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
  savedWorkspace: { id: string; filename: string } | null
  datasets: { id: string; filename: string; created_at: string }[]
  datasetsLoading: boolean
  datasetsError: string | null
  workspaceLoading: boolean
  opening: string | null
  actionError: string
  onImport: () => void
  onHistory: () => void
  onReports: () => void
  onRefreshDatasets: () => void
  onOpen: (id: string, report?: RecentReport) => void
}

export default function WorkspaceHome({
  locale, canEdit, activeDataset, savedWorkspace, datasets, datasetsLoading, datasetsError, workspaceLoading,
  opening, actionError, onImport, onHistory, onReports, onRefreshDatasets, onOpen,
}: Props) {
  const t = copy[locale]
  const recent = activeDataset ? { id: activeDataset.dataset_id, filename: activeDataset.filename } : savedWorkspace ?? datasets[0]
  const findingDataset = !recent && (workspaceLoading || datasetsLoading)
  const formatDate = new Intl.DateTimeFormat(locales[locale].speech, { month: 'short', day: 'numeric', year: 'numeric' })

  return <div className="nexus-home">
    <section className="nexus-home-hero" aria-busy={findingDataset}>
      {recent ? <div className="nexus-home-intro">
        <span className="nexus-home-context"><WorkspaceIcon name="sheet" /> {t.lastDataset}</span>
        <h2 className="nexus-home-filename">{recent.filename}</h2>
        <div className="nexus-home-actions">
          <button type="button" className="nexus-primary" disabled={!!opening} onClick={() => onOpen(recent.id)}>
            {opening === recent.id ? t.opening : t.resume} <WorkspaceIcon name="arrow" />
          </button>
          {canEdit && <button type="button" className="nexus-utility" disabled={!!opening} onClick={onImport}>
            <WorkspaceIcon name="import" /> {labels[locale].upload}
          </button>}
        </div>
      </div> : findingDataset ? <p className="nexus-home-loading" role="status">{t.workspaceLoading}</p> : <div className="nexus-home-intro">
        <h2>{t.title}</h2>
        <p>{canEdit ? t.intro : labels[locale].readOnly}</p>
        <div className="nexus-home-actions">
          <button type="button" className="nexus-primary" onClick={canEdit ? onImport : onHistory}>
            <WorkspaceIcon name={canEdit ? 'import' : 'database'} /> {canEdit ? labels[locale].upload : labels[locale].datasets}
          </button>
        </div>
      </div>}
    </section>

    {actionError && <p className="nexus-warning" role="alert">{actionError}</p>}

    <div className="nexus-home-recent">
      <section className="nexus-home-card">
        <div className="nexus-home-heading">
          <h2><WorkspaceIcon name="database" /> {t.recent}</h2>
          <button type="button" className="nexus-utility" onClick={onHistory}>{t.all}</button>
        </div>
        {datasetsError && <div className="nexus-home-feedback">
          <p className="nexus-warning" role="alert">{datasetsError}</p>
          <button type="button" className="nexus-utility" onClick={onRefreshDatasets}>{t.retry}</button>
        </div>}
        {datasetsLoading && !datasets.length && <p className="nexus-home-feedback" role="status">{t.loading}</p>}
        {!datasetsLoading && !datasetsError && !datasets.length && <div className="nexus-home-empty">
          <span className="nexus-home-icon"><WorkspaceIcon name="sheet" /></span>
          <strong>{t.emptyDatasets}</strong>
          <p>{t.noDatasets}</p>
        </div>}
        {datasets.length > 0 && <ul className="nexus-home-list">
          {datasets.slice(0, 4).map((dataset) => <li key={dataset.id}>
            <button type="button" className="nexus-home-row" disabled={!!opening}
              aria-label={`${t.open} ${dataset.filename}`} onClick={() => onOpen(dataset.id)}>
              <span className="nexus-home-icon"><WorkspaceIcon name="sheet" /></span>
              <span className="nexus-home-item">
                <strong>{dataset.filename}</strong>
                <time dateTime={dataset.created_at}>{formatDate.format(new Date(dataset.created_at))}</time>
              </span>
              <span className="nexus-home-row-action">{opening === dataset.id ? t.opening : t.open}</span>
            </button>
          </li>)}
        </ul>}
      </section>

      {canEdit && <WorkspaceReports locale={locale} opening={opening} onOpen={onOpen} onViewReports={onReports} />}
    </div>
  </div>
}

export function WorkspaceReports({ locale, opening, onOpen, onViewReports, onBuildReport }: {
  locale: Locale
  opening: string | null
  onOpen: (id: string, report: RecentReport) => void
  onViewReports?: () => void
  onBuildReport?: () => void
}) {
  const t = copy[locale]
  const [reports, setReports] = useState<RecentReport[]>([])
  const [reportsLoading, setReportsLoading] = useState(true)
  const [reportsError, setReportsError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setReportsLoading(true)
    setReportsError('')
    apiFetch('/report/recent', { signal: controller.signal })
      .then((items: RecentReport[]) => { if (!controller.signal.aborted) setReports(items) })
      .catch((error: Error) => { if (!controller.signal.aborted) setReportsError(error.message) })
      .finally(() => { if (!controller.signal.aborted) setReportsLoading(false) })
    return () => controller.abort()
  }, [reload])

  const visibleReports = onViewReports ? reports.slice(0, 2) : reports

  return <section className="nexus-home-card">
    <div className="nexus-home-heading">
      <h2><WorkspaceIcon name="report" /> {t.reports}</h2>
      {onViewReports && <button type="button" className="nexus-utility" onClick={onViewReports}>{t.viewReports}</button>}
      {onBuildReport && <button type="button" className="nexus-primary" onClick={onBuildReport}>{labels[locale]['report-builder']}</button>}
    </div>
    {reportsError && <div className="nexus-home-feedback">
      <p className="nexus-warning" role="alert">{reportsError}</p>
      <button type="button" className="nexus-utility" onClick={() => setReload((value) => value + 1)}>{t.retry}</button>
    </div>}
    {reportsLoading && !reports.length && <p className="nexus-home-feedback" role="status">{t.loading}</p>}
    {!reportsLoading && !reportsError && !reports.length && <div className="nexus-home-empty">
      <span className="nexus-home-icon"><WorkspaceIcon name="report" /></span>
      <strong>{t.emptyReports}</strong>
      <p>{t.noReports}</p>
    </div>}
    {visibleReports.length > 0 && <ul className="nexus-home-list">
      {visibleReports.map((report) => <li key={report.id}>
        <button type="button" className="nexus-home-row" disabled={!!opening}
          aria-label={`${t.open} ${report.filename || labels[locale].analysis}, ${t.version} ${report.version_number}`}
          onClick={() => onOpen(report.dataset_id, report)}>
          <span className="nexus-home-icon"><WorkspaceIcon name="report" /></span>
          <span className="nexus-home-item">
            <strong>{report.filename || labels[locale].analysis}</strong>
            <span>{t.version} {report.version_number} · {t[report.approval_status]}</span>
          </span>
          <span className="nexus-home-row-action">{opening === report.id ? t.opening : t.open}</span>
        </button>
      </li>)}
    </ul>}
  </section>
}
