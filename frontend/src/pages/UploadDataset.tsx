import { lazy, Suspense, useEffect, useRef, useState, type ComponentProps } from 'react'
import { supabase } from '../lib/supabaseClient'
import RecommendationEngine from './RecommendationEngine'
import MeetingIntelligence from './MeetingIntelligence'
import EmailGenerator from './EmailGenerator'
import LiveMonitoring from './LiveMonitoring'
import AuditLogs from './AuditLogs'
import ImportSource from './ImportSource'
import TeamAccess from './TeamAccess'
import Presentations from './Presentations'
import GroupComparison from './GroupComparison'
import DatasetReadiness, { type DateMapping } from './DatasetReadiness'
import CalculationEvidence, { type Calculation } from './CalculationEvidence'
import CustomMetrics, { type SavedMetric } from './CustomMetrics'
import QualityReview from './QualityReview'
import WorkspaceNavigation, { type WorkspaceTool } from './WorkspaceNavigation'
import WorkspaceHome, { WorkspaceReports, type RecentReport } from './WorkspaceHome'
import WorkspaceIcon from './WorkspaceIcon'
import DataPreviewTable from './DataPreviewTable'
import DatasetVersions, { DatasetRows } from './DatasetVersions'
import { chartSelection, ChartRows, DashboardSettings, type ChartRecipe, type ChartFilters, type PointSelection } from './ChartWorkspace'
import ReportBuilder, { emptyReportDraft, maxReportItems, type ReportDraft, type ReportItem } from './ReportBuilder'
import { apiFetch } from '../lib/api'
import { labels, locales, type Locale, type WorkspaceRole } from '../lib/locale'
import { LocalVoice } from '../lib/LocalVoice'
import { speak, useVoice } from '../lib/useVoice'

const WorkspacePlot = lazy(() => import('./WorkspacePlot'))

function Plot(props: ComponentProps<typeof WorkspacePlot>) {
  return <Suspense fallback={<p role="status" className="p-4 text-sm text-slate-400">Loading chart…</p>}>
    <WorkspacePlot {...props} />
  </Suspense>
}

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL as string

interface ColumnInfo {
  name: string
  dtype: string
  missing_count: number
  missing_pct: number
  unique_count: number
  stats?: { mean: number | null; min: number | null; max: number | null; std: number | null }
}

export interface AnalysisResult {
  dataset_id: string
  filename: string
  parent_version_id?: string | null
  import_timings?: { processing_ms?: number; storage_ms?: number; request_ms?: number; preview_ms?: number; transfer_ms?: number }
  kind?: 'tabular' | 'document'
  // Tabular fields - present when kind is 'tabular' (or omitted, for
  // backward compatibility with responses from before documents existed)
  row_count?: number
  column_count?: number
  columns?: ColumnInfo[]
  preview_rows?: Record<string, string>[]
  // Document fields - present when kind is 'document' (PDF/Word upload)
  document_type?: 'pdf' | 'docx' | 'image' | 'zip'
  width?: number | null
  height?: number | null
  vision_used?: boolean | null
  page_count?: number | null
  paragraph_count?: number | null
  word_count?: number
  char_count?: number
  text_preview?: string
  extracted_text?: string
  chunks_ingested?: number | null
  date_mapping?: DateMapping | null
  custom_metrics?: SavedMetric[]
}

interface DomainResult {
  primary_domain: string
  secondary_domains: string[]
  tags: string[]
  confidence: number
  reasoning: string
  agent_domains: string[]
  candidates: Array<{ domain: string; score: number; matched_signals: string[] }>
}

interface SpecialistReport {
  domain: string
  summary?: string
  key_metrics?: string[]
  recommendation?: string
  error?: string
}

interface AgentPlanStep {
  step: number
  agent: string
  task: string
}

interface AgentReview {
  overall_quality: 'high' | 'medium' | 'low'
  issues: string[]
  approved: boolean
  suggested_improvements: string[]
}

interface AgentSecurity {
  risk_level: 'low' | 'medium' | 'high'
  findings: string[]
  blocked: boolean
  safe_to_show: boolean
}

interface AgentTrace {
  agent: string
  action: string
  timestamp: number
  input?: unknown
  output?: unknown
  error?: string | null
}

interface ReportSection {
  image_base64?: string
  heading: string
  body?: string
  bullets?: string[]
  recommendation?: string
}

interface ReportTimelineStep {
  agent: string
  role: string
  detail: string
}

interface ReportChart {
  title: string
  image_base64: string
}

export interface ReportContent {
  title: string
  subtitle?: string
  dataset_id: string
  filename: string
  primary_domain: string
  generated_at: string
  executive_summary: string
  agent_collaboration_narrative?: string
  agent_timeline?: ReportTimelineStep[]
  key_metrics: string[]
  recommendation: string
  sections: ReportSection[]
  charts?: ReportChart[]
  participating_agents: string[]
  review?: AgentReview
  security?: AgentSecurity
  approval_status: 'pending' | 'approved' | 'rejected'
  id: string
  version_number: number
  rejection_reason?: string | null
  composed?: boolean
}

interface ReportVersion extends ReportContent {
  created_at?: string
}


interface AgentStreamEvent {
  type: string
  agent: string
  message: string
  data?: Record<string, unknown> | null
  timestamp: number
}

interface AgentStreamDone {
  type: '__done__'
  workflow_id: string
  status: string
  result: {
    summary?: string
    recommendation?: string
    key_metrics?: string[]
    participating_agents?: string[]
    goal?: string
    specialist_reports?: SpecialistReport[]
    data_summary?: string
  }
}

interface AgentResult {
  classification: DomainResult
  summary: string
  key_metrics: string[]
  recommendation: string
  participating_agents: string[]
  specialist_reports: SpecialistReport[]
  // Phase 4 fields
  plan?: AgentPlanStep[]
  review?: AgentReview
  security?: AgentSecurity
  traces?: AgentTrace[]
  error?: string
}

interface UsageStats {
  since: number
  counters: {
    cache_hits: number
    cache_misses: number
    domain_gate_rejections: number
    evidence_gate_rejections: number
    consensus_calls_fast: number
    consensus_calls_full: number
  }
  cache_hit_rate: number | null
  total_calls_avoided: number
  estimated_tokens_saved: {
    from_avoided_calls: number
    from_fast_tier_usage: number
    total: number
    methodology: string
  }
}

interface HistoryItem {
  id: string
  filename: string
  row_count: number
  column_count: number
  created_at: string
}

interface ChatSource {
  excerpt_number: number
  chunk_index: number | null
  preview: string
  text?: string
  score?: number | null
}

interface ChatConsensus {
  models_used: string[]
  ranking: string[]
  agreement_score: number
  confidence: number
  contradictions: string[]
  synthesis_notes: string[]
}

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  locale?: Locale
  calculation?: Calculation
  sources?: ChatSource[] | null
  consensus?: ChatConsensus | null
}

interface AutoMLModelResult {
  name: string
  cv_score_mean: number
  cv_score_std: number
  cv_metric: string
  test_metrics: Record<string, number | string>
  train_score: number | null
  fit_diagnosis: 'overfitting' | 'underfitting' | 'good_fit' | null
  tuned_params: Record<string, number> | null
}

interface AutoMLShapFeature {
  feature: string
  importance: number
}

interface AutoMLBusinessSummary {
  summary: string
  key_metrics: string[]
  recommendation: string
}

interface AutoMLClassImbalance {
  detected: boolean
  ratio: number
  class_counts: Record<string, number>
}

interface AutoMLResult {
  problem_type: 'classification' | 'regression'
  target_column: string
  feature_columns: string[]
  n_rows_used: number
  n_rows_dropped: number
  primary_metric: string
  best_model_name: string
  model_id: string | null
  tuning_enabled: boolean
  models: AutoMLModelResult[]
  shap_importances: AutoMLShapFeature[]
  shap_unavailable_reason: string | null
  warnings: string[]
  excluded_id_columns: string[]
  class_imbalance: AutoMLClassImbalance | null
  business_summary: AutoMLBusinessSummary
  version_id: string
  version_number: number
}

interface AutoMLVersion {
  id: string
  version_number: number
  created_at: string
  problem_type: string
  target_column: string
  best_model_name: string
  models: AutoMLModelResult[]
}

interface RootCauseSegmentContribution {
  segment_column: string
  segment_value: string
  before: number
  after: number
  delta: number
  contribution_pct: number | null
}

interface RootCausePayload {
  dataset_id: string
  metric_column: string
  date_column: string
  date_format?: DateMapping['format']
  aggregation: string
  direction: string
  segment_columns: string[] | null
  include_ai_summary?: boolean
}

interface RootCauseResult {
  comparison_evidence?: { before?: Calculation; after?: Calculation }
  metric_column: string
  date_column: string
  aggregation: string
  direction: string
  period_before: { start: string; end: string; n_rows: number }
  period_after: { start: string; end: string; n_rows: number }
  overall_before: number
  overall_after: number
  overall_change: number
  overall_pct_change: number | null
  segment_columns_analyzed: string[]
  top_contributors: RootCauseSegmentContribution[]
  warnings: string[]
  business_summary: AutoMLBusinessSummary
}

interface ScenarioAdjustmentRow {
  column: string
  type: 'percent' | 'absolute' | 'set'
  value: string
}

interface ScenarioResult {
  n_rows_simulated: number
  adjustments: { column: string; type: string; value: string | number }[]
  outcome_type: 'numeric' | 'categorical'
  baseline_mean: number | null
  scenario_mean: number | null
  delta: number | null
  pct_change: number | null
  baseline_distribution: Record<string, number>
  scenario_distribution: Record<string, number>
  business_summary: AutoMLBusinessSummary
}

interface AutoMLPredictResponse {
  predictions: (string | number)[]
  model_id: string
  n_rows: number
  probabilities?: Record<string, number>[]
  explanations?: PredictionExplanation[]
}

interface AutoMLClusterResult {
  algorithm: AutoMLClusteringAlgorithm
  n_clusters: number
  noise_count: number
  silhouette_score: number | null
  cluster_sizes: Record<string, number>
  cluster_profiles: Record<string, Record<string, number>>
  feature_columns: string[]
}

type AutoMLClusteringAlgorithm = 'kmeans' | 'dbscan' | 'hierarchical'

interface AnomalyRecord {
  row_index: number
  anomaly_score: number
  values: Record<string, number>
}

interface AnomalyResult {
  n_rows_analyzed: number
  n_anomalies: number
  anomaly_rate: number
  feature_columns: string[]
  anomalies: AnomalyRecord[]
  anomalies_truncated: boolean
}

interface PredictionExplanationItem {
  feature: string
  impact: number
}

interface PredictionExplanation {
  explanation: PredictionExplanationItem[]
  unavailable_reason: string | null
}

interface ForecastColumnsInfo {
  numeric_columns: string[]
  date_column: string | null
}

interface ForecastResult {
  target_column: string
  x_axis_label: string
  trend: string
  slope_per_period: number
  r2_score: number
  mean_absolute_error: number
  history: { period: number; actual: number }[]
  forecast: { period: number; predicted: number }[]
  note: string
}

interface QualityReport {
  row_count: number
  column_count: number
  missing_values: Record<string, { count: number; pct: number }>
  duplicate_rows: number
  outliers: Record<string, { count: number; lower_bound: number; upper_bound: number }>
  type_issues: { column: string; detected_as: string; currently: string }[]
  quality_score: number
}

interface CleanReport {
  steps_applied: Array<Record<string, unknown>>
  before: { row_count: number; missing_values: number; duplicate_rows: number }
  after: { row_count: number; missing_values: number; duplicate_rows: number }
}

export interface CleanResult {
  dataset_id: string
  filename: string
  report: CleanReport
  preview_rows: Record<string, string>[]
  columns: string[]
  version_id: string
  version_number: number
}

interface CleaningVersion {
  id: string
  version_number: number
  created_at: string
  report: CleanReport
  options: Record<string, unknown>
}

interface CorrelationResult {
  columns: string[]
  matrix: number[][]
}

interface ChartableColumns {
  numeric_columns: string[]
  categorical_columns: string[]
}

interface DistributionResult {
  type: 'histogram' | 'category'
  column: string
  bars: { label: string; value: number }[]
}

interface PlotlyFigure {
  data: unknown[]
  layout: Record<string, unknown>
}

interface VizChart extends ChartRecipe {
  figure: PlotlyFigure
  insight?: string
  reasoning?: string | null
  filters?: ChartFilters
}

function chartRecipe({ chart_type, x, y, title, color, agg }: VizChart): ChartRecipe {
  return { chart_type, x, y, title, color: color ?? null, agg: agg ?? 'sum' }
}

interface VizGenerateResponse {
  charts: VizChart[]
  interpreted: boolean
}

export type WorkspaceTab = 'home' | 'upload' | 'profile' | 'analysis' | 'agent' | 'chat' | 'forecast' | 'automl' | 'root-cause' | 'recommendations' | 'meeting' | 'email' | 'monitoring' | 'audit-logs' | 'clean' | 'eda' | 'visualize' | 'history' | 'usage' | 'team' | 'presentations' | 'metrics' | 'report-builder' | 'reports'

const resumableTabs: WorkspaceTab[] = ['profile', 'chat', 'analysis', 'agent', 'visualize', 'root-cause', 'eda', 'forecast', 'automl', 'clean', 'metrics', 'recommendations', 'report-builder']

interface SavedWorkspace {
  saved_at: string
  state: {
    version: 1
    tab: WorkspaceTab
    messages: ChatMessage[]
    question: string
    verifyCalculation: boolean
    chart: { type: string; x: string; y: string; request: string; result: VizGenerateResponse | null; dashboard: VizChart[] | null }
    comparison: {
      mode: 'dates' | 'groups' | null; metric: string; date: string
      aggregation: 'sum' | 'mean'; direction: 'increase' | 'decrease'; segments: string[]
    }
    reportId: string | null
    reportSummary: string | null
    reportDraft: ReportDraft
    dashboardPlan?: { pins: ChartRecipe[]; filters: ChartFilters }
  }
}

interface UploadDatasetProps {
  activeTab: WorkspaceTab
  unreadAlerts: number
  onTabChange: (tab: WorkspaceTab) => void
  locale: Locale
  role: WorkspaceRole
}

async function authHeader() {
  const {
    data: { session },
  } = await supabase.auth.getSession()
  return { Authorization: `Bearer ${session?.access_token}` }
}

// Turns a free-text metric string like "Mean daily unlocks of 171.45"
// into a compact { value, unit, label } shape for stat cards.
function parseMetricCard(metric: string): { value: string; unit: string; label: string } {
  const numMatch = metric.match(/[\d][\d,]*\.?\d*/)
  const value = numMatch ? numMatch[0] : ''

  const lower = metric.toLowerCase()
  let unit = ''
  if (lower.includes('hour')) unit = 'hrs'
  else if (lower.includes('%') || lower.includes('percent')) unit = '%'
  else if (lower.includes('case')) unit = 'cases'
  else if (lower.includes('user')) unit = 'users'
  else if (lower.includes('day')) unit = '/day'

  const fillers = new Set([
    'mean', 'average', 'avg', 'total', 'of', 'reporting', 'individuals',
    'participants', 'students', 'levels', 'level', 'per', 'day', 'hours',
    'hour', 'cases', 'a', 'the', 'with', 'users', 'user', '%', 'percent',
  ])

  const label = metric
    .replace(numMatch ? numMatch[0] : '', '')
    .replace(/[,%]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !fillers.has(w.toLowerCase()))
    .slice(0, 3)
    .join(' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())

  return { value, unit, label: label || metric.slice(0, 28) }
}

const STAT_ICONS = [
  <svg key="0" viewBox="0 0 24 24" fill="none" className="h-4 w-4">
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5" />
    <path d="M12 7v5l3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>,
  <svg key="1" viewBox="0 0 24 24" fill="none" className="h-4 w-4">
    <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" strokeWidth="1.5" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="1.5" />
  </svg>,
  <svg key="2" viewBox="0 0 24 24" fill="none" className="h-4 w-4">
    <path d="M12 3l9 16H3l9-16z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M12 10v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="12" cy="17" r="0.5" fill="currentColor" />
  </svg>,
  <svg key="3" viewBox="0 0 24 24" fill="none" className="h-4 w-4">
    <path d="M4 19V5a1 1 0 0 1 1-1h6v16" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M11 4h8a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-8" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
  </svg>,
]

// Small icon set used by the "System routing & execution details" panel.
function domainIcon(domain: string) {
  const key = domain.toLowerCase()
  if (key.includes('health')) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4">
        <path
          d="M12 21s-7-4.35-9.5-8.5C.5 8.5 3 5 6.5 5c2 0 3.5 1.2 4.5 2.5C12 6.2 13.5 5 15.5 5 19 5 21.5 8.5 20 12.5 17.5 16.65 12 21 12 21z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  if (key.includes('educ')) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4">
        <path d="M12 3l9 5-9 5-9-5 9-5z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path
          d="M6 10.5V16c0 1 2.7 2.5 6 2.5s6-1.5 6-2.5v-5.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  if (key.includes('financ')) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M12 7v10M9 9.5c0-1 1-1.5 3-1.5s3 .8 3 2-1.3 1.7-3 2-3 .9-3 2 1.3 2 3 2 3-.5 3-1.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (key.includes('hr')) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4">
        <circle cx="9" cy="8" r="3" stroke="currentColor" strokeWidth="1.5" />
        <circle cx="17" cy="9" r="2.5" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M3 20c0-3 2.7-5 6-5s6 2 6 5M15 20c0-2.2 1.6-4 4-4.3"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (key.includes('retail')) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4">
        <path
          d="M4 8h16l-1.5 10a2 2 0 0 1-2 1.7H7.5a2 2 0 0 1-2-1.7L4 8z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <path d="M8 8V6a4 4 0 0 1 8 0v2" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4">
      <path
        d="M4 19V9M10 19V5M16 19v-7M4 19h16"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function DatasetIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5">
      <ellipse cx="12" cy="6" rx="7" ry="2.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5 6v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5 12v6c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-6" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}

function OrchestratorIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5">
      <rect x="7" y="7" width="10" height="10" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M12 2v3M12 19v3M2 12h3M19 12h3M4.5 4.5l2 2M17.5 17.5l2 2M19.5 4.5l-2 2M6.5 17.5l-2 2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 shrink-0 text-slate-600">
      <path d="M4 12h14M13 6l6 6-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export default function UploadDataset({
  activeTab,
  unreadAlerts,
  onTabChange,
  locale,
  role,
}: UploadDatasetProps) {
  const t = labels[locale]
  const canEdit = role !== 'viewer'
  const [autoSpeak, setAutoSpeak] = useState(false)
  const [verifyCalculation, setVerifyCalculation] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const localSpeech = typeof WebAssembly !== 'undefined' && typeof OfflineAudioContext !== 'undefined' && typeof Worker !== 'undefined'
  const voice = useVoice(activeTab === 'chat', locales[locale].speech)
  const [result, setResult] = useState<AnalysisResult | null>(null)
  const [versionTarget, setVersionTarget] = useState<{ id: string; filename: string } | null>(null)
  const [reportDraft, setReportDraft] = useState<ReportDraft>(emptyReportDraft)
  const [reportItemNotice, setReportItemNotice] = useState('')
  const [recentWorkspace, setRecentWorkspace] = useState<{ id: string; filename: string } | null>(null)
  const [recentWorkspaceLoading, setRecentWorkspaceLoading] = useState(true)
  const [workspaceSavedAt, setWorkspaceSavedAt] = useState<string | null>(null)
  const [workspaceError, setWorkspaceError] = useState('')
  const [workspaceSaving, setWorkspaceSaving] = useState(false)
  const workspaceSave = useRef<AbortController | null>(null)
  useEffect(() => () => workspaceSave.current?.abort(), [])

  const [detecting, setDetecting] = useState(false)
  const [domainError, setDomainError] = useState<string | null>(null)
  const [domainResult, setDomainResult] = useState<DomainResult | null>(null)

  const [analyzing, setAnalyzing] = useState(false)
  const [agentError, setAgentError] = useState<string | null>(null)
  const [agentResult, setAgentResult] = useState<AgentResult | null>(null)
  const [activeSpecialistTab, setActiveSpecialistTab] = useState<string | null>(null)
  const [showSystemDetails, setShowSystemDetails] = useState(false)

  const [reportGenerating, setReportGenerating] = useState(false)
  const [reportError, setReportError] = useState<string | null>(null)
  const [reportContent, setReportContent] = useState<ReportContent | null>(null)
  const [reportDownloading, setReportDownloading] = useState<'pdf' | 'docx' | 'pptx' | null>(null)
  const [reportEditingSummary, setReportEditingSummary] = useState(false)
  const [showAgentDiscussion, setShowAgentDiscussion] = useState(false)

  const [agentQuery, setAgentQuery] = useState('')
  const agentRequest = useRef<AbortController | null>(null)
  const [agentCancelled, setAgentCancelled] = useState(false)
  useEffect(() => () => agentRequest.current?.abort(), [])
  const [agentStreamRunning, setAgentStreamRunning] = useState(false)
  const [agentStreamEvents, setAgentStreamEvents] = useState<AgentStreamEvent[]>([])
  const [agentStreamResult, setAgentStreamResult] = useState<AgentStreamDone | null>(null)
  const [agentStreamError, setAgentStreamError] = useState<string | null>(null)
  const [showFullDataSummary, setShowFullDataSummary] = useState(false)
  const [expandedReasoning, setExpandedReasoning] = useState<Set<number>>(new Set())
  const [reportVersions, setReportVersions] = useState<ReportVersion[]>([])
  const [showVersionHistory, setShowVersionHistory] = useState(false)
  const [versionsLoading, setVersionsLoading] = useState(false)
  const [showRejectForm, setShowRejectForm] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [reportActionLoading, setReportActionLoading] = useState<'approve' | 'reject' | 'resubmit' | null>(null)

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const chatRequest = useRef<AbortController | null>(null)
  const retryVerification = useRef(false)
  const chatVisible = useRef(activeTab === 'chat')
  useEffect(() => { chatVisible.current = activeTab === 'chat' }, [activeTab])
  useEffect(() => () => chatRequest.current?.abort(), [])
  const [chatError, setChatError] = useState<string | null>(null)
  const [activeSource, setActiveSource] = useState<ChatSource | null>(null)
  const chatEndRef = useRef<HTMLDivElement | null>(null)

  const [forecastColumns, setForecastColumns] = useState<ForecastColumnsInfo | null>(null)
  const [forecastColumnsError, setForecastColumnsError] = useState<string | null>(null)
  const forecastRequest = useRef<AbortController | null>(null)
  useEffect(() => () => forecastRequest.current?.abort(), [])
  const [automlTargetColumn, setAutomlTargetColumn] = useState('')
  const [automlProblemType, setAutomlProblemType] = useState<'auto' | 'classification' | 'regression'>('auto')
  const [automlTuneHyperparameters, setAutomlTuneHyperparameters] = useState(false)
  const [automlRunning, setAutomlRunning] = useState(false)
  const [automlError, setAutomlError] = useState<string | null>(null)
  const [automlResult, setAutomlResult] = useState<AutoMLResult | null>(null)
  const [automlMode, setAutomlMode] = useState<'train' | 'cluster' | 'anomaly' | 'scenario'>('train')
  const [automlPredictInputs, setAutomlPredictInputs] = useState<Record<string, string>>({})
  const [automlPredicting, setAutomlPredicting] = useState(false)
  const [automlPredictError, setAutomlPredictError] = useState<string | null>(null)
  const [automlPredictResult, setAutomlPredictResult] = useState<AutoMLPredictResponse | null>(null)
  const [automlExplainPrediction, setAutomlExplainPrediction] = useState(false)
  const [batchPredictFile, setBatchPredictFile] = useState<File | null>(null)
  const [batchPredicting, setBatchPredicting] = useState(false)
  const [batchPredictError, setBatchPredictError] = useState<string | null>(null)
  const [clusterFeatureColumns, setClusterFeatureColumns] = useState<string[]>([])
  const [clusterAlgorithm, setClusterAlgorithm] = useState<AutoMLClusteringAlgorithm>('kmeans')
  const [clusterDbscanEps, setClusterDbscanEps] = useState(0.5)
  const [clusterDbscanMinSamples, setClusterDbscanMinSamples] = useState(5)
  const [clustering, setClustering] = useState(false)
  const [clusterError, setClusterError] = useState<string | null>(null)
  const [clusterResult, setClusterResult] = useState<AutoMLClusterResult | null>(null)
  const [anomalyFeatureColumns, setAnomalyFeatureColumns] = useState<string[]>([])
  const [anomalyContamination, setAnomalyContamination] = useState(0.05)
  const [detectingAnomalies, setDetectingAnomalies] = useState(false)
  const [anomalyError, setAnomalyError] = useState<string | null>(null)
  const [anomalyResult, setAnomalyResult] = useState<AnomalyResult | null>(null)
  const [rootCauseMode, setRootCauseMode] = useState<'dates' | 'groups' | null>(null)
  const [rootCauseMetricColumn, setRootCauseMetricColumn] = useState('')
  const [rootCauseDateColumn, setRootCauseDateColumn] = useState('')
  const [rootCauseAggregation, setRootCauseAggregation] = useState<'sum' | 'mean'>('sum')
  const [rootCauseDirection, setRootCauseDirection] = useState<'decrease' | 'increase'>('decrease')
  const [rootCauseSegmentColumns, setRootCauseSegmentColumns] = useState<string[]>([])
  const [rootCauseRunning, setRootCauseRunning] = useState(false)
  const [rootCauseError, setRootCauseError] = useState<string | null>(null)
  const [rootCauseResult, setRootCauseResult] = useState<RootCauseResult | null>(null)
  const lastRootCausePayload = useRef<RootCausePayload | null>(null)
  const rootCauseRequest = useRef<AbortController | null>(null)
  const suggestedDateColumn = result?.date_mapping?.column ??
    result?.columns?.find((column) => column.dtype === 'datetime')?.name ?? ''
  const selectedRootCauseMode = rootCauseMode ?? (suggestedDateColumn ? 'dates' : 'groups')
  useEffect(() => () => rootCauseRequest.current?.abort(), [])
  const [scenarioAdjustments, setScenarioAdjustments] = useState<ScenarioAdjustmentRow[]>([
    { column: '', type: 'percent', value: '' },
  ])
  const [scenarioRunning, setScenarioRunning] = useState(false)
  const [scenarioError, setScenarioError] = useState<string | null>(null)
  const [scenarioResult, setScenarioResult] = useState<ScenarioResult | null>(null)
  const [automlVersions, setAutomlVersions] = useState<AutoMLVersion[]>([])
  const [automlVersionsLoading, setAutomlVersionsLoading] = useState(false)
  const [automlVersionsError, setAutomlVersionsError] = useState<string | null>(null)
  const [selectedTarget, setSelectedTarget] = useState<string>('')
  const [forecasting, setForecasting] = useState(false)
  const [forecastError, setForecastError] = useState<string | null>(null)
  const [forecastResult, setForecastResult] = useState<ForecastResult | null>(null)

  const [history, setHistory] = useState<HistoryItem[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [homeOpening, setHomeOpening] = useState<string | null>(null)
  const [homeError, setHomeError] = useState('')
  const lastTool = useRef<WorkspaceTab>('profile')
  const [usageStats, setUsageStats] = useState<UsageStats | null>(null)
  const [usageLoading, setUsageLoading] = useState(false)
  const [usageError, setUsageError] = useState<string | null>(null)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const [qualityReport, setQualityReport] = useState<QualityReport | null>(null)
  const [qualityLoading, setQualityLoading] = useState(false)
  const [qualityError, setQualityError] = useState<string | null>(null)
  const [fillMissing, setFillMissing] = useState(true)
  const [missingStrategy, setMissingStrategy] = useState('mean')
  const [removeDuplicates, setRemoveDuplicates] = useState(true)
  const [fixTypes, setFixTypes] = useState(true)
  const [cleaning, setCleaning] = useState(false)
  const [cleanError, setCleanError] = useState<string | null>(null)
  const [cleanResult, setCleanResult] = useState<CleanResult | null>(null)
  const [cleanDownloading, setCleanDownloading] = useState(false)
  const [cleanDownloadError, setCleanDownloadError] = useState<string | null>(null)
  const [cleaningVersions, setCleaningVersions] = useState<CleaningVersion[]>([])
  const [cleaningVersionsLoading, setCleaningVersionsLoading] = useState(false)
  const [cleaningVersionsError, setCleaningVersionsError] = useState<string | null>(null)

  const [correlation, setCorrelation] = useState<CorrelationResult | null>(null)
  const [correlationError, setCorrelationError] = useState<string | null>(null)
  const [correlationLoading, setCorrelationLoading] = useState(false)
  const [chartableColumns, setChartableColumns] = useState<ChartableColumns | null>(null)
  const [selectedChartColumn, setSelectedChartColumn] = useState<string>('')
  const [distribution, setDistribution] = useState<DistributionResult | null>(null)
  const [distributionLoading, setDistributionLoading] = useState(false)
  const [distributionError, setDistributionError] = useState<string | null>(null)

  const [vizChartType, setVizChartType] = useState('bar')
  const [vizX, setVizX] = useState('')
  const [vizY, setVizY] = useState('')
  const needsX = ['histogram', 'bar', 'scatter', 'pie'].includes(vizChartType)
  const needsY = ['line', 'area', 'scatter', 'box'].includes(vizChartType)
  const missingAxis = (needsX && !vizX) || (needsY && !vizY)
  const [vizNlRequest, setVizNlRequest] = useState('')
  const [vizLoading, setVizLoading] = useState(false)
  const [vizError, setVizError] = useState<string | null>(null)
  const [vizResult, setVizResult] = useState<VizGenerateResponse | null>(null)
  const [dashboardCharts, setDashboardCharts] = useState<VizChart[] | null>(null)
  const [dashboardPins, setDashboardPins] = useState<ChartRecipe[]>([])
  const [dashboardFilters, setDashboardFilters] = useState<ChartFilters>({})
  const [dashboardFeedback, setDashboardFeedback] = useState('')
  const dashboardRequest = useRef<AbortController | null>(null)
  const [inspectedChart, setInspectedChart] = useState<{ recipe: ChartRecipe; filters?: ChartFilters; selection: PointSelection } | null>(null)
  useEffect(() => () => dashboardRequest.current?.abort(), [])
  useEffect(() => { if (activeTab !== 'upload') setVersionTarget(null) }, [activeTab])
  const [dashboardLoading, setDashboardLoading] = useState(false)
  const [dashboardError, setDashboardError] = useState<string | null>(null)

  function resetForecast() {
    forecastRequest.current?.abort()
    forecastRequest.current = null
    setForecasting(false)
    setForecastColumns(null)
    setForecastColumnsError(null)
    setForecastResult(null)
    setForecastError(null)
    setSelectedTarget('')
  }

  function resetDownstreamState() {
    agentRequest.current?.abort()
    setAgentStreamEvents([])
    setAgentStreamResult(null)
    setAgentStreamError(null)
    setAgentCancelled(false)
    rootCauseRequest.current?.abort()
    rootCauseRequest.current = null
    setRootCauseRunning(false)
    setRootCauseMode(null)
    setRootCauseMetricColumn('')
    setRootCauseDateColumn('')
    setRootCauseSegmentColumns([])
    setRootCauseResult(null)
    setRootCauseError(null)
    chatRequest.current?.abort()
    chatRequest.current = null
    setAsking(false)
    setActiveSource(null)
    setDomainResult(null)
    setDomainError(null)
    setAgentResult(null)
    setAgentError(null)
    setReportContent(null)
    setReportError(null)
    setReportEditingSummary(false)
    setShowAgentDiscussion(false)
    setMessages([])
    setExpandedReasoning(new Set())
    setChatError(null)
    resetForecast()
    setQualityReport(null)
    setQualityError(null)
    setCleanResult(null)
    setCleanError(null)
    setCorrelation(null)
    setCorrelationError(null)
    setChartableColumns(null)
    setSelectedChartColumn('')
    setDistribution(null)
    setDistributionError(null)
    setVizResult(null)
    setVizError(null)
    setVizX('')
    setVizY('')
    setVizNlRequest('')
    setDashboardCharts(null)
    setDashboardError(null)
  }

  async function loadHistory() {
    setHistoryLoading(true)
    setHistoryError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/datasets`, { headers })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Could not load history (${response.status})`)
      }
      setHistory(await response.json())
    } catch (err) {
      setHistoryError((err as Error).message)
    } finally {
      setHistoryLoading(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'history' || activeTab === 'home') {
      loadHistory()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab])

  useEffect(() => {
    if (result && resumableTabs.includes(activeTab)) lastTool.current = activeTab
  }, [activeTab, result])

  useEffect(() => {
    if (activeTab !== 'home') return
    const controller = new AbortController()
    setRecentWorkspaceLoading(true)
    apiFetch('/datasets/workspace/latest', { signal: controller.signal })
      .then((entry) => { if (!controller.signal.aborted) setRecentWorkspace(entry) })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setRecentWorkspaceLoading(false) })
    return () => controller.abort()
  }, [activeTab])

  async function loadUsageStats() {
    setUsageLoading(true)
    setUsageError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/stats/usage`, { headers })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Could not load usage stats (${response.status})`)
      }
      setUsageStats(await response.json())
    } catch (err) {
      setUsageError((err as Error).message)
    } finally {
      setUsageLoading(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'usage') {
      loadUsageStats()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab])

  function loadImportedSource(data: AnalysisResult, nextTab: WorkspaceTab = 'profile') {
    dashboardRequest.current?.abort()
    dashboardRequest.current = null
    setDashboardLoading(false)
    setDashboardPins([])
    setDashboardFilters({})
    setDashboardFeedback('')
    setInspectedChart(null)
    workspaceSave.current?.abort()
    workspaceSave.current = null
    setWorkspaceSaving(false)
    setWorkspaceSavedAt(null)
    setWorkspaceError('')
    setReportDraft(emptyReportDraft)
    setReportItemNotice('')
    setVerifyCalculation(false)
    resetDownstreamState()
    setResult(data)
    setQuestion('')
    setRootCauseDateColumn(
      data.date_mapping?.column ?? data.columns?.find((column) => column.dtype === 'datetime')?.name ?? '',
    )
    onTabChange(nextTab)
  }

  async function saveWorkspace() {
    if (!result || workspaceSave.current) return
    const controller = new AbortController()
    workspaceSave.current = controller
    setWorkspaceSaving(true)
    setWorkspaceError('')
    const state: SavedWorkspace['state'] = {
      version: 1, tab: lastTool.current, messages, question, verifyCalculation,
      chart: { type: vizChartType, x: vizX, y: vizY, request: vizNlRequest, result: vizResult, dashboard: dashboardCharts },
      comparison: {
        mode: rootCauseMode, metric: rootCauseMetricColumn, date: rootCauseDateColumn,
        aggregation: rootCauseAggregation, direction: rootCauseDirection, segments: rootCauseSegmentColumns,
      },
      reportId: reportContent?.id ?? null,
      reportSummary: reportContent?.approval_status === 'rejected' ? reportContent.executive_summary : null,
      reportDraft,
      dashboardPlan: { pins: dashboardPins, filters: dashboardFilters },
    }
    try {
      const saved = await apiFetch(`/datasets/${result.dataset_id}/workspace`, {
        method: 'PUT', body: JSON.stringify({ state }), signal: controller.signal,
      })
      if (!controller.signal.aborted) {
        setWorkspaceSavedAt(saved.saved_at)
        setRecentWorkspace({ id: result.dataset_id, filename: result.filename })
      }
    } catch (error) {
      if (!controller.signal.aborted) setWorkspaceError((error as Error).message)
    } finally {
      if (workspaceSave.current === controller) {
        workspaceSave.current = null
        setWorkspaceSaving(false)
      }
    }
  }

  async function openWorkspace(id: string, reportId?: string) {
    const current = result?.dataset_id === id
    const [data, snapshot] = await Promise.all([
      current ? result : apiFetch(`/datasets/${id}`) as Promise<AnalysisResult>,
      current ? null : apiFetch(`/datasets/${id}/workspace`) as Promise<SavedWorkspace | null>,
    ])
    if (!data) return
    const state = snapshot?.state?.version === 1 ? snapshot.state : null
    const selectedReport = reportId ?? (canEdit ? state?.reportId : null)
    const savedReport: ReportContent | null = selectedReport ? await apiFetch(`/report/versions/${selectedReport}`)
      .catch((error: Error) => { if (reportId) throw error; return null }) : null
    const restoredTab = state?.tab && resumableTabs.includes(state.tab) ? state.tab : 'profile'
    const requestedTab = savedReport && reportId ? 'analysis' : current ? lastTool.current : restoredTab
    const needsEditor = requestedTab === 'analysis' || requestedTab === 'report-builder'
    const nextTab = (needsEditor && !canEdit) || (data.kind === 'document' && requestedTab !== 'chat' && requestedTab !== 'profile')
      ? 'profile' : requestedTab
    if (!current) loadImportedSource(data, nextTab)
    else onTabChange(nextTab)

    if (state) {
      setMessages(Array.isArray(state.messages) ? state.messages : [])
      setQuestion(state.question ?? '')
      setVerifyCalculation(!!state.verifyCalculation)
      setVizChartType(state.chart?.type ?? 'bar')
      setVizX(state.chart?.x ?? '')
      setVizY(state.chart?.y ?? '')
      setVizNlRequest(state.chart?.request ?? '')
      setVizResult(state.chart?.result ?? null)
      setDashboardCharts(state.chart?.dashboard ?? null)
      setRootCauseMode(state.comparison?.mode ?? null)
      setRootCauseMetricColumn(state.comparison?.metric ?? '')
      if (state.comparison?.date) setRootCauseDateColumn(state.comparison.date)
      setRootCauseAggregation(state.comparison?.aggregation ?? 'sum')
      setRootCauseDirection(state.comparison?.direction ?? 'decrease')
      setRootCauseSegmentColumns(state.comparison?.segments ?? [])
      if (Array.isArray(state.reportDraft?.items)) setReportDraft(state.reportDraft)
      if (Array.isArray(state.dashboardPlan?.pins)) {
        setDashboardPins(state.dashboardPlan.pins.slice(0, 8))
        setDashboardFilters(state.dashboardPlan.filters ?? {})
      }
      setWorkspaceSavedAt(snapshot?.saved_at ?? null)
    }
    if (savedReport?.dataset_id === id) {
      const editing = !reportId && state?.reportSummary != null && savedReport.approval_status === 'rejected'
      setReportContent(editing ? { ...savedReport, executive_summary: state!.reportSummary! } : savedReport)
      setReportEditingSummary(editing)
      setReportError(null)
      setShowRejectForm(false)
      setShowVersionHistory(false)
    }
  }

  async function openFromHome(id: string, report?: RecentReport) {
    if (homeOpening) return
    setHomeOpening(report?.id ?? id)
    setHomeError('')
    try {
      await openWorkspace(id, report?.id)
    } catch (error) {
      setHomeError((error as Error).message)
    } finally {
      setHomeOpening(null)
    }
  }

  function openComparison(mode: 'dates' | 'groups') {
    setRootCauseMode(mode)
    if (mode === 'dates' && suggestedDateColumn) setRootCauseDateColumn(suggestedDateColumn)
    onTabChange('root-cause')
  }

  function updateDateMapping(mapping: DateMapping | null) {
    if (!result) return
    setResult((current) => current?.dataset_id === result.dataset_id ? { ...current, date_mapping: mapping } : current)
    agentRequest.current?.abort()
    setAgentStreamEvents([])
    setAgentStreamResult(null)
    setAgentStreamError(null)
    setAgentCancelled(false)
    rootCauseRequest.current?.abort()
    rootCauseRequest.current = null
    setRootCauseRunning(false)
    setRootCauseDateColumn(mapping?.column ?? result.columns?.find((column) => column.dtype === 'datetime')?.name ?? '')
    setRootCauseMode(null)
    setRootCauseResult(null)
    setRootCauseError(null)
    resetForecast()
  }

  async function handleDetectDomain() {
    if (!result) return
    setDetecting(true)
    setDomainError(null)
    setDomainResult(null)
    setAgentResult(null)
    setAgentError(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/domain/detect`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataset_id: result.dataset_id }),
      })

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Detection failed (${response.status})`)
      }

      setDomainResult(await response.json())
    } catch (err) {
      setDomainError((err as Error).message)
    } finally {
      setDetecting(false)
    }
  }

  async function handleRunAnalysis() {
    if (!result || !domainResult) return
    setAnalyzing(true)
    setAgentError(null)
    setAgentResult(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/domain/analyze`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataset_id: result.dataset_id }),
      })

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Analysis failed (${response.status})`)
      }

      setAgentResult(await response.json())
    } catch (err) {
      setAgentError((err as Error).message)
    } finally {
      setAnalyzing(false)
    }
  }

  function handleExportAgentTranscript() {
    if (agentStreamEvents.length === 0 && !agentStreamResult) return

    const lines: string[] = [
      `# Multi-Agent run transcript${result?.filename ? ` - ${result.filename}` : ''}`,
      `Exported ${new Date().toLocaleString()}`,
      '',
      `**Question:** ${agentQuery}`,
      '',
      '## Live progress',
      '',
    ]

    for (const event of agentStreamEvents) {
      lines.push(`- **${event.agent}** - ${event.message}`)
    }

    if (agentStreamResult) {
      lines.push('')
      lines.push('## Final answer')
      lines.push('')
      lines.push(`Status: ${agentStreamResult.status}`)
      if (agentStreamResult.result?.summary) {
        lines.push('')
        lines.push(agentStreamResult.result.summary)
      }
      if (agentStreamResult.result?.key_metrics && agentStreamResult.result.key_metrics.length > 0) {
        lines.push('')
        for (const m of agentStreamResult.result.key_metrics) {
          lines.push(`- ${m}`)
        }
      }
      if (agentStreamResult.result?.recommendation) {
        lines.push('')
        lines.push(`**Recommendation:** ${agentStreamResult.result.recommendation}`)
      }
    }

    const baseName = result?.filename?.includes('.') ? result.filename.split('.').slice(0, -1).join('.') : 'agent'
    downloadTextFile(`${baseName}_agent_transcript.md`, lines.join('\n'))
  }

  async function handleRunAgentStream() {
    if (!result || !agentQuery.trim() || agentRequest.current) return
    const controller = new AbortController()
    agentRequest.current = controller
    setAgentCancelled(false)
    setAgentStreamRunning(true)
    setAgentStreamEvents([])
    setAgentStreamResult(null)
    setShowFullDataSummary(false)
    setAgentStreamError(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/agent/run/stream`, {
        signal: controller.signal,
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: agentQuery.trim(), dataset_id: result.dataset_id }),
      })

      if (!response.ok || !response.body) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Failed to start (${response.status})`)
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let receivedFinal = false

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const chunks = buffer.split('\n\n')
        buffer = chunks.pop() || ''

        for (const chunk of chunks) {
          const line = chunk.trim()
          if (!line.startsWith('data:')) continue
          const jsonStr = line.slice(5).trim()
          if (!jsonStr) continue

          const event = JSON.parse(jsonStr)
          if (controller.signal.aborted) return
          if (event.type === '__done__') {
            receivedFinal = true
            setAgentStreamResult(event)
          } else if (event.type === '__error__') {
            receivedFinal = true
            setAgentStreamError(event.message)
          } else {
            setAgentStreamEvents((prev) => [...prev, event])
          }
        }
      }
      if (!receivedFinal && !controller.signal.aborted) throw new Error('The connection closed before the workflow finished. Run it again to retry.')
    } catch (err) {
      if (!controller.signal.aborted) setAgentStreamError((err as Error).message)
    } finally {
      agentRequest.current = null
      setAgentStreamRunning(false)
    }
  }

  async function handleGenerateReport() {
    if (!result || !agentResult || agentResult.error) return
    setReportGenerating(true)
    setReportError(null)
    setReportContent(null)
    setShowRejectForm(false)
    setRejectReason('')

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/report/generate`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset_id: result.dataset_id,
          filename: result.filename,
          analysis: agentResult,
        }),
      })

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Report generation failed (${response.status})`)
      }

      const generated: ReportContent = await response.json()
      setReportContent(generated)
      setReportVersions((prev) => [generated, ...prev])
    } catch (err) {
      setReportError((err as Error).message)
    } finally {
      setReportGenerating(false)
    }
  }

  async function handleApproveReport() {
    if (!reportContent) return
    setReportActionLoading('approve')
    setReportError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/report/${reportContent.id}/approve`, {
        method: 'POST',
        headers,
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Approve failed (${response.status})`)
      }
      const updated: ReportContent = await response.json()
      setReportContent(updated)
      setReportVersions((prev) => prev.map((v) => (v.id === updated.id ? updated : v)))
    } catch (err) {
      setReportError((err as Error).message)
    } finally {
      setReportActionLoading(null)
    }
  }

  async function handleRejectReport() {
    if (!reportContent || !rejectReason.trim()) return
    setReportActionLoading('reject')
    setReportError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/report/${reportContent.id}/reject`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: rejectReason.trim() }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Reject failed (${response.status})`)
      }
      const updated: ReportContent = await response.json()
      setReportContent(updated)
      setReportVersions((prev) => prev.map((v) => (v.id === updated.id ? updated : v)))
      setShowRejectForm(false)
      setRejectReason('')
    } catch (err) {
      setReportError((err as Error).message)
    } finally {
      setReportActionLoading(null)
    }
  }

  async function handleResubmitReport() {
    if (!reportContent) return
    setReportActionLoading('resubmit')
    setReportError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/report/${reportContent.id}/resubmit`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ executive_summary: reportContent.executive_summary }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Resubmit failed (${response.status})`)
      }
      const updated: ReportContent = await response.json()
      setReportContent(updated)
      setReportVersions((prev) => [updated, ...prev])
      setReportEditingSummary(false)
    } catch (err) {
      setReportError((err as Error).message)
    } finally {
      setReportActionLoading(null)
    }
  }

  async function handleLoadVersionHistory() {
    if (!result) return
    setVersionsLoading(true)
    try {
      const headers = await authHeader()
      const response = await fetch(
        `${API_BASE_URL}/report/versions?dataset_id=${encodeURIComponent(result.dataset_id)}`,
        { headers }
      )
      if (!response.ok) throw new Error('Could not load version history')
      const data = await response.json()
      setReportVersions(data.versions || [])
    } catch (err) {
      setReportError((err as Error).message)
    } finally {
      setVersionsLoading(false)
    }
  }

  async function handleDownloadReport(format: 'pdf' | 'docx' | 'pptx') {
    if (!reportContent || reportContent.approval_status !== 'approved') return
    setReportDownloading(format)
    setReportError(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/report/${format}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ report_id: reportContent.id }),
      })

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Download failed (${response.status})`)
      }

      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${reportContent.filename || 'report'}_report.${format}`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(url)
    } catch (err) {
      setReportError((err as Error).message)
    } finally {
      setReportDownloading(null)
    }
  }

  function handleExportChatTranscript() {
    if (messages.length === 0) return

    const lines: string[] = [
      `# Chat transcript${result?.filename ? ` - ${result.filename}` : ''}`,
      `Exported ${new Date().toLocaleString()}`,
      '',
    ]

    for (const msg of messages) {
      lines.push(`**${msg.role === 'user' ? 'You' : 'Assistant'}:** ${msg.content}`)
      if (msg.sources && msg.sources.length > 0) {
        lines.push('')
        lines.push('Sources:')
        for (const s of msg.sources) {
          lines.push(`- [Excerpt ${s.excerpt_number}] ${s.preview}`)
        }
      }
      if (msg.consensus) {
        lines.push('')
        lines.push(
          `_Confidence: ${Math.round(msg.consensus.confidence * 100)}% - Models: ${msg.consensus.models_used.join(', ')}_`
        )
      }
      lines.push('')
    }

    const baseName = result?.filename?.includes('.') ? result.filename.split('.').slice(0, -1).join('.') : 'chat'
    downloadTextFile(`${baseName}_chat_transcript.md`, lines.join('\n'))
  }

  async function askQuestion(text: string, history = messages, verified = verifyCalculation) {
    if (!result || !text.trim() || asking || transcribing || voice.listening || chatRequest.current) return
    const controller = new AbortController()
    chatRequest.current = controller
    retryVerification.current = verified
    let timedOut = false
    const deadline = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 90000)

    const userMessage: ChatMessage = { role: 'user', content: text.trim() }
    const nextMessages = [...history, userMessage]
    setMessages(nextMessages)
    setQuestion('')
    setAsking(true)
    setChatError(null)

    try {
      const headers = await authHeader()
      const options = {
        method: 'POST',
        signal: controller.signal,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset_id: result.dataset_id,
          question: userMessage.content,
          language: locale,
          verify_calculation: result.kind !== 'document' && verified,
          history: history.slice(-12).map(({ role, content }) => ({ role, content })),
        }),
      }
      const url = `${API_BASE_URL}/chat`
      let response = await fetch(url, options)
      if ([502, 503, 504].includes(response.status) && !controller.signal.aborted) {
        await response.body?.cancel()
        response = await fetch(url, options)
      }

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || ([502, 503, 504].includes(response.status)
          ? t.chatTimeout
          : `Chat failed (${response.status})`))
      }

      const data = await response.json()
      if (controller.signal.aborted) return
      if (autoSpeak && chatVisible.current) speak(data.answer, locales[locale].speech)
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: data.answer, locale, sources: data.sources ?? null,
          consensus: data.consensus ?? null, calculation: data.calculation },
      ])
      setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 50)
    } catch (err) {
      if (chatRequest.current === controller && (timedOut || !controller.signal.aborted)) {
        setChatError(timedOut ? t.chatTimeout : (err as Error).message)
      }
    } finally {
      window.clearTimeout(deadline)
      if (chatRequest.current === controller) {
        chatRequest.current = null
        setAsking(false)
      }
    }
  }

  async function loadForecastColumns(signal: AbortSignal) {
    if (!result) return
    setForecastColumnsError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/forecast/columns`, {
        method: 'POST',
        signal,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataset_id: result.dataset_id, date_mapping: result.date_mapping }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Could not load columns (${response.status})`)
      }
      const data = await response.json()
      if (signal.aborted) return
      setForecastColumns(data)
      if (data.numeric_columns?.length > 0) {
        setSelectedTarget(data.numeric_columns[0])
      }
    } catch (err) {
      if (!signal.aborted) setForecastColumnsError((err as Error).message)
    }
  }

  useEffect(() => {
    if (activeTab !== 'forecast' || !result || forecastColumns) return
    const controller = new AbortController()
    void loadForecastColumns(controller.signal)
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, result])

  async function handleRunForecast() {
    if (!result || !selectedTarget || forecastRequest.current) return
    const controller = new AbortController()
    forecastRequest.current = controller
    setForecasting(true)
    setForecastError(null)
    setForecastResult(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/forecast`, {
        method: 'POST',
        signal: controller.signal,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset_id: result.dataset_id, target_column: selectedTarget, periods: 5,
          date_mapping: result.date_mapping,
        }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Forecast failed (${response.status})`)
      }
      const data = await response.json()
      if (!controller.signal.aborted) setForecastResult(data)
    } catch (err) {
      if (!controller.signal.aborted) setForecastError((err as Error).message)
    } finally {
      if (forecastRequest.current === controller) {
        forecastRequest.current = null
        setForecasting(false)
      }
    }
  }

  async function handleRunAutoML() {
    if (!result || !automlTargetColumn) return
    setAutomlRunning(true)
    setAutomlError(null)
    setAutomlResult(null)
    setAutomlPredictInputs({})
    setAutomlPredictResult(null)
    setAutomlPredictError(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/automl/run`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset_id: result.dataset_id,
          target_column: automlTargetColumn,
          problem_type: automlProblemType === 'auto' ? null : automlProblemType,
          tune_hyperparameters: automlTuneHyperparameters,
        }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `AutoML run failed (${response.status})`)
      }
      setAutomlResult(await response.json())
      loadAutomlVersions()
    } catch (err) {
      setAutomlError((err as Error).message)
    } finally {
      setAutomlRunning(false)
    }
  }

  async function loadAutomlVersions() {
    if (!result) return
    setAutomlVersionsLoading(true)
    setAutomlVersionsError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(
        `${API_BASE_URL}/automl/versions?dataset_id=${encodeURIComponent(result.dataset_id)}`,
        { headers }
      )
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Could not load AutoML history (${response.status})`)
      }
      const body = await response.json()
      setAutomlVersions(body.versions)
    } catch (err) {
      setAutomlVersionsError((err as Error).message)
    } finally {
      setAutomlVersionsLoading(false)
    }
  }

  async function handleAutoMLPredict() {
    if (!automlResult?.model_id) return
    setAutomlPredicting(true)
    setAutomlPredictError(null)
    setAutomlPredictResult(null)

    try {
      const headers = await authHeader()
      // Numbers are sent as numbers (not strings) so the backend's numeric
      // imputer/scaler treat them correctly - a blank field is simply
      // omitted so the trained imputer fills it in, same as a missing
      // value anywhere else in this app.
      const row: Record<string, string | number> = {}
      for (const col of automlResult.feature_columns) {
        const raw = automlPredictInputs[col]
        if (raw === undefined || raw.trim() === '') continue
        const asNumber = Number(raw)
        row[col] = Number.isNaN(asNumber) ? raw : asNumber
      }

      const response = await fetch(`${API_BASE_URL}/automl/predict`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model_id: automlResult.model_id, rows: [row], explain: automlExplainPrediction }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Prediction failed (${response.status})`)
      }
      setAutomlPredictResult(await response.json())
    } catch (err) {
      setAutomlPredictError((err as Error).message)
    } finally {
      setAutomlPredicting(false)
    }
  }

  async function handleBatchPredict() {
    if (!automlResult?.model_id || !batchPredictFile) return
    setBatchPredicting(true)
    setBatchPredictError(null)

    try {
      const headers = await authHeader()
      const formData = new FormData()
      formData.append('model_id', automlResult.model_id)
      formData.append('file', batchPredictFile)

      const response = await fetch(`${API_BASE_URL}/automl/predict/csv`, {
        method: 'POST',
        headers, // no Content-Type here - the browser sets the correct multipart boundary for FormData
        body: formData,
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Batch prediction failed (${response.status})`)
      }

      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const disposition = response.headers.get('content-disposition') || ''
      const match = disposition.match(/filename="(.+)"/)
      a.download = match ? match[1] : 'predictions.csv'
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(url)
    } catch (err) {
      setBatchPredictError((err as Error).message)
    } finally {
      setBatchPredicting(false)
    }
  }

  async function handleDetectAnomalies() {
    if (!result) return
    setDetectingAnomalies(true)
    setAnomalyError(null)
    setAnomalyResult(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/automl/anomalies`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset_id: result.dataset_id,
          feature_columns: anomalyFeatureColumns.length > 0 ? anomalyFeatureColumns : null,
          contamination: anomalyContamination,
        }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Anomaly detection failed (${response.status})`)
      }
      setAnomalyResult(await response.json())
    } catch (err) {
      setAnomalyError((err as Error).message)
    } finally {
      setDetectingAnomalies(false)
    }
  }

  async function handleRunRootCause(includeAi = false) {
    if (!result || rootCauseRequest.current) return
    if (includeAi ? lastRootCausePayload.current?.dataset_id !== result.dataset_id : !rootCauseMetricColumn || !rootCauseDateColumn) return
    const controller = new AbortController()
    rootCauseRequest.current = controller
    setRootCauseRunning(true)
    setRootCauseError(null)
    if (!includeAi) setRootCauseResult(null)
    const segments = rootCauseSegmentColumns.filter((column) =>
      column !== rootCauseDateColumn && column !== rootCauseMetricColumn,
    )

    const payload = includeAi && lastRootCausePayload.current
      ? { ...lastRootCausePayload.current, include_ai_summary: true }
      : {
          dataset_id: result.dataset_id,
          metric_column: rootCauseMetricColumn,
          date_column: rootCauseDateColumn,
          date_format: result.date_mapping?.column === rootCauseDateColumn ? result.date_mapping.format : undefined,
          aggregation: rootCauseAggregation,
          direction: rootCauseDirection,
          segment_columns: segments.length ? segments : null,
        }
    const timeout = AbortSignal.timeout(45_000)
    const unavailable = includeAi
      ? 'The AI commentary service did not return a result. Your calculated results are still available. Try again below.'
      : 'Root Cause did not receive a result. Wait a moment and run the analysis again. Your selections are still here.'
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/root-cause/analyze`, {
        method: 'POST',
        signal: AbortSignal.any([controller.signal, timeout]),
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(typeof data?.detail === 'string' ? data.detail : unavailable)
      }
      if (!data?.period_before || !data?.period_after || !data?.business_summary || !Array.isArray(data.top_contributors)) {
        throw new Error(unavailable)
      }
      if (!controller.signal.aborted) {
        lastRootCausePayload.current = payload
        setRootCauseResult(data)
        if (includeAi && !data.ai_summary_available) setRootCauseError(unavailable)
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setRootCauseError(timeout.aborted || err instanceof TypeError ? unavailable : (err as Error).message)
      }
    } finally {
      if (rootCauseRequest.current === controller) {
        rootCauseRequest.current = null
        setRootCauseRunning(false)
      }
    }
  }

  function addScenarioAdjustmentRow() {
    setScenarioAdjustments((prev) => [...prev, { column: '', type: 'percent', value: '' }])
  }

  function removeScenarioAdjustmentRow(index: number) {
    setScenarioAdjustments((prev) => prev.filter((_, i) => i !== index))
  }

  function updateScenarioAdjustmentRow(index: number, patch: Partial<ScenarioAdjustmentRow>) {
    setScenarioAdjustments((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  async function handleRunScenario() {
    if (!result || !automlResult?.model_id) return
    const validAdjustments = scenarioAdjustments.filter((a) => a.column && a.value !== '')
    if (validAdjustments.length === 0) return

    setScenarioRunning(true)
    setScenarioError(null)
    setScenarioResult(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/scenario/simulate`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset_id: result.dataset_id,
          model_id: automlResult.model_id,
          adjustments: validAdjustments.map((a) => ({
            column: a.column,
            type: a.type,
            value: a.type === 'set' ? a.value : Number(a.value),
          })),
        }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Scenario simulation failed (${response.status})`)
      }
      setScenarioResult(await response.json())
    } catch (err) {
      setScenarioError((err as Error).message)
    } finally {
      setScenarioRunning(false)
    }
  }

  async function handleRunClustering() {
    if (!result) return
    setClustering(true)
    setClusterError(null)
    setClusterResult(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/automl/cluster`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset_id: result.dataset_id,
          feature_columns: clusterFeatureColumns.length > 0 ? clusterFeatureColumns : null,
          algorithm: clusterAlgorithm,
          eps: clusterDbscanEps,
          min_samples: clusterDbscanMinSamples,
        }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Clustering failed (${response.status})`)
      }
      setClusterResult(await response.json())
    } catch (err) {
      setClusterError((err as Error).message)
    } finally {
      setClustering(false)
    }
  }

  async function loadQualityReport() {
    if (!result) return
    setQualityLoading(true)
    setQualityError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/clean/quality`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataset_id: result.dataset_id }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Could not check data quality (${response.status})`)
      }
      setQualityReport(await response.json())
    } catch (err) {
      setQualityError((err as Error).message)
    } finally {
      setQualityLoading(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'clean' && result && !qualityReport && !qualityLoading) {
      loadQualityReport()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, result])

  useEffect(() => {
    if (activeTab === 'clean' && result) {
      loadCleaningVersions()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, result])

  useEffect(() => {
    if (activeTab === 'automl' && result) {
      loadAutomlVersions()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, result])

  async function handleApplyCleaning() {
    if (!result) return
    setCleaning(true)
    setCleanError(null)
    setCleanResult(null)
    setCleanDownloadError(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/clean/apply`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset_id: result.dataset_id,
          fill_missing: fillMissing,
          missing_strategy: missingStrategy,
          remove_duplicates: removeDuplicates,
          fix_types: fixTypes,
        }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Cleaning failed (${response.status})`)
      }
      setCleanResult(await response.json())
      loadCleaningVersions()
    } catch (err) {
      setCleanError((err as Error).message)
    } finally {
      setCleaning(false)
    }
  }

  async function handleDownloadCleaned(versionId?: string, versionNumber?: number) {
    if (!result) return
    setCleanDownloading(true)
    setCleanDownloadError(null)

    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/clean/download`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataset_id: result.dataset_id, version_id: versionId ?? null }),
      })

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Download failed (${response.status})`)
      }

      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const baseName = result.filename?.includes('.') ? result.filename.split('.').slice(0, -1).join('.') : result.filename || 'dataset'
      const suffix = versionNumber ? `_cleaned_v${versionNumber}` : '_cleaned'
      a.download = `${baseName}${suffix}.csv`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(url)
    } catch (err) {
      setCleanDownloadError((err as Error).message)
    } finally {
      setCleanDownloading(false)
    }
  }

  async function loadCleaningVersions() {
    if (!result) return
    setCleaningVersionsLoading(true)
    setCleaningVersionsError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(
        `${API_BASE_URL}/clean/versions?dataset_id=${encodeURIComponent(result.dataset_id)}`,
        { headers }
      )
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Could not load cleaning history (${response.status})`)
      }
      const body = await response.json()
      setCleaningVersions(body.versions)
    } catch (err) {
      setCleaningVersionsError((err as Error).message)
    } finally {
      setCleaningVersionsLoading(false)
    }
  }

  async function loadCorrelation() {
    if (!result) return
    setCorrelationLoading(true)
    setCorrelationError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/eda/correlation`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataset_id: result.dataset_id }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Could not load correlation (${response.status})`)
      }
      setCorrelation(await response.json())
    } catch (err) {
      setCorrelationError((err as Error).message)
    } finally {
      setCorrelationLoading(false)
    }
  }

  async function loadChartableColumns() {
    if (!result) return
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/eda/columns`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataset_id: result.dataset_id }),
      })
      if (!response.ok) return
      const data: ChartableColumns = await response.json()
      setChartableColumns(data)
      const firstCol = data.numeric_columns[0] || data.categorical_columns[0] || ''
      setSelectedChartColumn(firstCol)
    } catch {
      // non-critical - chart column picker just stays empty
    }
  }

  useEffect(() => {
    if (activeTab === 'eda' && result && !correlation && !correlationLoading) {
      loadCorrelation()
      loadChartableColumns()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, result])

  async function loadDistribution() {
    if (!result || !selectedChartColumn) return
    setDistributionLoading(true)
    setDistributionError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/eda/distribution`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataset_id: result.dataset_id, column: selectedChartColumn }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Could not load chart (${response.status})`)
      }
      setDistribution(await response.json())
    } catch (err) {
      setDistributionError((err as Error).message)
    } finally {
      setDistributionLoading(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'eda' && selectedChartColumn) {
      loadDistribution()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChartColumn])

  async function handleOpenDataset(id: string) {
    setOpeningId(id)
    setHistoryError(null)
    try {
      await openWorkspace(id)
    } catch (err) {
      setHistoryError((err as Error).message)
    } finally {
      setOpeningId(null)
    }
  }

  async function handleDeleteDataset(id: string) {
    setDeletingId(id)
    setHistoryError(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/datasets/${id}`, { method: 'DELETE', headers })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Could not delete dataset (${response.status})`)
      }
      setHistory((prev) => prev.filter((h) => h.id !== id))
      setRecentWorkspace((previous) => previous?.id === id ? null : previous)
      if (result?.dataset_id === id) {
        workspaceSave.current?.abort()
        workspaceSave.current = null
        setWorkspaceSaving(false)
        setWorkspaceSavedAt(null)
        setWorkspaceError('')
        setResult(null)
        resetDownstreamState()
      }
    } catch (err) {
      setHistoryError((err as Error).message)
    } finally {
      setDeletingId(null)
    }
  }

  const [copiedChart, setCopiedChart] = useState<string | null>(null)

  function handleShareChart(chart: VizChart, key: string) {
    const summary = `${chart.title}${chart.insight ? `\n${chart.insight}` : ''}`
    navigator.clipboard
      .writeText(summary)
      .then(() => {
        setCopiedChart(key)
        setTimeout(() => setCopiedChart((prev) => (prev === key ? null : prev)), 2000)
      })
      .catch(() => {})
  }

  async function handleGenerateChart(useNaturalLanguage: boolean) {
    if (!result) return
    setVizLoading(true)
    setVizError(null)
    setVizResult(null)
    try {
      const headers = await authHeader()
      const body: Record<string, unknown> = { dataset_id: result.dataset_id }
      if (useNaturalLanguage) {
        if (!vizNlRequest.trim()) {
          setVizError('Describe the chart you want first.')
          setVizLoading(false)
          return
        }
        body.nl_request = vizNlRequest.trim()
      } else {
        body.chart_type = vizChartType
        if (vizX) body.x = vizX
        if (vizY && !['histogram', 'heatmap'].includes(vizChartType)) body.y = vizY
      }

      const response = await fetch(`${API_BASE_URL}/viz/generate`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Chart generation failed (${response.status})`)
      }
      setVizResult(await response.json())
    } catch (err) {
      setVizError((err as Error).message)
    } finally {
      setVizLoading(false)
    }
  }

  async function handleGenerateDashboard() {
    if (!result || dashboardRequest.current) return
    const controller = new AbortController()
    dashboardRequest.current = controller
    const filters = {
      ...dashboardFilters,
      date_format: dashboardFilters.date_column === result.date_mapping?.column ? result.date_mapping?.format : undefined,
    }
    setDashboardLoading(true)
    setDashboardError(null)
    setDashboardFeedback('')
    setDashboardCharts(null)
    try {
      const headers = await authHeader()
      const response = await fetch(`${API_BASE_URL}/viz/dashboard`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ dataset_id: result.dataset_id, filters, recipes: dashboardPins.length ? dashboardPins : undefined }),
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.detail || `Dashboard generation failed (${response.status})`)
      }
      const data = await response.json()
      if (!controller.signal.aborted) {
        setDashboardCharts((data.charts as VizChart[]).map((chart) => ({ ...chart, filters })))
        setDashboardFeedback(data.row_count === 0 ? 'No rows match these filters.' : [
          `${Number(data.row_count).toLocaleString()} rows in this dashboard.`, ...(data.skipped ?? []),
        ].join(' '))
      }
    } catch (err) {
      if (!controller.signal.aborted) setDashboardError((err as Error).message)
    } finally {
      if (dashboardRequest.current === controller) {
        dashboardRequest.current = null
        setDashboardLoading(false)
      }
    }
  }

  async function loadPreviousDashboard(previousId: string) {
    const controller = new AbortController()
    if (dashboardRequest.current) return
    dashboardRequest.current = controller
    setDashboardLoading(true)
    setDashboardError(null)
    setDashboardFeedback('')
    try {
      const previous: SavedWorkspace | null = await apiFetch(`/datasets/${previousId}/workspace`, { signal: controller.signal })
      if (controller.signal.aborted) return
      const plan = previous?.state?.dashboardPlan
      if (!plan?.pins?.length) {
        setDashboardFeedback('The previous version has no saved pinned dashboard.')
        return
      }
      setDashboardPins(plan.pins.slice(0, 8))
      setDashboardFilters(plan.filters ?? {})
      setDashboardFeedback('Dashboard loaded. Build it to apply the saved filters to this version.')
    } catch (error) {
      if (!controller.signal.aborted) setDashboardError((error as Error).message)
    } finally {
      if (dashboardRequest.current === controller) {
        dashboardRequest.current = null
        setDashboardLoading(false)
      }
    }
  }

  function inspectChart(chart: VizChart, event: unknown) {
    const recipe = chartRecipe(chart)
    const selection = chartSelection(recipe, event)
    if (selection) setInspectedChart({ recipe, selection, filters: chart.filters })
  }

  function pinChart(chart: VizChart) {
    const recipe = chartRecipe(chart)
    setDashboardPins((pins) => pins.length >= 8 || pins.some((pin) => JSON.stringify(pin) === JSON.stringify(recipe))
      ? pins : [...pins, recipe])
  }

  const needsDataset = result ? undefined : 'datasetUnavailable'
  const needsTabular = result?.kind === 'document' ? 'datasetUnavailable' : needsDataset
  const needsEditing = canEdit ? undefined : 'readOnly'
  const canBuildReport = canEdit && result && result.kind !== 'document'
  function addToReport(item: Omit<ReportItem, 'id'>) {
    if (!canBuildReport || reportDraft.items.length >= maxReportItems) return
    setReportDraft((draft) => ({
      title: draft.title || `${result.filename} report`.slice(0, 120),
      items: [...draft.items, { ...item, id: crypto.randomUUID(),
        heading: item.heading.slice(0, 160), body: item.body.slice(0, 3000) }],
    }))
    setReportItemNotice('Added to report.')
  }

  const tabs: WorkspaceTool[] = [
    { id: 'home', group: 'primary' },
    { id: 'history', group: 'primary' },
    { id: 'reports', group: 'primary', disabled: needsEditing },
    { id: 'monitoring', group: 'primary' },
    { id: 'upload', group: 'dataTools', disabled: needsEditing },
    { id: 'profile', group: 'dataTools', disabled: needsDataset },
    { id: 'clean', group: 'dataTools', disabled: needsEditing ?? needsTabular },
    { id: 'eda', group: 'dataTools', disabled: needsTabular },
    { id: 'visualize', group: 'dataTools', disabled: needsTabular },
    { id: 'metrics', group: 'dataTools', disabled: needsTabular },
    { id: 'chat', group: 'analysisTools', disabled: needsDataset },
    { id: 'analysis', group: 'analysisTools', disabled: needsEditing ?? needsTabular },
    { id: 'root-cause', group: 'analysisTools', disabled: needsTabular },
    { id: 'forecast', group: 'analysisTools', disabled: needsTabular },
    { id: 'automl', group: 'analysisTools', disabled: needsEditing ?? needsTabular },
    { id: 'recommendations', group: 'analysisTools', disabled: needsTabular },
    { id: 'agent', group: 'analysisTools', disabled: needsEditing ?? needsDataset },
    { id: 'presentations', group: 'createTools', disabled: needsEditing },
    { id: 'report-builder', group: 'createTools', disabled: needsEditing ?? needsTabular },
    { id: 'meeting', group: 'createTools' },
    { id: 'email', group: 'createTools' },
    { id: 'usage', group: 'operationsTools' },
    { id: 'audit-logs', group: 'operationsTools' },
    ...(role === 'admin' ? [{ id: 'team', group: 'operationsTools' } as const] : []),
  ]
  const activeToolUnavailable = tabs.find((tool) => tool.id === activeTab)?.disabled === 'datasetUnavailable'

  return (
    <section className="nexus-layout">
      <WorkspaceNavigation items={tabs} active={activeTab} locale={locale} unreadAlerts={unreadAlerts} onSelect={onTabChange} />
      <div className="nexus-content">
        <header className="nexus-content-heading" data-home={activeTab === 'home'}>
          <h1 id="workspace-title" tabIndex={-1}>{activeTab === 'history' ? t.datasets : t[activeTab]}</h1>
          {(activeTab !== 'home' || result) && <div className="nexus-workspace-actions">
            {activeTab !== 'home' && <div className="nexus-dataset" title={result?.filename}>
              <span>{result ? t.activeDataset : t.noDataset}</span>
              {result && <strong>{result.filename}</strong>}
            </div>}
            {result && <button type="button" className="nexus-utility" disabled={workspaceSaving}
              onClick={() => void saveWorkspace()}>
              {workspaceSaving ? 'Saving…' : 'Save analysis'}
            </button>}
          </div>}
        </header>
        {workspaceError && <p className="nexus-warning" role="alert">{workspaceError}</p>}
        {workspaceSavedAt && !workspaceError && <p className="nexus-muted mt-2" role="status">
          Last saved {new Date(workspaceSavedAt).toLocaleString(locale)}
        </p>}
        {reportItemNotice && canBuildReport && (activeTab === 'chat' || activeTab === 'visualize' || activeTab === 'root-cause') &&
          <div className="nexus-workspace-actions mt-3">
            <p className="nexus-muted" role="status">{reportItemNotice} {reportDraft.items.length} of {maxReportItems} items.</p>
            <button type="button" className="nexus-utility" onClick={() => onTabChange('report-builder')}>{t['report-builder']}</button>
          </div>}

        {activeTab === 'home' && <WorkspaceHome
          locale={locale}
          canEdit={canEdit}
          activeDataset={result}
          savedWorkspace={recentWorkspace}
          datasets={history}
          datasetsLoading={historyLoading}
          datasetsError={historyError}
          workspaceLoading={recentWorkspaceLoading}
          opening={homeOpening}
          actionError={homeError}
          onImport={() => onTabChange('upload')}
          onHistory={() => onTabChange('history')}
          onReports={() => onTabChange('reports')}
          onRefreshDatasets={loadHistory}
          onOpen={openFromHome}
        />}

        {activeTab === 'reports' && canEdit && <div className="nexus-tool">
          {homeError && <p className="nexus-warning" role="alert">{homeError}</p>}
          <WorkspaceReports locale={locale} opening={homeOpening} onOpen={openFromHome}
            onBuildReport={canBuildReport ? () => onTabChange('report-builder') : undefined} />
        </div>}

        {activeToolUnavailable && <div className="nexus-tool">
          <p className="nexus-page-note">{t.datasetUnavailable}</p>
          <button type="button" className="nexus-primary justify-self-start" onClick={() => onTabChange(canEdit ? 'upload' : 'history')}>
            {canEdit ? t.upload : t.history}
          </button>
        </div>}

        {activeTab === 'upload' && <div className="nexus-tool">
          <p className="nexus-page-note">{canEdit ? t.help : t.readOnly}</p>
          {canEdit ? <ImportSource locale={locale} versionOf={versionTarget}
            onCancelVersion={() => { setVersionTarget(null); onTabChange('profile') }}
            onImport={(data) => {
              const copyDashboard = versionTarget?.id === result?.dataset_id
              loadImportedSource(data)
              if (copyDashboard) {
                setDashboardPins(dashboardPins)
                setDashboardFilters(dashboardFilters)
              }
            }} /> :
            <button className="nexus-primary justify-self-start" onClick={() => onTabChange('history')}>{t.history}</button>}
        </div>}

        {activeTab === 'team' && role === 'admin' && <TeamAccess locale={locale} />}
        {canEdit && activeTab === 'presentations' && <Presentations locale={locale} />}
        {canBuildReport && activeTab === 'report-builder' &&
          <ReportBuilder key={result.dataset_id} datasetId={result.dataset_id} draft={reportDraft} onChange={setReportDraft}
            onSave={(report) => {
              setReportContent(report)
              setReportEditingSummary(false)
              setReportError(null)
              setShowRejectForm(false)
              setShowVersionHistory(false)
              onTabChange('analysis')
            }} />}
        {result && result.kind !== 'document' && activeTab === 'metrics' && (
          <CustomMetrics key={result.dataset_id} datasetId={result.dataset_id} columns={result.columns ?? []}
            saved={result.custom_metrics ?? []} locale={locale} canEdit={canEdit}
            onSaved={(metrics) => setResult((current) => current?.dataset_id === result.dataset_id
              ? { ...current, custom_metrics: metrics } : current)} />
        )}

      {result && result.kind !== 'document' && activeTab === 'recommendations' && (
        <RecommendationEngine datasetId={result.dataset_id} columns={result.columns ?? []} />
      )}

      {activeTab === 'meeting' && <MeetingIntelligence />}

      {activeTab === 'email' && <EmailGenerator />}

      {activeTab === 'monitoring' && <LiveMonitoring canEdit={canEdit} onOpenAnalysis={openWorkspace} />}

      {activeTab === 'audit-logs' && <AuditLogs />}

      {/* ---------- Profile tab ---------- */}
      {result && activeTab === 'profile' && result.kind === 'document' && (
        <div className="space-y-6 py-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Type" value={(result.document_type || 'document').toUpperCase()} isText />
            {result.page_count != null && <Stat label="Pages" value={result.page_count} />}
            {result.paragraph_count != null && <Stat label="Paragraphs" value={result.paragraph_count} />}
            {result.width && result.height && <Stat label="Dimensions" value={`${result.width} × ${result.height}`} isText />}
            <Stat label="Words" value={result.word_count ?? 0} />
            <Stat
              label="Chunks indexed"
              value={result.chunks_ingested != null ? result.chunks_ingested : 'pending'}
              isText={result.chunks_ingested == null}
            />
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
              Extracted text preview
            </p>
            <p className="whitespace-pre-wrap text-sm text-slate-300">
              {result.text_preview || 'No preview available.'}
            </p>
          </div>

          {result.document_type === 'image' && !result.vision_used && (
            <p className="nexus-muted">This profile shows image dimensions. Enable image vision on the backend to extract visible text and describe image contents.</p>
          )}
          <DatasetReadiness key={result.dataset_id} dataset={result} locale={locale} canEdit={canEdit}
            onOpen={onTabChange} onCompare={openComparison} onDateMapping={updateDateMapping} />
        </div>
      )}

      {result && activeTab === 'profile' && result.kind !== 'document' && (
        <div className="space-y-6 py-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Stat label="Rows" value={result.row_count ?? 0} />
            <Stat label="Columns" value={result.column_count ?? 0} />
          </div>

          {result.import_timings && <details className="nexus-surface px-3 py-2">
            <summary className="cursor-pointer font-semibold">Import timing</summary>
            <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {([
                ['Preview round trip', result.import_timings.preview_ms],
                ['Signed file transfer', result.import_timings.transfer_ms],
                ['Confirm import round trip', result.import_timings.request_ms],
                ['Server preparation and profiling', result.import_timings.processing_ms],
                ['Server storage and indexing', result.import_timings.storage_ms],
              ] as const).map(([label, ms]) => ms != null && <div key={label}>
                <dt className="nexus-muted">{label}</dt><dd>{(ms / 1000).toFixed(2)} s</dd>
              </div>)}
            </dl>
          </details>}
          <DatasetVersions key={`versions-${result.dataset_id}`} datasetId={result.dataset_id} canEdit={canEdit} onOpenVersion={openWorkspace}
            onNewVersion={() => { setVersionTarget({ id: result.dataset_id, filename: result.filename }); onTabChange('upload') }} />
          <DatasetReadiness key={result.dataset_id} dataset={result} locale={locale} canEdit={canEdit}
            onOpen={onTabChange} onCompare={openComparison} onDateMapping={updateDateMapping} />

          <div className="rounded-xl border border-slate-800 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="text-left p-2">Column</th>
                  <th className="text-left p-2">Type</th>
                  <th className="text-left p-2">Missing</th>
                  <th className="text-left p-2">Unique</th>
                  <th className="text-left p-2">Mean / Min / Max</th>
                </tr>
              </thead>
              <tbody>
                {(result.columns ?? []).map((col) => (
                  <tr key={col.name} className="border-t border-slate-800">
                    <td className="p-2 font-medium">{col.name}</td>
                    <td className="p-2 text-slate-400">{result.date_mapping?.column === col.name ? 'Date (configured)' : col.dtype}</td>
                    <td className="p-2 text-slate-400">{col.missing_pct}%</td>
                    <td className="p-2 text-slate-400">{col.unique_count}</td>
                    <td className="p-2 text-slate-400">
                      {col.stats ? [col.stats.mean, col.stats.min, col.stats.max].map((value) => value ?? '—').join(' / ') : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <h3 className="text-sm font-medium mb-2 text-slate-400">Preview (first 10 rows)</h3>
            <DataPreviewTable key={result.dataset_id} label="Dataset preview"
              columns={(result.columns ?? []).map((column) => column.name)}
              rows={(result.preview_rows ?? []).map((row) => (result.columns ?? []).map((column) => row[column.name] ?? ''))} />
          </div>
          <DatasetRows key={`rows-${result.dataset_id}`} datasetId={result.dataset_id} />
        </div>
      )}

      {/* ---------- AI analysis tab ---------- */}
      {canEdit && result && result.kind !== 'document' && activeTab === 'analysis' && (
        <div className="space-y-4 py-6">
          <p className="nexus-page-note">Identify the dataset’s domain, then send it to the relevant specialists for analysis.</p>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <button
              onClick={handleDetectDomain}
              disabled={detecting}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium hover:bg-emerald-500 disabled:opacity-50"
            >
              {detecting ? 'Detecting...' : 'Detect Domain (AI)'}
            </button>

            {domainError && <ErrorBanner message={domainError} />}

            {domainResult && (
              <div className="rounded-xl border border-emerald-800 bg-emerald-950/30 p-4 space-y-3">
                <div>
                  <p className="text-sm text-slate-400">Primary domain</p>
                  <p className="text-2xl font-semibold text-emerald-400">{domainResult.primary_domain}</p>
                  <p className="text-xs text-slate-400 mt-1">
                    Routing confidence: {Math.round(domainResult.confidence * 100)}%
                  </p>
                  <p className="text-sm text-slate-300 mt-2">{domainResult.reasoning}</p>

                  {domainResult.secondary_domains.length > 0 && (
                    <p className="mt-3 text-sm text-slate-300">
                      <span className="text-slate-400">Also relevant: </span>
                      {domainResult.secondary_domains.join(', ')}
                    </p>
                  )}

                  {domainResult.tags.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {domainResult.tags.map((tag) => (
                        <span key={tag} className="rounded-full bg-emerald-900/50 px-2.5 py-1 text-xs text-emerald-200">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  onClick={handleRunAnalysis}
                  disabled={analyzing}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium hover:bg-indigo-500 disabled:opacity-50"
                >
                  {analyzing
                    ? 'Specialists are analyzing...'
                    : `Run collaborative analysis (${domainResult.agent_domains.join(' + ')})`}
                </button>
              </div>
            )}

            {agentError && <ErrorBanner message={agentError} />}
            {agentResult?.error && <ErrorBanner message={agentResult.error} />}

            {/* Report Agent */}
            {(reportContent || (agentResult && !agentResult.error)) && (
                <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-slate-100">Report Agent</p>
                      <p className="text-xs text-slate-400">
                        Review and export your analysis as PDF, Word, or PowerPoint.
                      </p>
                    </div>
                    {!reportContent && (
                      <button
                        onClick={handleGenerateReport}
                        disabled={reportGenerating}
                        className="rounded-lg bg-cyan-600 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {reportGenerating ? 'Drafting report…' : reportError ? 'Retry report generation' : 'Generate report'}
                      </button>
                    )}
                  </div>

                  {reportError && <ErrorBanner message={reportError} />}

                  {reportContent && (
                    <div className="mt-4 space-y-3 border-t border-slate-800 pt-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${
                              reportContent.approval_status === 'approved'
                                ? 'bg-emerald-950/40 text-emerald-300'
                                : reportContent.approval_status === 'rejected'
                                  ? 'bg-red-950/40 text-red-300'
                                  : 'bg-amber-950/40 text-amber-300'
                            }`}
                          >
                            {reportContent.approval_status === 'approved'
                              ? 'Approved'
                              : reportContent.approval_status === 'rejected'
                                ? 'Rejected'
                                : 'Pending approval'}
                          </span>
                          <span className="text-xs text-slate-500">Version {reportContent.version_number}</span>
                        </div>
                      </div>

                      {reportContent.composed && <div className="space-y-3">
                        <h3 className="text-lg font-semibold">{reportContent.title}</h3>
                        <ol className="grid gap-2">
                          {reportContent.sections.map((section, index) => <li key={index} className="nexus-surface space-y-2 p-3">
                            <h4 className="font-semibold">{section.heading}</h4>
                            {section.body && <p className="whitespace-pre-wrap text-sm text-slate-300">{section.body}</p>}
                            {section.image_base64 && <img className="w-full max-w-2xl rounded-lg"
                              src={`data:image/png;base64,${section.image_base64}`} alt={section.heading} />}
                          </li>)}
                        </ol>
                      </div>}
                      {(!reportContent.composed || reportContent.executive_summary || reportContent.approval_status === 'rejected') &&
                      <div className="rounded-lg bg-slate-950/60 p-3">
                        <div className="mb-1 flex items-center justify-between">
                          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                            Executive summary
                          </p>
                          <button
                            onClick={() => setReportEditingSummary((v) => !v)}
                            className="text-xs text-cyan-400 hover:text-cyan-300"
                          >
                            {reportEditingSummary ? 'Done editing' : 'Edit'}
                          </button>
                        </div>
                        {reportEditingSummary ? (
                          <textarea
                            value={reportContent.executive_summary}
                            onChange={(e) =>
                              setReportContent({
                                ...reportContent,
                                executive_summary: e.target.value,
                              })
                            }
                            rows={4}
                            className="w-full rounded-md border border-slate-700 bg-slate-900 p-2 text-sm text-slate-100 focus:border-cyan-600 focus:outline-none"
                          />
                        ) : (
                          <p className="text-sm text-slate-200">{reportContent.executive_summary}</p>
                        )}
                      </div>}

                      {/* Agent discussion panel */}
                      {reportContent.agent_collaboration_narrative && (
                        <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                          <button
                            onClick={() => setShowAgentDiscussion((v) => !v)}
                            className="flex w-full items-center justify-between text-left"
                          >
                            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                              How the agents reached this conclusion
                            </p>
                            <span className="text-xs text-cyan-400">
                              {showAgentDiscussion ? 'Hide' : 'Show'}
                            </span>
                          </button>
                          {showAgentDiscussion && (
                            <div className="mt-3 space-y-3">
                              <p className="text-sm text-slate-300">
                                {reportContent.agent_collaboration_narrative}
                              </p>
                              {reportContent.agent_timeline && reportContent.agent_timeline.length > 0 && (
                                <ol className="space-y-2 border-l border-slate-800 pl-4">
                                  {reportContent.agent_timeline.map((step, i) => (
                                    <li key={i} className="relative">
                                      <span className="absolute -left-[21px] top-1 h-2 w-2 rounded-full bg-cyan-500" />
                                      <p className="text-xs font-semibold text-cyan-300">
                                        {step.agent}
                                        <span className="ml-2 font-normal text-slate-500">{step.role}</span>
                                      </p>
                                      <p className="text-xs text-slate-400">{step.detail}</p>
                                    </li>
                                  ))}
                                </ol>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Chart previews */}
                      {reportContent.charts && reportContent.charts.length > 0 && (
                        <div>
                          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                            Charts included in this report
                          </p>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            {reportContent.charts.map((chart, i) => (
                              <div key={i} className="overflow-hidden rounded-lg border border-slate-800">
                                <img
                                  src={`data:image/png;base64,${chart.image_base64}`}
                                  alt={chart.title}
                                  className="w-full"
                                />
                                <p className="bg-slate-950/60 px-2 py-1 text-center text-[11px] text-slate-400">
                                  {chart.title}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* ---- Approval dashboard ---- */}
                      <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3 space-y-3">
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                          Approval
                        </p>

                        {reportContent.approval_status === 'pending' && !showRejectForm && (
                          <div className="flex flex-wrap gap-2">
                            <button
                              onClick={handleApproveReport}
                              disabled={reportActionLoading !== null}
                              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {reportActionLoading === 'approve' ? 'Approving…' : 'Approve'}
                            </button>
                            <button
                              onClick={() => setShowRejectForm(true)}
                              disabled={reportActionLoading !== null}
                              className="rounded-lg border border-red-800 px-4 py-2 text-sm font-medium text-red-300 hover:bg-red-950/40 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              Reject
                            </button>
                          </div>
                        )}

                        {reportContent.approval_status === 'pending' && showRejectForm && (
                          <div className="space-y-2">
                            <textarea
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Why is this report being rejected?"
                              rows={3}
                              className="w-full rounded-md border border-red-900 bg-slate-900 p-2 text-sm text-slate-100 focus:border-red-600 focus:outline-none"
                            />
                            <div className="flex flex-wrap gap-2">
                              <button
                                onClick={handleRejectReport}
                                disabled={reportActionLoading !== null || !rejectReason.trim()}
                                className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {reportActionLoading === 'reject' ? 'Submitting…' : 'Submit rejection'}
                              </button>
                              <button
                                onClick={() => {
                                  setShowRejectForm(false)
                                  setRejectReason('')
                                }}
                                className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}

                        {reportContent.approval_status === 'rejected' && (
                          <div className="space-y-3">
                            {reportContent.rejection_reason && (
                              <p className="rounded-md border border-red-900 bg-red-950/30 p-2 text-xs text-red-200">
                                <span className="font-semibold">Reason: </span>
                                {reportContent.rejection_reason}
                              </p>
                            )}
                            <div className="flex flex-wrap gap-2">
                              {agentResult && !agentResult.error && <button
                                onClick={handleGenerateReport}
                                disabled={reportGenerating || reportActionLoading !== null}
                                className="rounded-lg bg-cyan-600 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {reportGenerating ? 'Regenerating…' : 'Regenerate report'}
                              </button>}
                              <button
                                onClick={handleResubmitReport}
                                disabled={reportActionLoading !== null}
                                className="rounded-lg border border-cyan-700 px-4 py-2 text-sm font-medium text-cyan-300 hover:bg-cyan-950/40 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {reportActionLoading === 'resubmit'
                                  ? 'Resubmitting…'
                                  : 'Resubmit edited summary for approval'}
                              </button>
                            </div>
                          </div>
                        )}

                        {reportContent.approval_status === 'approved' && (
                          <div className="flex flex-wrap gap-2">
                            <button
                              onClick={() => handleDownloadReport('pdf')}
                              disabled={reportDownloading !== null}
                              className="rounded-lg border border-cyan-700 px-4 py-2 text-sm font-medium text-cyan-300 hover:bg-cyan-950/40 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {reportDownloading === 'pdf' ? 'Downloading…' : 'Download PDF'}
                            </button>
                            <button
                              onClick={() => handleDownloadReport('docx')}
                              disabled={reportDownloading !== null}
                              className="rounded-lg border border-cyan-700 px-4 py-2 text-sm font-medium text-cyan-300 hover:bg-cyan-950/40 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {reportDownloading === 'docx' ? 'Downloading…' : 'Download Word'}
                            </button>
                            <button
                              onClick={() => handleDownloadReport('pptx')}
                              disabled={reportDownloading !== null}
                              className="nexus-primary"
                            >
                              {reportDownloading === 'pptx' ? t.load : t.powerPoint}
                            </button>
                          </div>
                        )}
                      </div>

                      {/* ---- Version history ---- */}
                      <div className="rounded-lg border border-slate-800 bg-slate-950/40">
                        <button
                          onClick={() => {
                            const next = !showVersionHistory
                            setShowVersionHistory(next)
                            if (next) handleLoadVersionHistory()
                          }}
                          className="flex w-full items-center justify-between px-3 py-2 text-left"
                        >
                          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                            Version history
                          </p>
                          <span className="text-xs text-cyan-400">{showVersionHistory ? 'Hide' : 'Show'}</span>
                        </button>
                        {showVersionHistory && (
                          <div className="space-y-2 border-t border-slate-800 p-3">
                            {versionsLoading && <p className="text-xs text-slate-500">Loading…</p>}
                            {!versionsLoading && reportVersions.length === 0 && (
                              <p className="text-xs text-slate-500">No versions yet.</p>
                            )}
                            {reportVersions.map((v) => (
                              <button
                                key={v.id}
                                onClick={() => setReportContent(v)}
                                className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-slate-900 ${
                                  v.id === reportContent.id ? 'bg-slate-900' : ''
                                }`}
                              >
                                <span className="text-slate-300">Version {v.version_number}</span>
                                <span
                                  className={`rounded-full px-2 py-0.5 font-medium ${
                                    v.approval_status === 'approved'
                                      ? 'bg-emerald-950/40 text-emerald-300'
                                      : v.approval_status === 'rejected'
                                        ? 'bg-red-950/40 text-red-300'
                                        : 'bg-amber-950/40 text-amber-300'
                                  }`}
                                >
                                  {v.approval_status}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
            )}

            {agentResult && !agentResult.error && (
              <div className="space-y-4">
                {/* Key AI recommendation callout */}
                {agentResult.recommendation && (
                  <div className="rounded-xl border border-cyan-800/60 bg-cyan-950/20 p-4">
                    <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-cyan-300">
                      Key AI recommendation
                    </p>
                    <p className="text-sm text-slate-100">{agentResult.recommendation}</p>
                  </div>
                )}

                {/* Stat cards */}
                {agentResult.key_metrics && agentResult.key_metrics.length > 0 && (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {agentResult.key_metrics.slice(0, 4).map((metric, i) => {
                      const { value, unit, label } = parseMetricCard(metric)
                      return (
                        <div
                          key={i}
                          className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-center"
                        >
                          <div className="mx-auto mb-2 flex h-8 w-8 items-center justify-center rounded-full bg-slate-800 text-cyan-300">
                            {STAT_ICONS[i % STAT_ICONS.length]}
                          </div>
                          <p className="text-xl font-semibold text-white">
                            {value}
                            {unit && (
                              <span className="ml-1 text-xs font-medium text-slate-400">{unit}</span>
                            )}
                          </p>
                          <p className="mt-1 text-xs text-slate-400">{label}</p>
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* AI executive summary, tabbed per specialist */}
                {agentResult.specialist_reports && agentResult.specialist_reports.length > 0 && (
                  <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                    <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
                      AI executive summary
                    </p>
                    <div className="mb-3 flex flex-wrap gap-2 border-b border-slate-800 pb-3">
                      {agentResult.specialist_reports.map((report) => {
                        const domain = report.domain
                        const defaultDomain = agentResult.specialist_reports[0].domain
                        const isActive = (activeSpecialistTab ?? defaultDomain) === domain
                        return (
                          <button
                            key={domain}
                            onClick={() => setActiveSpecialistTab(domain)}
                            className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                              isActive
                                ? 'bg-cyan-600 text-white'
                                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                            }`}
                          >
                            {domain} Analysis
                          </button>
                        )
                      })}
                    </div>
                    {(() => {
                      const defaultDomain = agentResult.specialist_reports[0].domain
                      const active =
                        agentResult.specialist_reports.find(
                          (r) => r.domain === (activeSpecialistTab ?? defaultDomain)
                        ) ?? agentResult.specialist_reports[0]
                      if (!active) return null
                      return active.error ? (
                        <p className="text-sm text-amber-300">{active.error}</p>
                      ) : (
                        <div className="space-y-2">
                          <p className="text-sm text-slate-200">{active.summary}</p>
                          {active.recommendation && (
                            <p className="text-sm text-indigo-300">{active.recommendation}</p>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                )}

                {/* System routing & execution details (visual plan + review) */}
                {(agentResult.plan || agentResult.review || agentResult.security || agentResult.traces) && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/40">
                    <button
                      onClick={() => setShowSystemDetails((v) => !v)}
                      className="flex w-full items-center justify-between px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-400 hover:text-slate-200"
                    >
                      <span>System routing &amp; execution details (plan &amp; review)</span>
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        className={`h-4 w-4 transition-transform ${showSystemDetails ? 'rotate-180' : ''}`}
                      >
                        <path
                          d="M6 9l6 6 6-6"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>

                    {showSystemDetails && (
                      <div className="space-y-4 border-t border-slate-800 p-4">
                        <div className="grid gap-4 lg:grid-cols-2">
                          {/* Panel A: routing flow, icon-first, minimal text */}
                          {agentResult.plan && agentResult.plan.length > 0 && (
                            <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4">
                              <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-cyan-300">
                                Routing plan
                              </p>
                              <div className="flex flex-wrap items-center gap-2">
                                <div className="flex flex-col items-center gap-1">
                                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-800 text-cyan-300">
                                    <DatasetIcon />
                                  </div>
                                  <span className="text-[10px] text-slate-500">Source</span>
                                </div>
                                {agentResult.plan.map((step) => (
                                  <div key={step.step} className="flex items-center gap-2">
                                    <ArrowIcon />
                                    <div className="flex flex-col items-center gap-1">
                                      <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-800 text-cyan-300">
                                        {domainIcon(step.agent)}
                                      </div>
                                      <span className="text-[10px] font-medium text-slate-300">
                                        {step.agent}
                                      </span>
                                    </div>
                                  </div>
                                ))}
                                <ArrowIcon />
                                <div className="flex flex-col items-center gap-1">
                                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-800 text-indigo-300">
                                    <OrchestratorIcon />
                                  </div>
                                  <span className="text-[10px] text-slate-500">Manager</span>
                                </div>
                              </div>
                            </div>
                          )}

                          {/* Panel B: validation, badge chips instead of sentences */}
                          {(agentResult.review || agentResult.security) && (
                            <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-4">
                              <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-emerald-300">
                                Validation
                              </p>
                              <div className="flex flex-wrap gap-2">
                                {agentResult.review && (
                                  <span
                                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                                      agentResult.review.approved
                                        ? 'bg-emerald-900/50 text-emerald-300'
                                        : 'bg-amber-900/50 text-amber-300'
                                    }`}
                                  >
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${
                                        agentResult.review.approved ? 'bg-emerald-400' : 'bg-amber-400'
                                      }`}
                                    />
                                    Quality: <span className="capitalize">{agentResult.review.overall_quality}</span>
                                  </span>
                                )}
                                {agentResult.security && (
                                  <span
                                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                                      agentResult.security.safe_to_show
                                        ? 'bg-emerald-900/50 text-emerald-300'
                                        : 'bg-amber-900/50 text-amber-300'
                                    }`}
                                  >
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${
                                        agentResult.security.safe_to_show ? 'bg-emerald-400' : 'bg-amber-400'
                                      }`}
                                    />
                                    Risk: <span className="capitalize">{agentResult.security.risk_level}</span>
                                  </span>
                                )}
                                {!agentResult.review?.issues?.length && !agentResult.security?.findings?.length && (
                                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-900/50 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
                                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                    No issues found
                                  </span>
                                )}
                              </div>
                              {(agentResult.review?.issues?.length || agentResult.security?.findings?.length) ? (
                                <ul className="mt-3 space-y-1.5 text-[11px] text-amber-300">
                                  {agentResult.review?.issues?.map((issue, i) => (
                                    <li key={`ri-${i}`} className="flex items-start gap-1.5">
                                      <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-amber-400" />
                                      {issue}
                                    </li>
                                  ))}
                                  {agentResult.security?.findings?.map((f, i) => (
                                    <li key={`sf-${i}`} className="flex items-start gap-1.5">
                                      <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-amber-400" />
                                      {f}
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                            </div>
                          )}
                        </div>

                        {agentResult.traces && agentResult.traces.length > 0 && (
                          <div>
                            <p className="mb-3 text-sm font-medium text-slate-300">Agent traces</p>
                            <div className="max-h-64 overflow-y-auto pr-1">
                              {agentResult.traces.map((t, i) => {
                                const isLast = i === agentResult.traces!.length - 1
                                const dotColor = t.error
                                  ? 'bg-red-400'
                                  : t.action === 'completed' || t.action === 'finished'
                                    ? 'bg-emerald-400'
                                    : 'bg-cyan-400'
                                const actionLabel = t.action.replace(/_/g, ' ')
                                const time = new Date(t.timestamp * 1000).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  second: '2-digit',
                                })
                                return (
                                  <div key={i} className="relative flex gap-3 pb-4 last:pb-0">
                                    {!isLast && (
                                      <span className="absolute left-[5px] top-3 h-full w-px bg-slate-800" />
                                    )}
                                    <span
                                      className={`relative z-10 mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${dotColor}`}
                                    />
                                    <div className="flex flex-1 items-center justify-between gap-2 text-xs">
                                      <span>
                                        <span className="font-medium text-cyan-300">{t.agent}</span>
                                        <span className="ml-1.5 capitalize text-slate-400">{actionLabel}</span>
                                        {t.error && <span className="ml-1.5 text-red-400">— {t.error}</span>}
                                      </span>
                                      <span className="shrink-0 text-[10px] text-slate-600">{time}</span>
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        )}

                        <button
                          onClick={() => setShowSystemDetails(false)}
                          className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-800 bg-slate-900/60 py-2 text-xs font-semibold uppercase tracking-wide text-slate-400 hover:text-slate-200"
                        >
                          Close system details (plan &amp; review)
                          <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 rotate-180">
                            <path
                              d="M6 9l6 6 6-6"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------- Multi-Agent tab (live orchestration) ---------- */}
      {canEdit && result && activeTab === 'agent' && (
        <div className="space-y-4 py-6">
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm font-semibold text-slate-100">Multi-Agent Analysis</p>
              {(agentStreamEvents.length > 0 || agentStreamResult) && (
                <button
                  onClick={handleExportAgentTranscript}
                  className="shrink-0 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  Export transcript
                </button>
              )}
            </div>
            <p className="mb-3 text-xs text-slate-400">
              Ask a question in plain English. The Manager Agent plans the work, delegates
              to specialists, and shows its progress live as it happens.
            </p>
            <textarea
              value={agentQuery}
              onChange={(e) => setAgentQuery(e.target.value)}
              rows={2}
              placeholder="e.g. Why did revenue drop, and what should we do about it?"
              className="w-full rounded-md border border-slate-700 bg-slate-950 p-2 text-sm text-slate-100 focus:border-cyan-600 focus:outline-none"
            />
            <button
              onClick={handleRunAgentStream}
              disabled={agentStreamRunning || !agentQuery.trim()}
              className="mt-2 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {agentStreamRunning ? 'Running…' : 'Run'}
            </button>
          </div>

          {agentStreamRunning && <div className="flex items-center justify-between gap-3">
            <p role="status">{agentStreamEvents[agentStreamEvents.length - 1]?.message || 'Opening the workflow and reading your dataset...'}</p>
            <button type="button" className="underline" onClick={() => {
              agentRequest.current?.abort()
              setAgentCancelled(true)
            }}>Cancel workflow</button>
          </div>}
          {agentCancelled && !agentStreamRunning && <p role="status">Workflow cancelled.</p>}
          {agentStreamError && <ErrorBanner message={agentStreamError} />}

          {agentStreamEvents.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
                Live progress
              </p>
              <ol className="space-y-2">
                {agentStreamEvents.map((event, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm">
                    <span className="mt-0.5 w-4 shrink-0 text-center">
                      {agentEventIcon(event.type)}
                    </span>
                    <div>
                      <span className="font-medium text-slate-200">{event.agent}</span>
                      <span className="ml-2 text-slate-400">{event.message}</span>
                    </div>
                  </li>
                ))}
                {agentStreamRunning && (
                  <li className="flex items-center gap-2 text-sm text-slate-500">
                    <span className="w-4 text-center">⟳</span>
                    <span>working…</span>
                  </li>
                )}
              </ol>
            </div>
          )}

          {agentStreamResult && (
            <div className="rounded-xl border border-cyan-800 bg-cyan-950/20 p-4">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-cyan-400">
                Final Answer
              </p>
              {agentStreamResult.result?.summary && (
                <p className="text-sm text-slate-100">{agentStreamResult.result.summary}</p>
              )}
              {agentStreamResult.result?.recommendation && (
                <p className="mt-2 text-sm text-slate-300">
                  <span className="font-medium text-slate-200">Recommendation: </span>
                  {agentStreamResult.result.recommendation}
                </p>
              )}
              {agentStreamResult.result?.key_metrics && agentStreamResult.result.key_metrics.length > 0 && (
                <ul className="mt-2 list-inside list-disc text-sm text-slate-300">
                  {agentStreamResult.result.key_metrics.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              )}
              {agentStreamResult.result?.specialist_reports && agentStreamResult.result.specialist_reports.length > 0 && (
                <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                  <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
                    Specialist breakdown
                  </p>
                  <div className="mb-3 flex flex-wrap gap-2 border-b border-slate-800 pb-3">
                    {agentStreamResult.result.specialist_reports.map((report) => {
                      const domain = report.domain
                      const defaultDomain = agentStreamResult.result.specialist_reports![0].domain
                      const isActive = (activeSpecialistTab ?? defaultDomain) === domain
                      return (
                        <button
                          key={domain}
                          type="button"
                          onClick={() => setActiveSpecialistTab(domain)}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                            isActive
                              ? 'bg-cyan-600 text-white'
                              : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                          }`}
                        >
                          {domain}
                        </button>
                      )
                    })}
                  </div>
                  {(() => {
                    const reports = agentStreamResult.result.specialist_reports!
                    const defaultDomain = reports[0].domain
                    const active = reports.find((r) => r.domain === (activeSpecialistTab ?? defaultDomain)) ?? reports[0]
                    if (!active) return null
                    return active.error ? (
                      <p className="text-sm text-amber-300">{active.error}</p>
                    ) : (
                      <div className="space-y-2">
                        {active.summary && <p className="text-sm text-slate-200">{active.summary}</p>}
                        {active.key_metrics && active.key_metrics.length > 0 && (
                          <ul className="list-inside list-disc text-sm text-slate-300">
                            {active.key_metrics.map((m, i) => (
                              <li key={i}>{m}</li>
                            ))}
                          </ul>
                        )}
                        {active.recommendation && (
                          <p className="text-sm text-indigo-300">{active.recommendation}</p>
                        )}
                      </div>
                    )
                  })()}
                </div>
              )}
              {agentStreamResult.result?.data_summary && (
                <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/40">
                  <button
                    type="button"
                    onClick={() => setShowFullDataSummary((v) => !v)}
                    className="flex w-full items-center justify-between px-4 py-3 text-xs font-semibold uppercase tracking-wide text-slate-400 hover:text-slate-200"
                  >
                    <span>Full dataset statistics (exact, computed - not the AI's summary)</span>
                    <span>{showFullDataSummary ? '−' : '+'}</span>
                  </button>
                  {showFullDataSummary && (
                    <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap border-t border-slate-800 px-4 py-3 text-xs leading-relaxed text-slate-300">
                      {agentStreamResult.result.data_summary}
                    </pre>
                  )}
                </div>
              )}
              <p className="mt-3 text-xs text-slate-500">
                Status: {agentStreamResult.status}
                {agentStreamResult.result?.participating_agents && agentStreamResult.result.participating_agents.length > 0 &&
                  ` · Agents: ${agentStreamResult.result.participating_agents.join(', ')}`}
              </p>
            </div>
          )}
        </div>
      )}

      {/* ---------- Chat tab ---------- */}
      {result && activeTab === 'chat' && (
        <div className="space-y-4 py-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {result.kind !== 'document' && <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={verifyCalculation} disabled={asking}
                onChange={(event) => setVerifyCalculation(event.target.checked)} />
              Show calculation
            </label>}
            {'speechSynthesis' in window && (
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input type="checkbox" checked={autoSpeak} onChange={(event) => {
                  setAutoSpeak(event.target.checked)
                  if (!event.target.checked) window.speechSynthesis.cancel()
                }} />
                {t.autoSpeak}
              </label>
            )}
            {messages.length > 0 && (
              <button
                onClick={handleExportChatTranscript}
                className="shrink-0 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                Export transcript
              </button>
            )}
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 flex flex-col h-[420px]">
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {messages.length === 0 && (
                <p className="text-sm text-slate-400">{t.question}</p>
              )}
              {messages.map((msg, i) => (
                <div
                  key={i}
                  className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${
                    msg.role === 'user' ? 'ml-auto bg-blue-600 text-white' : 'bg-slate-800 text-slate-200'
                  }`}
                >
                  {msg.content}
                  {msg.calculation && <CalculationEvidence data={msg.calculation} datasetId={result.dataset_id} locale={locale} />}
                  {msg.role === 'assistant' && result.kind !== 'document' && !msg.calculation && messages[i - 1]?.role === 'user' &&
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-300">
                      <span>AI summary</span>
                      <button type="button" className="nexus-utility" disabled={asking}
                        onClick={() => void askQuestion(messages[i - 1].content, messages, true)}>Verify calculation</button>
                    </div>}
                  {msg.role === 'assistant' && canBuildReport && <button type="button" className="nexus-utility mt-2"
                    disabled={reportDraft.items.length >= maxReportItems}
                    onClick={() => addToReport({
                      heading: messages[i - 1]?.content ?? 'Dataset finding',
                      body: msg.calculation ? `${msg.content}\nCalculation: ${msg.calculation.formula}\nRows used: ${msg.calculation.total.used_rows}`
                        : `AI summary\n${msg.content}`,
                    })}>Add to report</button>}
                  {msg.role === 'assistant' && 'speechSynthesis' in window && (
                    <button className="ml-2 text-xs font-medium text-cyan-300" type="button"
                      onClick={() => speak(msg.content, locales[msg.locale ?? locale].speech)}>{t.read}</button>
                  )}
                  {msg.role === 'assistant' && msg.sources && msg.sources.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-slate-700 pt-2">
                      <span className="text-xs font-medium text-slate-400">Sources:</span>
                      {msg.sources.map((s) => (
                        <button
                          key={s.excerpt_number}
                          type="button"
                          onClick={() => setActiveSource(s)}
                          title={s.preview}
                          className="rounded-full border border-cyan-700/60 bg-cyan-900/30 px-2 py-0.5 text-xs font-medium text-cyan-300 transition hover:border-cyan-500 hover:bg-cyan-800/40 hover:text-cyan-200"
                        >
                          [Excerpt {s.excerpt_number}]
                        </button>
                      ))}
                    </div>
                  )}
                  {msg.role === 'assistant' && msg.consensus && (
                    <div className="mt-2 border-t border-slate-700 pt-2 text-xs text-slate-400">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>Confidence: {Math.round(msg.consensus.confidence * 100)}%</span>
                        {msg.consensus.models_used.length > 0 && (
                          <span>Models: {msg.consensus.models_used.join(', ')}</span>
                        )}
                        {msg.consensus.contradictions.length > 0 && (
                          <span className="text-amber-400">
                            {msg.consensus.contradictions.length} contradiction
                            {msg.consensus.contradictions.length === 1 ? '' : 's'} found
                          </span>
                        )}
                        {msg.consensus.synthesis_notes.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedReasoning((prev) => {
                                const next = new Set(prev)
                                next.has(i) ? next.delete(i) : next.add(i)
                                return next
                              })
                            }
                            className="font-medium text-cyan-400 hover:text-cyan-300"
                          >
                            {expandedReasoning.has(i) ? 'Hide reasoning' : 'Show reasoning'}
                          </button>
                        )}
                      </div>
                      {expandedReasoning.has(i) && msg.consensus.synthesis_notes.length > 0 && (
                        <ul className="mt-1.5 list-inside list-disc space-y-0.5 text-slate-500">
                          {msg.consensus.synthesis_notes.map((note, n) => (
                            <li key={n}>{note}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {asking && (
                <div role="status" className="max-w-[85%] rounded-xl px-3 py-2 text-sm bg-slate-800 text-slate-400">{t.thinking}</div>
              )}
              <div ref={chatEndRef} />
            </div>

            <form onSubmit={(event) => { event.preventDefault(); void askQuestion(question) }} className="border-t border-slate-800 p-3 flex flex-wrap gap-2">
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                aria-label={t.question}
                placeholder={t.question}
                maxLength={1000}
                disabled={asking}
                className="min-w-[9rem] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500 disabled:opacity-50"
              />
              {!localSpeech && voice.supported && (
                <button className="nexus-utility" type="button" disabled={asking} aria-pressed={voice.listening}
                  onClick={() => {
                    setChatError(null)
                    voice.toggle(
                      (transcript) => setQuestion((current) => [current.trim(), transcript.trim()].filter(Boolean).join(' ').slice(0, 1000)),
                      () => setChatError(t.voiceError),
                    )
                  }}>{voice.listening ? t.stop : t.mic}</button>
              )}
              <button
                type="submit"
                disabled={asking || transcribing || voice.listening || !question.trim()}
                className="nexus-primary"
              >
                {t.ask}
              </button>
              {localSpeech && <LocalVoice onBusy={setTranscribing} key={JSON.stringify([locale, result.dataset_id])} locale={locale} disabled={asking || voice.listening}
                onText={text => {
                  setChatError(null)
                  setQuestion(current => [current.trim(), text].filter(Boolean).join(' ').slice(0, 1000))
                }} />}
            </form>
          </div>

          {chatError && <div className="space-y-2">
            <ErrorBanner message={chatError} />
            {messages[messages.length - 1]?.role === 'user' && <button type="button" className="nexus-utility" disabled={asking}
              onClick={() => void askQuestion(messages[messages.length - 1].content, messages.slice(0, -1), retryVerification.current)}>Retry question</button>}
          </div>}
        </div>
      )}

      {/* ---------- Forecast tab ---------- */}
      {result && result.kind !== 'document' && activeTab === 'forecast' && (
        <div className="space-y-4 py-6">
          <p className="nexus-page-note">Estimate future values for a numeric column using a linear trend fitted to your data.</p>

          {forecastColumnsError && <ErrorBanner message={forecastColumnsError} />}

          {forecastColumns && (
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <label className="text-sm text-slate-400">Column to forecast:</label>
                <select
                  value={selectedTarget}
                  onChange={(e) => setSelectedTarget(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500"
                >
                  {forecastColumns.numeric_columns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleRunForecast}
                  disabled={forecasting || !selectedTarget}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {forecasting ? 'Training model...' : 'Run Forecast'}
                </button>
              </div>

              {forecastColumns.date_column && (
                <p className="text-xs text-slate-500">
                  Using "{forecastColumns.date_column}" as the time axis.
                </p>
              )}
            </div>
          )}

          {forecastError && <ErrorBanner message={forecastError} />}

          {forecastResult && (
            <div className="rounded-xl border border-blue-800 bg-blue-950/30 p-4 space-y-4">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Stat label="Trend" value={forecastResult.trend} isText />
                <Stat label="R\u00b2 fit" value={forecastResult.r2_score} />
                <Stat label="Avg error" value={forecastResult.mean_absolute_error} />
              </div>

              <p className="text-xs text-slate-400">{forecastResult.note}</p>

              <div>
                <h4 className="text-sm font-medium text-slate-300 mb-2">
                  Predicted next {forecastResult.forecast.length} periods ({forecastResult.x_axis_label})
                </h4>
                <div className="rounded-xl border border-slate-800 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-900 text-slate-400">
                      <tr>
                        <th className="text-left p-2">Period</th>
                        <th className="text-left p-2">Predicted {forecastResult.target_column}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {forecastResult.forecast.map((row) => (
                        <tr key={row.period} className="border-t border-slate-800">
                          <td className="p-2 text-slate-400">{row.period}</td>
                          <td className="p-2 font-medium text-blue-300">{row.predicted}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ---------- AutoML tab (Phase 5) ---------- */}
      {canEdit && result && result.kind !== 'document' && activeTab === 'automl' && (
        <div className="space-y-4 py-6">
          <p className="nexus-page-note">Train and compare models, find groups in your data, or check for anomalies.</p>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setAutomlMode('train')}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                automlMode === 'train' ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              Supervised (train &amp; compare)
            </button>
            <button
              onClick={() => setAutomlMode('cluster')}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                automlMode === 'cluster' ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              Clustering (find groups)
            </button>
            <button
              onClick={() => setAutomlMode('anomaly')}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                automlMode === 'anomaly' ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              Anomaly detection
            </button>
            <button
              onClick={() => setAutomlMode('scenario')}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                automlMode === 'scenario' ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              Scenario simulator
            </button>
          </div>

          {automlMode === 'train' && (
          <>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:flex-wrap">
              <label className="text-sm text-slate-400">Target column:</label>
              <select
                value={automlTargetColumn}
                onChange={(e) => setAutomlTargetColumn(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500"
              >
                <option value="">Select a column...</option>
                {(result.columns ?? []).map((col) => (
                  <option key={col.name} value={col.name}>
                    {col.name} ({col.dtype})
                  </option>
                ))}
              </select>

              <label className="text-sm text-slate-400">Problem type:</label>
              <select
                value={automlProblemType}
                onChange={(e) => setAutomlProblemType(e.target.value as typeof automlProblemType)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500"
              >
                <option value="auto">Auto-detect</option>
                <option value="classification">Classification</option>
                <option value="regression">Regression</option>
              </select>

              <label className="flex items-center gap-2 text-sm text-slate-400">
                <input
                  type="checkbox"
                  checked={automlTuneHyperparameters}
                  onChange={(e) => setAutomlTuneHyperparameters(e.target.checked)}
                  className="rounded border-slate-600"
                />
                Tune hyperparameters (slower, searches for better settings)
              </label>

              <button
                onClick={handleRunAutoML}
                disabled={automlRunning || !automlTargetColumn}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {automlRunning ? 'Training models...' : 'Run AutoML'}
              </button>
            </div>
          </div>

          {automlError && <ErrorBanner message={automlError} />}

          {automlResult && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="Problem type" value={automlResult.problem_type} isText />
                <Stat label="Best model" value={automlResult.best_model_name} isText />
                <Stat label="Rows used" value={automlResult.n_rows_used} />

                <Stat label="Rows dropped" value={automlResult.n_rows_dropped} />
              </div>

              {(automlResult.warnings.length > 0 || automlResult.class_imbalance) && (
                <div className="rounded-xl border border-amber-800 bg-amber-950/30 p-4 space-y-1.5">
                  <h4 className="text-sm font-semibold text-amber-300">Data quality notes</h4>
                  <ul className="list-inside list-disc text-sm text-amber-200/90">
                    {automlResult.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="rounded-xl border border-slate-800 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-900 text-slate-400">
                    <tr>
                      <th className="text-left p-2">Model</th>
                      <th className="text-left p-2">
                        CV {automlResult.primary_metric} (mean ± std)
                      </th>
                      <th className="text-left p-2">Test metrics</th>
                      <th className="text-left p-2">Fit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {automlResult.models.map((m) => (
                      <tr
                        key={m.name}
                        className={`border-t border-slate-800 ${
                          m.name === automlResult.best_model_name ? 'bg-blue-950/30' : ''
                        }`}
                      >
                        <td className="p-2 font-medium text-slate-200">
                          {m.name}
                          {m.name === automlResult.best_model_name && (
                            <span className="ml-2 rounded-full bg-blue-600 px-2 py-0.5 text-xs text-white">
                              Best
                            </span>
                          )}
                          {m.tuned_params && (
                            <span
                              className="ml-2 rounded-full bg-slate-700 px-2 py-0.5 text-xs text-slate-200"
                              title={Object.entries(m.tuned_params).map(([k, v]) => `${k}=${v}`).join(', ')}
                            >
                              Tuned
                            </span>
                          )}
                        </td>
                        <td className="p-2 text-slate-300">
                          {Number.isFinite(m.cv_score_mean) ? `${m.cv_score_mean} ± ${m.cv_score_std}` : '—'}
                        </td>
                        <td className="p-2 text-slate-400">
                          {'error' in m.test_metrics
                            ? String(m.test_metrics.error)
                            : Object.entries(m.test_metrics)
                                .map(([k, v]) => `${k}: ${v}`)
                                .join(' · ')}
                        </td>
                        <td className="p-2">
                          {m.fit_diagnosis === 'overfitting' && (
                            <span className="text-amber-400" title={`Train score: ${m.train_score}`}>
                              Overfitting
                            </span>
                          )}
                          {m.fit_diagnosis === 'underfitting' && (
                            <span className="text-red-400" title={`Train score: ${m.train_score}`}>
                              Underfitting
                            </span>
                          )}
                          {m.fit_diagnosis === 'good_fit' && (
                            <span className="text-emerald-400" title={`Train score: ${m.train_score}`}>
                              Good fit
                            </span>
                          )}
                          {!m.fit_diagnosis && <span className="text-slate-600">—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
                <h4 className="mb-2 text-sm font-medium text-slate-300">
                  Top features (SHAP importance)
                </h4>
                {automlResult.shap_importances.length > 0 ? (
                  <div className="space-y-1.5">
                    {automlResult.shap_importances.map((f) => {
                      const maxImportance = automlResult.shap_importances[0].importance || 1
                      const widthPct = Math.max(4, Math.round((f.importance / maxImportance) * 100))
                      return (
                        <div key={f.feature} className="flex items-center gap-2 text-xs">
                          <span className="w-40 truncate text-slate-400">{f.feature}</span>
                          <div className="h-2 flex-1 rounded-full bg-slate-800">
                            <div
                              className="h-2 rounded-full bg-cyan-500"
                              style={{ width: `${widthPct}%` }}
                            />
                          </div>
                          <span className="w-16 text-right text-slate-500">{f.importance}</span>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    {automlResult.shap_unavailable_reason || 'No feature importance available.'}
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-blue-800 bg-blue-950/30 p-4 space-y-2">
                <h4 className="text-sm font-semibold text-blue-300">Business summary</h4>
                <p className="text-sm text-slate-200">{automlResult.business_summary.summary}</p>
                {automlResult.business_summary.key_metrics.length > 0 && (
                  <ul className="list-inside list-disc text-sm text-slate-300">
                    {automlResult.business_summary.key_metrics.map((k, i) => (
                      <li key={i}>{k}</li>
                    ))}
                  </ul>
                )}
                {automlResult.business_summary.recommendation && (
                  <p className="text-sm text-indigo-300">{automlResult.business_summary.recommendation}</p>
                )}
              </div>

              {automlResult.model_id && (
                <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
                  <h4 className="text-sm font-medium text-slate-300">
                    Predict on a new row with the best model ({automlResult.best_model_name})
                  </h4>
                  <p className="text-xs text-slate-500">
                    Leave a field blank to let the model fill it in the same way it handled missing
                    values during training.
                  </p>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {automlResult.feature_columns.map((col) => (
                      <div key={col} className="flex flex-col gap-1">
                        <label className="text-xs text-slate-400">{col}</label>
                        <input
                          type="text"
                          value={automlPredictInputs[col] ?? ''}
                          onChange={(e) =>
                            setAutomlPredictInputs((prev) => ({ ...prev, [col]: e.target.value }))
                          }
                          className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-blue-500"
                        />
                      </div>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-400">
                    <input
                      type="checkbox"
                      checked={automlExplainPrediction}
                      onChange={(e) => setAutomlExplainPrediction(e.target.checked)}
                      className="rounded border-slate-600"
                    />
                    Explain this prediction (which features pushed it up or down)
                  </label>
                  <button
                    onClick={handleAutoMLPredict}
                    disabled={automlPredicting}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {automlPredicting ? 'Predicting...' : 'Predict'}
                  </button>

                  {automlPredictError && <ErrorBanner message={automlPredictError} />}

                  {automlPredictResult && (
                    <div className="rounded-lg border border-emerald-800 bg-emerald-950/30 p-3 text-sm">
                      <p className="text-emerald-300">
                        Prediction: <span className="font-semibold">{String(automlPredictResult.predictions[0])}</span>
                      </p>
                      {automlPredictResult.probabilities && (
                        <ul className="mt-1 text-xs text-emerald-200/80">
                          {Object.entries(automlPredictResult.probabilities[0]).map(([cls, prob]) => (
                            <li key={cls}>
                              {cls}: {(prob * 100).toFixed(1)}%
                            </li>
                          ))}
                        </ul>
                      )}
                      {automlPredictResult.explanations && automlPredictResult.explanations[0] && (
                        <div className="mt-2 border-t border-emerald-800/50 pt-2">
                          {automlPredictResult.explanations[0].unavailable_reason ? (
                            <p className="text-xs text-slate-500">
                              {automlPredictResult.explanations[0].unavailable_reason}
                            </p>
                          ) : (
                            <>
                              <p className="mb-1 text-xs font-medium text-emerald-200">
                                Why this prediction:
                              </p>
                              <div className="space-y-1">
                                {automlPredictResult.explanations[0].explanation.map((f) => (
                                  <div key={f.feature} className="flex items-center gap-2 text-xs">
                                    <span className="w-32 truncate text-slate-400">{f.feature}</span>
                                    <span className={f.impact >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                                      {f.impact >= 0 ? '▲' : '▼'} {Math.abs(f.impact).toFixed(4)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {automlResult.model_id && (
                <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
                  <h4 className="text-sm font-medium text-slate-300">Batch predict from a CSV</h4>
                  <p className="text-xs text-slate-500">
                    Upload a CSV of new rows - get the same file back with a `prediction` column
                    (and probabilities, for classification) appended.
                  </p>
                  <input
                    type="file"
                    accept=".csv"
                    onChange={(e) => setBatchPredictFile(e.target.files?.[0] ?? null)}
                    className="block w-full text-xs text-slate-400 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-800 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-200 hover:file:bg-slate-700"
                  />
                  <button
                    onClick={handleBatchPredict}
                    disabled={batchPredicting || !batchPredictFile}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {batchPredicting ? 'Predicting...' : 'Predict & download CSV'}
                  </button>
                  {batchPredictError && <ErrorBanner message={batchPredictError} />}
                </div>
              )}
            </div>
          )}
          </>
          )}

          {automlMode === 'cluster' && (
          <>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <p className="text-sm text-slate-400">
              {clusterAlgorithm === 'kmeans' && 'KMeans chooses a cluster count automatically using silhouette score.'}
              {clusterAlgorithm === 'hierarchical' && 'Hierarchical clustering uses Ward linkage and chooses a cluster count automatically using silhouette score.'}
              {clusterAlgorithm === 'dbscan' && 'DBSCAN groups nearby points using eps and minimum samples; eps uses standardized feature units, and points outside dense groups are reported as noise.'}
              {' '}No target column needed.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                Clustering algorithm
                <select
                  value={clusterAlgorithm}
                  onChange={(event) => {
                    const value = event.target.value
                    if (value === 'kmeans' || value === 'dbscan' || value === 'hierarchical') {
                      setClusterAlgorithm(value)
                      setClusterResult(null)
                      setClusterError(null)
                    }
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
                >
                  <option value="kmeans">KMeans</option>
                  <option value="dbscan">DBSCAN</option>
                  <option value="hierarchical">Hierarchical</option>
                </select>
              </label>
              {clusterAlgorithm === 'dbscan' && (
                <>
                  <label className="flex flex-col gap-1 text-xs text-slate-400">
                    Epsilon (eps)
                    <input
                      type="number"
                      min="0.001"
                      step="any"
                      value={clusterDbscanEps}
                      onChange={(event) => setClusterDbscanEps(Number(event.target.value))}
                      className="w-32 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-slate-400">
                    Minimum samples
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={clusterDbscanMinSamples}
                      onChange={(event) => setClusterDbscanMinSamples(Number(event.target.value))}
                      className="w-32 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
                    />
                  </label>
                </>
              )}
            </div>
            <div className="flex flex-col gap-2">
              <label className="text-sm text-slate-400">
                Feature columns (leave all unchecked to use every numeric column):
              </label>
              <div className="flex flex-wrap gap-2">
                {(result.columns ?? [])
                  .filter((col) => col.dtype.toLowerCase() === 'numeric')
                  .map((col) => {
                    const checked = clusterFeatureColumns.includes(col.name)
                    return (
                      <button
                        key={col.name}
                        type="button"
                        onClick={() =>
                          setClusterFeatureColumns((prev) =>
                            checked ? prev.filter((c) => c !== col.name) : [...prev, col.name]
                          )
                        }
                        className={`rounded-full px-3 py-1 text-xs font-medium ${
                          checked ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {col.name}
                      </button>
                    )
                  })}
              </div>
            </div>
            <button
              onClick={handleRunClustering}
              disabled={
                clustering ||
                (clusterAlgorithm === 'dbscan' &&
                  (!Number.isFinite(clusterDbscanEps) ||
                    clusterDbscanEps <= 0 ||
                    !Number.isInteger(clusterDbscanMinSamples) ||
                    clusterDbscanMinSamples < 1))
              }
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {clustering ? 'Clustering...' : 'Run clustering'}
            </button>
          </div>

          {clusterError && <ErrorBanner message={clusterError} />}

          {clusterResult && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-5">
                <Stat
                  label="Algorithm"
                  value={
                    clusterResult.algorithm === 'dbscan'
                      ? 'DBSCAN'
                      : clusterResult.algorithm === 'hierarchical'
                        ? 'Hierarchical'
                        : 'KMeans'
                  }
                  isText
                />
                <Stat label="Clusters found" value={clusterResult.n_clusters} />
                <Stat
                  label={clusterResult.algorithm === 'dbscan' ? 'Silhouette (non-noise)' : 'Silhouette score'}
                  value={clusterResult.silhouette_score ?? 'n/a'}
                  isText={clusterResult.silhouette_score === null}
                />
                <Stat label="Noise points" value={clusterResult.noise_count} />
                <Stat label="Features used" value={clusterResult.feature_columns.length} />
              </div>

              <div className="rounded-xl border border-slate-800 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-900 text-slate-400">
                    <tr>
                      <th className="text-left p-2">Cluster</th>
                      <th className="text-left p-2">Size</th>
                      {clusterResult.feature_columns.map((col) => (
                        <th key={col} className="text-left p-2">
                          {col} (mean)
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(clusterResult.cluster_profiles).map(([clusterId, profile]) => (
                      <tr key={clusterId} className="border-t border-slate-800">
                        <td className="p-2 font-medium text-slate-200">
                          {clusterId === '-1' ? 'Noise' : `Cluster ${clusterId}`}
                        </td>
                        <td className="p-2 text-slate-300">{clusterResult.cluster_sizes[clusterId]}</td>
                        {clusterResult.feature_columns.map((col) => (
                          <td key={col} className="p-2 text-slate-400">
                            {profile[col]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          </>
          )}

          {automlMode === 'anomaly' && (
          <>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <p className="text-sm text-slate-400">
              Flags unusual/outlier rows with IsolationForest - a sibling to Clustering, but
              finds the rows that DON'T fit any group well instead of grouping similar rows
              together. No target column needed.
            </p>
            <div className="flex flex-col gap-2">
              <label className="text-sm text-slate-400">
                Feature columns (leave all unchecked to use every numeric column):
              </label>
              <div className="flex flex-wrap gap-2">
                {(result.columns ?? [])
                  .filter((col) => col.dtype.toLowerCase() === 'numeric')
                  .map((col) => {
                    const checked = anomalyFeatureColumns.includes(col.name)
                    return (
                      <button
                        key={col.name}
                        type="button"
                        onClick={() =>
                          setAnomalyFeatureColumns((prev) =>
                            checked ? prev.filter((c) => c !== col.name) : [...prev, col.name]
                          )
                        }
                        className={`rounded-full px-3 py-1 text-xs font-medium ${
                          checked ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {col.name}
                      </button>
                    )
                  })}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <label className="text-sm text-slate-400">
                Expected anomaly rate: {Math.round(anomalyContamination * 100)}%
              </label>
              <input
                type="range"
                min={1}
                max={30}
                value={Math.round(anomalyContamination * 100)}
                onChange={(e) => setAnomalyContamination(Number(e.target.value) / 100)}
                className="w-40"
              />
            </div>
            <button
              onClick={handleDetectAnomalies}
              disabled={detectingAnomalies}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {detectingAnomalies ? 'Detecting...' : 'Detect anomalies'}
            </button>
          </div>

          {anomalyError && <ErrorBanner message={anomalyError} />}

          {anomalyResult && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Stat label="Rows analyzed" value={anomalyResult.n_rows_analyzed} />
                <Stat label="Anomalies found" value={anomalyResult.n_anomalies} />
                <Stat label="Anomaly rate" value={`${Math.round(anomalyResult.anomaly_rate * 100)}%`} isText />
              </div>

              {anomalyResult.anomalies.length > 0 && (
                <div className="rounded-xl border border-slate-800 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-900 text-slate-400">
                      <tr>
                        <th className="text-left p-2">Row</th>
                        <th className="text-left p-2">Anomaly score</th>
                        {anomalyResult.feature_columns.map((col) => (
                          <th key={col} className="text-left p-2">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {anomalyResult.anomalies.map((a) => (
                        <tr key={a.row_index} className="border-t border-slate-800">
                          <td className="p-2 font-medium text-slate-200">{a.row_index}</td>
                          <td className="p-2 text-amber-400">{a.anomaly_score}</td>
                          {anomalyResult.feature_columns.map((col) => (
                            <td key={col} className="p-2 text-slate-400">
                              {a.values[col]}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {anomalyResult.anomalies_truncated && (
                    <p className="p-2 text-xs text-slate-500">
                      Showing the {anomalyResult.anomalies.length} most anomalous rows.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
          </>
          )}

          {automlMode === 'scenario' && (
          <>
          {!automlResult?.model_id ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-sm text-slate-400">
                Train a model first in "Supervised" mode - the scenario simulator uses that trained
                model to predict outcomes of hypothetical changes.
              </p>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <p className="text-sm text-slate-400">
                What happens to <span className="text-slate-200">{automlResult.target_column}</span> if
                you change a feature? Uses the trained {automlResult.best_model_name} model to compare a
                baseline prediction against one with your adjustment(s) applied.
              </p>

              {scenarioAdjustments.map((row, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <select
                    value={row.column}
                    onChange={(e) => updateScenarioAdjustmentRow(i, { column: e.target.value })}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-blue-500"
                  >
                    <option value="">Select column...</option>
                    {(result.columns ?? [])
                      .filter((col) => col.name !== automlResult.target_column)
                      .map((col) => (
                        <option key={col.name} value={col.name}>
                          {col.name}
                        </option>
                      ))}
                  </select>
                  <select
                    value={row.type}
                    onChange={(e) => updateScenarioAdjustmentRow(i, { type: e.target.value as ScenarioAdjustmentRow['type'] })}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-blue-500"
                  >
                    <option value="percent">% change</option>
                    <option value="absolute">+/- amount</option>
                    <option value="set">Set to value</option>
                  </select>
                  <input
                    type="text"
                    value={row.value}
                    onChange={(e) => updateScenarioAdjustmentRow(i, { value: e.target.value })}
                    placeholder={row.type === 'percent' ? 'e.g. 10' : row.type === 'absolute' ? 'e.g. 5' : 'new value'}
                    className="w-32 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-blue-500"
                  />
                  {scenarioAdjustments.length > 1 && (
                    <button
                      onClick={() => removeScenarioAdjustmentRow(i)}
                      className="text-xs text-slate-500 hover:text-red-400"
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}

              <button
                onClick={addScenarioAdjustmentRow}
                className="text-xs font-medium text-cyan-400 hover:text-cyan-300"
              >
                + Add another adjustment
              </button>

              <div>
                <button
                  onClick={handleRunScenario}
                  disabled={scenarioRunning}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {scenarioRunning ? 'Simulating...' : 'Run scenario'}
                </button>
              </div>

              {scenarioError && <ErrorBanner message={scenarioError} />}

              {scenarioResult && (
                <div className="space-y-3 border-t border-slate-800 pt-3">
                  <p className="text-xs text-slate-500">
                    Simulated across {scenarioResult.n_rows_simulated} rows:{' '}
                    {scenarioResult.adjustments
                      .map((a) => `${a.column} ${a.type === 'percent' ? `${a.value}%` : a.type === 'absolute' ? `+${a.value}` : `= ${a.value}`}`)
                      .join(', ')}
                  </p>

                  {scenarioResult.outcome_type === 'numeric' ? (
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                      <Stat label="Baseline" value={scenarioResult.baseline_mean ?? 0} />
                      <Stat label="Scenario" value={scenarioResult.scenario_mean ?? 0} />
                      <Stat label="Change" value={scenarioResult.delta ?? 0} />
                      <Stat
                        label="% change"
                        value={scenarioResult.pct_change !== null ? `${scenarioResult.pct_change}%` : 'n/a'}
                        isText
                      />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="rounded-xl border border-slate-800 p-3">
                        <p className="mb-1 text-xs font-medium text-slate-400">Baseline distribution</p>
                        {Object.entries(scenarioResult.baseline_distribution).map(([cls, pct]) => (
                          <p key={cls} className="text-xs text-slate-300">
                            {cls}: {(pct * 100).toFixed(1)}%
                          </p>
                        ))}
                      </div>
                      <div className="rounded-xl border border-slate-800 p-3">
                        <p className="mb-1 text-xs font-medium text-slate-400">Scenario distribution</p>
                        {Object.entries(scenarioResult.scenario_distribution).map(([cls, pct]) => (
                          <p key={cls} className="text-xs text-slate-300">
                            {cls}: {(pct * 100).toFixed(1)}%
                          </p>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="rounded-xl border border-blue-800 bg-blue-950/30 p-4 space-y-2">
                    <h4 className="text-sm font-semibold text-blue-300">Business summary</h4>
                    <p className="text-sm text-slate-200">{scenarioResult.business_summary.summary}</p>
                    {scenarioResult.business_summary.key_metrics.length > 0 && (
                      <ul className="list-inside list-disc text-sm text-slate-300">
                        {scenarioResult.business_summary.key_metrics.map((k, i) => (
                          <li key={i}>{k}</li>
                        ))}
                      </ul>
                    )}
                    {scenarioResult.business_summary.recommendation && (
                      <p className="text-sm text-indigo-300">{scenarioResult.business_summary.recommendation}</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
          </>
          )}

          {automlVersionsError && <ErrorBanner message={automlVersionsError} />}

          {automlVersionsLoading && automlVersions.length === 0 && (
            <p className="text-xs text-slate-500">Loading AutoML history...</p>
          )}

          {automlVersions.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <h4 className="mb-2 text-sm font-medium text-slate-300">
                Run history ({automlVersions.length} run{automlVersions.length === 1 ? '' : 's'})
              </h4>
              <div className="divide-y divide-slate-800">
                {automlVersions.map((v) => (
                  <div key={v.id} className="flex flex-wrap items-center justify-between gap-1 py-2 text-sm">
                    <div>
                      <span className="font-medium text-slate-200">Run {v.version_number}</span>
                      <span className="ml-2 text-xs text-slate-500">
                        {new Date(v.created_at).toLocaleString()} &middot; {v.problem_type} on "{v.target_column}"
                        &middot; best: {v.best_model_name}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Past runs show metrics only - a trained model can only be used for new predictions for
                1 hour after training, so older runs can't be re-predicted on without running again.
              </p>
            </div>
          )}
        </div>
      )}

      {/* ---------- Root Cause Analysis tab ---------- */}
      {result && result.kind !== 'document' && activeTab === 'root-cause' && (
        <div className="space-y-4 py-6">
          <div aria-label="Comparison mode" role="group" className="flex flex-wrap gap-2">
            <button type="button" className={selectedRootCauseMode === 'groups' ? 'nexus-primary' : 'nexus-utility'}
              aria-pressed={selectedRootCauseMode === 'groups'} onClick={() => setRootCauseMode('groups')}>
              Compare runs or versions
            </button>
            <button type="button" className={selectedRootCauseMode === 'dates' ? 'nexus-primary' : 'nexus-utility'}
              aria-pressed={selectedRootCauseMode === 'dates'} onClick={() => openComparison('dates')}>
              Compare date periods
            </button>
          </div>
          {selectedRootCauseMode === 'groups' ?
            <GroupComparison key={result.dataset_id} datasetId={result.dataset_id} columns={result.columns ?? []}
              savedMetrics={result.custom_metrics ?? []} locale={locale} /> :
            <div className="space-y-4">
              <p className="nexus-page-note">Split the date range in half to see which segments contributed to a metric change.</p>
              <form className="nexus-tool__form grid gap-4" onSubmit={(event) => {
                event.preventDefault()
                void handleRunRootCause()
              }}>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                    Metric
                    <select className="w-full min-w-0" required value={rootCauseMetricColumn}
                      onChange={(event) => setRootCauseMetricColumn(event.target.value)}>
                      <option value="">Choose a numeric column</option>
                      {(result.columns ?? []).filter((col) => col.dtype === 'numeric').map((col) => (
                        <option key={col.name} value={col.name}>{col.name}</option>
                      ))}
                    </select>
                  </label>
                  <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                    Date column
                    <select className="w-full min-w-0" required value={rootCauseDateColumn}
                      onChange={(event) => setRootCauseDateColumn(event.target.value)}>
                      <option value="">Choose a date column</option>
                      {(result.columns ?? []).map((col) => (
                        <option key={col.name} value={col.name}>
                          {col.name} ({result.date_mapping?.column === col.name ? 'configured date' : col.dtype})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {!suggestedDateColumn && (
                  <p className="text-sm text-amber-300">
                    No date column detected. If your dates are stored as text, set the format in Data Profile.
                  </p>
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                    Aggregation
                    <select className="w-full min-w-0" value={rootCauseAggregation}
                      onChange={(event) => setRootCauseAggregation(event.target.value as 'sum' | 'mean')}>
                      <option value="sum">Sum</option>
                      <option value="mean">Average</option>
                    </select>
                  </label>
                  <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                    Look for
                    <select className="w-full min-w-0" value={rootCauseDirection}
                      onChange={(event) => setRootCauseDirection(event.target.value as 'decrease' | 'increase')}>
                      <option value="decrease">Drivers of a decrease</option>
                      <option value="increase">Drivers of an increase</option>
                    </select>
                  </label>
                </div>
                <details className="nexus-surface px-3 py-2">
                  <summary className="cursor-pointer text-sm font-medium">Segment columns (optional)</summary>
                  <p className="nexus-muted my-2">Leave the selection empty to detect segments automatically.</p>
                  <div className="flex flex-wrap gap-2">
                    {(result.columns ?? []).filter((col) =>
                      col.name !== rootCauseMetricColumn && col.name !== rootCauseDateColumn,
                    ).map((col) => {
                      const checked = rootCauseSegmentColumns.includes(col.name)
                      return (
                        <button key={col.name} type="button" aria-pressed={checked}
                          className={checked ? 'nexus-primary' : 'nexus-utility'}
                          onClick={() => setRootCauseSegmentColumns((prev) =>
                            checked ? prev.filter((name) => name !== col.name) : [...prev, col.name],
                          )}>
                          {col.name}
                        </button>
                      )
                    })}
                  </div>
                </details>
                <button type="submit" className="nexus-primary justify-self-start"
                  disabled={rootCauseRunning || !rootCauseMetricColumn || !rootCauseDateColumn}>
                  {rootCauseRunning ? 'Analyzing…' : 'Find root cause'}
                </button>
              </form>

          {rootCauseError && <ErrorBanner message={rootCauseError} />}

          {rootCauseResult && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label={`Before (${rootCauseResult.period_before.start})`} value={rootCauseResult.overall_before} />
                <Stat label={`After (${rootCauseResult.period_after.start})`} value={rootCauseResult.overall_after} />
                <Stat label="Change" value={rootCauseResult.overall_change} />
                <Stat
                  label="% change"
                  value={rootCauseResult.overall_pct_change !== null ? `${rootCauseResult.overall_pct_change}%` : 'n/a'}
                  isText
                />
              </div>

              {rootCauseResult.comparison_evidence?.before && rootCauseResult.comparison_evidence?.after &&
                <details className="nexus-surface space-y-3 p-3">
                  <summary className="cursor-pointer font-semibold">Compare supporting rows</summary>
                  <div className="grid min-w-0 gap-3 lg:grid-cols-2">
                    <div className="min-w-0">
                      <p className="text-sm">Before</p>
                      <CalculationEvidence key={`${rootCauseResult.period_before.start}-${rootCauseResult.metric_column}`}
                        data={rootCauseResult.comparison_evidence.before} datasetId={result.dataset_id} locale={locale} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm">After</p>
                      <CalculationEvidence key={`${rootCauseResult.period_after.start}-${rootCauseResult.metric_column}`}
                        data={rootCauseResult.comparison_evidence.after} datasetId={result.dataset_id} locale={locale} />
                    </div>
                  </div>
                </details>}

              {rootCauseResult.warnings.length > 0 && (
                <div className="rounded-xl border border-amber-800 bg-amber-950/30 p-4">
                  <ul className="list-inside list-disc text-sm text-amber-200/90">
                    {rootCauseResult.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {rootCauseResult.top_contributors.length > 0 && (
                <div className="rounded-xl border border-slate-800 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-900 text-slate-400">
                      <tr>
                        <th className="text-left p-2">Column</th>
                        <th className="text-left p-2">Segment</th>
                        <th className="text-left p-2">Before</th>
                        <th className="text-left p-2">After</th>
                        <th className="text-left p-2">Delta</th>
                        <th className="text-left p-2">% of total change</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rootCauseResult.top_contributors.map((c, i) => (
                        <tr key={i} className={`border-t border-slate-800 ${i === 0 ? 'bg-blue-950/30' : ''}`}>
                          <td className="p-2 text-slate-400">{c.segment_column}</td>
                          <td className="p-2 font-medium text-slate-200">{c.segment_value}</td>
                          <td className="p-2 text-slate-400">{c.before}</td>
                          <td className="p-2 text-slate-400">{c.after}</td>
                          <td className={`p-2 ${c.delta < 0 ? 'text-red-400' : 'text-emerald-400'}`}>{c.delta}</td>
                          <td className="p-2 text-slate-400">
                            {c.contribution_pct !== null ? `${c.contribution_pct}%` : 'n/a'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="rounded-xl border border-blue-800 bg-blue-950/30 p-4 space-y-2">
                <h4 className="text-sm font-semibold text-blue-300">Business summary</h4>
                <button type="button" className="text-sm underline" disabled={rootCauseRunning}
                  onClick={() => void handleRunRootCause(true)}>
                  {rootCauseRunning ? 'Preparing commentary...' : 'Generate AI commentary'}
                </button>
                <p className="text-sm text-slate-200">{rootCauseResult.business_summary.summary}</p>
                {rootCauseResult.business_summary.key_metrics.length > 0 && (
                  <ul className="list-inside list-disc text-sm text-slate-300">
                    {rootCauseResult.business_summary.key_metrics.map((k, i) => (
                      <li key={i}>{k}</li>
                    ))}
                  </ul>
                )}
                {rootCauseResult.business_summary.recommendation && (
                  <p className="text-sm text-indigo-300">{rootCauseResult.business_summary.recommendation}</p>
                )}
                {canBuildReport && <button type="button" className="nexus-utility"
                  disabled={reportDraft.items.length >= maxReportItems}
                  onClick={() => addToReport({
                    heading: `${rootCauseResult.metric_column} period comparison`,
                    body: [
                      `${rootCauseResult.period_before.start} to ${rootCauseResult.period_before.end}: ${rootCauseResult.overall_before}`,
                      `${rootCauseResult.period_after.start} to ${rootCauseResult.period_after.end}: ${rootCauseResult.overall_after}`,
                      `Change: ${rootCauseResult.overall_change}`,
                      rootCauseResult.business_summary.summary,
                    ].join('\n'),
                  })}>Add to report</button>}
              </div>
            </div>
          )}
            </div>
          }
        </div>
      )}

      {/* ---------- Clean Data tab ---------- */}
      {canEdit && result && result.kind !== 'document' && activeTab === 'clean' && (
        <div className="space-y-4 py-6">
          {qualityLoading && <p className="text-sm text-slate-400">Checking data quality...</p>}
          {qualityError && <ErrorBanner message={qualityError} />}

          <QualityReview key={result.dataset_id} datasetId={result.dataset_id} columns={result.columns ?? []}
            onSaved={(cleaned) => {
              setCleanResult(cleaned)
              setCleanError(null)
              setCleanDownloadError(null)
              void loadCleaningVersions()
            }} />

          {qualityReport && (
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm text-slate-400">Data quality score</p>
                <p className="text-2xl font-semibold text-white">{qualityReport.quality_score}/100</p>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Rows" value={qualityReport.row_count} />
                <Stat label="Duplicates" value={qualityReport.duplicate_rows} />
                <Stat label="Columns w/ missing" value={Object.keys(qualityReport.missing_values).length} />
                <Stat label="Columns w/ outliers" value={Object.keys(qualityReport.outliers).length} />
              </div>

              {qualityReport.type_issues.length > 0 && (
                <p className="text-xs text-amber-300">
                  {qualityReport.type_issues.length} column(s) look like they should be numeric or date but are
                  stored as text.
                </p>
              )}
            </div>
          )}

          <details className="nexus-surface p-4">
            <summary className="cursor-pointer font-medium">Quick clean</summary>
            <div className="mt-3 space-y-3">
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={fillMissing} onChange={(e) => setFillMissing(e.target.checked)} />
              Fill missing values
            </label>
            {fillMissing && (
              <select
                value={missingStrategy}
                onChange={(e) => setMissingStrategy(e.target.value)}
                className="ml-6 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 outline-none focus:border-blue-500"
              >
                <option value="mean">Numeric: mean, Text: most common value</option>
                <option value="median">Numeric: median, Text: most common value</option>
                <option value="drop_rows">Drop rows with any missing value</option>
              </select>
            )}

            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={removeDuplicates}
                onChange={(e) => setRemoveDuplicates(e.target.checked)}
              />
              Remove duplicate rows
            </label>

            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={fixTypes} onChange={(e) => setFixTypes(e.target.checked)} />
              Fix column types (text that's really numbers/dates)
            </label>

            <button
              onClick={handleApplyCleaning}
              disabled={cleaning}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {cleaning ? 'Cleaning...' : 'Apply Cleaning'}
            </button>
            </div>
          </details>

          {cleanError && <ErrorBanner message={cleanError} />}

          {cleanResult && (
            <div className="rounded-xl border border-emerald-800 bg-emerald-950/30 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-medium text-emerald-300">Before vs After</h4>
                <button
                  onClick={() => handleDownloadCleaned()}
                  disabled={cleanDownloading}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {cleanDownloading ? 'Downloading...' : 'Download cleaned CSV'}
                </button>
              </div>
              {cleanDownloadError && <ErrorBanner message={cleanDownloadError} />}
              <div className="rounded-xl border border-slate-800 overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-slate-900 text-slate-400">
                    <tr>
                      <th className="text-left p-2"></th>
                      <th className="text-left p-2">Before</th>
                      <th className="text-left p-2">After</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-slate-800">
                      <td className="p-2 text-slate-400">Rows</td>
                      <td className="p-2">{cleanResult.report.before.row_count}</td>
                      <td className="p-2 text-emerald-300">{cleanResult.report.after.row_count}</td>
                    </tr>
                    <tr className="border-t border-slate-800">
                      <td className="p-2 text-slate-400">Missing values</td>
                      <td className="p-2">{cleanResult.report.before.missing_values}</td>
                      <td className="p-2 text-emerald-300">{cleanResult.report.after.missing_values}</td>
                    </tr>
                    <tr className="border-t border-slate-800">
                      <td className="p-2 text-slate-400">Duplicate rows</td>
                      <td className="p-2">{cleanResult.report.before.duplicate_rows}</td>
                      <td className="p-2 text-emerald-300">{cleanResult.report.after.duplicate_rows}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div>
                <h4 className="text-sm font-medium text-slate-300 mb-2">Cleaned data preview</h4>
                <div className="rounded-xl border border-slate-800 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-900 text-slate-400">
                      <tr>
                        {cleanResult.columns.map((col) => (
                          <th key={col} className="text-left p-2 whitespace-nowrap">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {cleanResult.preview_rows.map((row, i) => (
                        <tr key={i} className="border-t border-slate-800">
                          {cleanResult.columns.map((col) => (
                            <td key={col} className="p-2 whitespace-nowrap">
                              {row[col]}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {cleaningVersionsError && <ErrorBanner message={cleaningVersionsError} />}

          {cleaningVersionsLoading && cleaningVersions.length === 0 && (
            <p className="text-xs text-slate-500">Loading cleaning history...</p>
          )}

          {cleaningVersions.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <h4 className="mb-2 text-sm font-medium text-slate-300">
                Cleaning history ({cleaningVersions.length} version{cleaningVersions.length === 1 ? '' : 's'})
              </h4>
              <div className="divide-y divide-slate-800">
                {cleaningVersions.map((v) => (
                  <div key={v.id} className="flex items-center justify-between py-2 text-sm">
                    <div>
                      <span className="font-medium text-slate-200">Version {v.version_number}</span>
                      <span className="ml-2 text-xs text-slate-500">
                        {new Date(v.created_at).toLocaleString()} &middot; {v.report.after.row_count} rows,{' '}
                        {v.report.after.missing_values} missing, {v.report.after.duplicate_rows} duplicates
                      </span>
                    </div>
                    <button
                      onClick={() => handleDownloadCleaned(v.id, v.version_number)}
                      disabled={cleanDownloading}
                      className="rounded-lg bg-slate-800 px-3 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                    >
                      Download
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ---------- EDA & Charts tab ---------- */}
      {result && result.kind !== 'document' && activeTab === 'eda' && (
        <div className="space-y-4 py-6">
          <p className="nexus-page-note">Explore correlations and distributions computed from the full dataset.</p>

          {correlationLoading && <p className="text-sm text-slate-400">Computing correlation matrix...</p>}
          {correlationError && <ErrorBanner message={correlationError} />}

          {correlation && (
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 overflow-x-auto">
              <h4 className="text-sm font-medium text-slate-300 mb-3">Correlation matrix</h4>
              <table className="text-xs border-collapse">
                <thead>
                  <tr>
                    <th className="p-2"></th>
                    {correlation.columns.map((col) => (
                      <th key={col} className="p-2 text-slate-400 whitespace-nowrap font-medium">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {correlation.matrix.map((row, i) => (
                    <tr key={i}>
                      <td className="p-2 text-slate-400 whitespace-nowrap font-medium">{correlation.columns[i]}</td>
                      {row.map((value, j) => (
                        <td
                          key={j}
                          className="p-2 text-center whitespace-nowrap"
                          style={{
                            backgroundColor:
                              value >= 0
                                ? `rgba(59, 130, 246, ${Math.abs(value) * 0.6})`
                                : `rgba(239, 68, 68, ${Math.abs(value) * 0.6})`,
                          }}
                        >
                          {value.toFixed(2)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-3 text-xs text-slate-500">
                Blue = positive correlation, red = negative. Darker = stronger relationship.
              </p>
            </div>
          )}

          {chartableColumns && (chartableColumns.numeric_columns.length > 0 || chartableColumns.categorical_columns.length > 0) && (
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <label className="text-sm text-slate-400">Chart a column:</label>
                <select
                  value={selectedChartColumn}
                  onChange={(e) => setSelectedChartColumn(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500"
                >
                  {chartableColumns.numeric_columns.length > 0 && (
                    <optgroup label="Numeric (histogram)">
                      {chartableColumns.numeric_columns.map((col) => (
                        <option key={col} value={col}>
                          {col}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {chartableColumns.categorical_columns.length > 0 && (
                    <optgroup label="Categorical (bar chart)">
                      {chartableColumns.categorical_columns.map((col) => (
                        <option key={col} value={col}>
                          {col}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              {distributionLoading && <p className="text-sm text-slate-400">Loading chart...</p>}
              {distributionError && <ErrorBanner message={distributionError} />}

              {distribution && (
                <div className="space-y-2">
                  <p className="text-xs text-slate-500">
                    {distribution.type === 'histogram' ? 'Value ranges' : 'Top categories'} for{' '}
                    {distribution.column}
                  </p>
                  {(() => {
                    const maxValue = Math.max(...distribution.bars.map((b) => b.value), 1)
                    return distribution.bars.map((bar) => (
                      <div key={bar.label} className="flex items-center gap-2 text-xs">
                        <span className="w-32 shrink-0 truncate text-slate-400" title={bar.label}>
                          {bar.label}
                        </span>
                        <div className="flex-1 rounded bg-slate-800 h-5 overflow-hidden">
                          <div
                            className="h-full rounded bg-blue-600"
                            style={{ width: `${(bar.value / maxValue) * 100}%` }}
                          />
                        </div>
                        <span className="w-10 shrink-0 text-right text-slate-300">{bar.value}</span>
                      </div>
                    ))
                  })()}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ---------- Visualize tab ---------- */}
      {result && result.kind !== 'document' && activeTab === 'visualize' && (
        <div className="space-y-6 py-6">
          {/* Manual chart builder */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-4">
            <h4 className="text-sm font-medium text-slate-200">Build a chart</h4>
            <div className="grid gap-4 sm:grid-cols-4">
              <div>
                <label htmlFor="chart-Type" className="block text-xs text-slate-400 mb-1">Chart type</label>
                <select
                  id="chart-Type" value={vizChartType}
                  onChange={(e) => setVizChartType(e.target.value)}
                  className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm text-slate-100"
                >
                  <option value="histogram">Histogram</option>
                  <option value="bar">Bar</option>
                  <option value="line">Line</option>
                  <option value="area">Area</option>
                  <option value="scatter">Scatter</option>
                  <option value="pie">Pie</option>
                  <option value="box">Box plot</option>
                  <option value="heatmap">Heatmap (correlation)</option>
                </select>
              </div>
              {vizChartType !== 'heatmap' && (
                <div>
                  <label htmlFor="chart-X" className="block text-xs text-slate-400 mb-1">X column {needsX ? '(required)' : '(optional)'}</label>
                  <select
                    id="chart-X" value={vizX}
                    onChange={(e) => setVizX(e.target.value)}
                    className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm text-slate-100"
                  >
                    <option value="">Select column</option>
                    {(result.columns ?? []).map((col) => (
                      <option key={col.name} value={col.name}>
                        {col.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {(vizChartType === 'bar' || vizChartType === 'line' || vizChartType === 'scatter' || vizChartType === 'area' || vizChartType === 'pie' || vizChartType === 'box') && (
                <div>
                  <label htmlFor="chart-Y" className="block text-xs text-slate-400 mb-1">Y column {needsY ? '(required)' : '(optional)'}</label>
                  <select
                    id="chart-Y" value={vizY}
                    onChange={(e) => setVizY(e.target.value)}
                    className="w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm text-slate-100"
                  >
                    <option value="">Select column</option>
                    {(result.columns ?? []).map((col) => (
                      <option key={col.name} value={col.name}>
                        {col.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex items-end">
                <button
                  onClick={() => handleGenerateChart(false)}
                  disabled={vizLoading || missingAxis}
                  className="w-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-500 disabled:opacity-50"
                >
                  {vizLoading ? 'Generating...' : 'Generate chart'}
                </button>
              </div>
            </div>
          </div>

          {/* Natural language chart request */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <h4 className="text-sm font-medium text-slate-200">Or describe the chart you want</h4>
            <div className="flex gap-2">
              <input
                type="text"
                value={vizNlRequest}
                onChange={(e) => setVizNlRequest(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !vizLoading) handleGenerateChart(true)
                }}
                placeholder='e.g. "show revenue by region as a bar chart"'
                className="flex-1 rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
              />
              <button
                onClick={() => handleGenerateChart(true)}
                disabled={vizLoading}
                className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium hover:bg-purple-500 disabled:opacity-50 shrink-0"
              >
                {vizLoading ? 'Thinking...' : 'Generate'}
              </button>
            </div>
          </div>

          {vizError && <ErrorBanner message={vizError} />}

          {vizResult && (
            <div className="space-y-4">
              {vizResult.charts.length > 1 && (
                <p className="text-xs text-purple-300">
                  Generated {vizResult.charts.length} charts for this request.
                </p>
              )}
              {vizResult.charts.map((chart, i) => (
                <div key={i} className="rounded-xl border border-slate-800 bg-slate-950/30 p-4 space-y-2">
                  {chart.reasoning && <p className="text-xs text-purple-300">AI interpretation: {chart.reasoning}</p>}
                  <Plot
                    data={chart.figure.data}
                    layout={{ ...chart.figure.layout, autosize: true }}
                    config={{
                      responsive: true,
                      displaylogo: false,
                      displayModeBar: true,
                      toImageButtonOptions: { format: 'png', filename: chart.title || 'chart' },
                    }}
                    useResizeHandler
                    style={{ width: '100%', height: '420px' }}
                    className="rounded-lg border border-slate-800"
                    onClick={(event) => inspectChart(chart, event)}
                  />
                  {['bar', 'pie', 'line', 'area', 'scatter'].includes(chart.chart_type) &&
                    <p className="nexus-muted">Select a bar, slice or point to inspect its rows.</p>}
                  {chart.insight && <p className="text-sm text-slate-300">{chart.insight}</p>}
                  {canBuildReport && <button type="button" className="nexus-utility mr-2"
                    disabled={reportDraft.items.length >= maxReportItems}
                    onClick={() => addToReport({ heading: chart.title || 'Dataset chart', body: chart.insight ?? '', figure: chart.figure })}>Add to report</button>}
                  <button type="button" className="nexus-utility mr-2" disabled={dashboardPins.length >= 8}
                    onClick={() => pinChart(chart)}>Pin to dashboard</button>
                  <button
                    onClick={() => handleShareChart(chart, `result-${i}`)}
                    className="text-xs text-slate-400 hover:text-slate-200"
                  >
                    {copiedChart === `result-${i}` ? 'Copied!' : 'Copy summary to share'}
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Auto dashboard */}
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-medium text-slate-200">Reusable dashboard</h4>
              <button
                onClick={handleGenerateDashboard}
                disabled={dashboardLoading}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium hover:bg-emerald-500 disabled:opacity-50"
              >
                {dashboardLoading ? 'Building dashboard…' : dashboardPins.length ? 'Build pinned dashboard' : 'Generate dashboard'}
              </button>
            </div>
            <p className="nexus-muted">Pin charts to choose their order. Save analysis to keep the chart choices and filters.</p>
            {result.parent_version_id && <button type="button" className="nexus-utility" disabled={dashboardLoading}
              onClick={() => void loadPreviousDashboard(result.parent_version_id!)}>Use previous dashboard</button>}
            <DashboardSettings columns={(result.columns ?? []).map((column) => column.name)}
              filters={dashboardFilters} onChange={setDashboardFilters} pins={dashboardPins} onPins={setDashboardPins} />

            {dashboardError && <ErrorBanner message={dashboardError} />}
            {dashboardFeedback && <p className="nexus-muted" role="status">{dashboardFeedback}</p>}

            {dashboardCharts && (
              <div className="grid gap-4 sm:grid-cols-2">
                {dashboardCharts.map((chart, i) => (
                  <div key={i} className="rounded-lg border border-slate-800 overflow-hidden p-2 space-y-2">
                    <Plot
                      data={chart.figure.data}
                      layout={{ ...chart.figure.layout, autosize: true }}
                      config={{
                        responsive: true,
                        displaylogo: false,
                        displayModeBar: true,
                        toImageButtonOptions: { format: 'png', filename: chart.title || 'chart' },
                      }}
                      useResizeHandler
                      style={{ width: '100%', height: '340px' }}
                      onClick={(event) => inspectChart(chart, event)}
                    />
                    {chart.insight && <p className="text-xs text-slate-400 px-1">{chart.insight}</p>}
                    {canBuildReport && <button type="button" className="nexus-utility mr-2"
                      disabled={reportDraft.items.length >= maxReportItems}
                      onClick={() => addToReport({ heading: chart.title || 'Dataset chart', body: chart.insight ?? '', figure: chart.figure })}>Add to report</button>}
                    <button type="button" className="nexus-utility mr-2" disabled={dashboardPins.length >= 8}
                      onClick={() => pinChart(chart)}>Pin to dashboard</button>
                    <button
                      onClick={() => handleShareChart(chart, `dash-${i}`)}
                      className="text-xs text-slate-500 hover:text-slate-300 px-1"
                    >
                      {copiedChart === `dash-${i}` ? 'Copied!' : 'Copy summary to share'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          {inspectedChart && <ChartRows datasetId={result.dataset_id} recipe={inspectedChart.recipe}
            filters={inspectedChart.filters} selection={inspectedChart.selection} onClose={() => setInspectedChart(null)}
            onAdd={canBuildReport && reportDraft.items.length < maxReportItems
              ? (heading, body) => addToReport({ heading, body }) : undefined} />}
        </div>
      )}

      {/* ---------- History tab ---------- */}
      {activeTab === 'history' && (
        <div className="nexus-tool">
          <div className="nexus-dataset-actions">
            {canEdit && <button type="button" className="nexus-primary" onClick={() => onTabChange('upload')}>
              <WorkspaceIcon name="import" /> {t.upload}
            </button>}
            <button
              type="button"
              onClick={loadHistory}
              disabled={historyLoading}
              className="nexus-utility"
            >
              {historyLoading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>

          {historyError && <ErrorBanner message={historyError} />}

          {historyLoading && history.length === 0 && (
            <p role="status" className="nexus-muted">Loading your datasets…</p>
          )}

          {!historyLoading && history.length === 0 && !historyError && (
            <div className="nexus-home-card nexus-home-empty">
              <span className="nexus-home-icon"><WorkspaceIcon name="database" /></span>
              <p>No datasets in your workspace yet.</p>
            </div>
          )}

          {history.length > 0 && (
            <ul className="nexus-home-card nexus-home-list">
              {history.map((item) => (
                <li key={item.id} className="nexus-dataset-row">
                  <span className="nexus-home-icon"><WorkspaceIcon name="sheet" /></span>
                  <span className="nexus-home-item">
                    <strong>{item.filename}</strong>
                    <span>{item.row_count} rows &middot; {item.column_count} columns &middot;{' '}
                      <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString(locales[locale].speech)}</time>
                    </span>
                  </span>
                  <div className="nexus-dataset-actions">
                    <button
                      type="button"
                      onClick={() => handleOpenDataset(item.id)}
                      disabled={openingId === item.id}
                      className="nexus-utility"
                    >
                      {openingId === item.id ? 'Opening...' : 'Open'}
                    </button>
                    {canEdit && <button
                      type="button"
                      onClick={() => handleDeleteDataset(item.id)}
                      disabled={deletingId === item.id}
                      className="nexus-utility nexus-dataset-delete"
                    >
                      {deletingId === item.id ? 'Deleting...' : 'Delete'}
                    </button>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* ---------- Usage / cost savings dashboard ---------- */}
      {activeTab === 'usage' && (
        <div className="space-y-4 py-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="nexus-page-note">App-wide usage and estimated savings since the backend was started.</p>
            <button
              onClick={loadUsageStats}
              disabled={usageLoading}
              className="nexus-utility"
            >
              {usageLoading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>

          {usageError && <ErrorBanner message={usageError} />}

          {usageStats && (
            <>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="LLM calls avoided" value={usageStats.total_calls_avoided} />
                <Stat
                  label="Cache hit rate"
                  value={usageStats.cache_hit_rate !== null ? `${Math.round(usageStats.cache_hit_rate * 100)}%` : 'n/a'}
                  isText
                />
                <Stat label="Fast-tier calls" value={usageStats.counters.consensus_calls_fast} />
                <Stat label="Full-tier calls" value={usageStats.counters.consensus_calls_full} />
              </div>

              <div className="rounded-xl border border-slate-800 overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-slate-900 text-slate-400">
                    <tr>
                      <th className="text-left p-2">Metric</th>
                      <th className="text-left p-2">Count</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-slate-800">
                      <td className="p-2 text-slate-300">Cache hits</td>
                      <td className="p-2 text-slate-400">{usageStats.counters.cache_hits}</td>
                    </tr>
                    <tr className="border-t border-slate-800">
                      <td className="p-2 text-slate-300">Cache misses</td>
                      <td className="p-2 text-slate-400">{usageStats.counters.cache_misses}</td>
                    </tr>
                    <tr className="border-t border-slate-800">
                      <td className="p-2 text-slate-300">Domain Gate rejections (no LLM call)</td>
                      <td className="p-2 text-slate-400">{usageStats.counters.domain_gate_rejections}</td>
                    </tr>
                    <tr className="border-t border-slate-800">
                      <td className="p-2 text-slate-300">Evidence Gate rejections (no LLM call)</td>
                      <td className="p-2 text-slate-400">{usageStats.counters.evidence_gate_rejections}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-emerald-800 bg-emerald-950/30 p-4 space-y-1.5">
                <h4 className="text-sm font-semibold text-emerald-300">
                  Estimated tokens saved: {usageStats.estimated_tokens_saved.total.toLocaleString()}
                </h4>
                <p className="text-xs text-emerald-200/70">{usageStats.estimated_tokens_saved.methodology}</p>
              </div>
            </>
          )}
        </div>
      )}

      </div>
      <SourceDrawer source={activeSource} onClose={() => setActiveSource(null)} />
    </section>
  )
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-red-800 bg-red-950/30 px-3 py-2 text-sm text-red-300">{message}</div>
  )
}

function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = window.URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.URL.revokeObjectURL(url)
}

function agentEventIcon(type: string): string {
  switch (type) {
    case 'domain_gate_start':
      return '🚦'
    case 'domain_gate_passed':
      return '✅'
    case 'domain_gate_rejected':
      return '🚫'
    case 'input_security_start':
      return '🛂'
    case 'input_security_passed':
      return '✅'
    case 'input_security_blocked':
      return '🚫'
    case 'manager_start':
    case 'plan_created':
    case 'plan_ordered':
      return '🧭'
    case 'manager_planning_failed':
    case 'planner_validation_failed':
      return '⚠'
    case 'manager_replanning':
    case 'manager_replan_triggered':
      return '🔄'
    case 'manager_replan_exhausted':
      return '⚠'
    case 'wave_started':
      return '▶'
    case 'task_started':
      return '⟳'
    case 'task_completed':
      return '✓'
    case 'task_failed':
      return '✗'
    case 'task_skipped':
      return '⊘'
    case 'task_retrying':
      return '↻'
    case 'reviewer_check_start':
    case 'reviewer_check_completed':
      return '📝'
    case 'reviewer_check_failed':
      return '⚠'
    case 'security_check_start':
    case 'security_check_completed':
      return '🔒'
    case 'security_check_failed':
      return '⚠'
    case 'quality_check_start':
    case 'quality_check_completed':
      return '🛡'
    case 'quality_check_failed':
      return '⚠'
    case 'finished':
      return '🏁'
    default:
      return '•'
  }
}

function Stat({ label, value, isText }: { label: string; value: number | string; isText?: boolean }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <p className="text-xs text-slate-400">{label}</p>
      <p className={`font-semibold ${isText ? 'text-lg capitalize' : 'text-2xl'}`}>{value}</p>
    </div>
  )
}

function SourceDrawer({ source, onClose }: { source: ChatSource | null; onClose: () => void }) {
  useEffect(() => {
    if (!source) return
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [source, onClose])

  if (!source) return null

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} aria-hidden="true" />
      <div className="relative flex h-full w-full max-w-md flex-col border-l border-slate-800 bg-slate-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <h4 className="text-sm font-semibold text-white">Excerpt {source.excerpt_number}</h4>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            ✕
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-4">
          {typeof source.score === 'number' && (
            <p className="mb-3 text-xs text-slate-500">Relevance score: {source.score.toFixed(3)}</p>
          )}
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-200">
            {source.text || source.preview}
          </p>
        </div>
      </div>
    </div>
  )
}
