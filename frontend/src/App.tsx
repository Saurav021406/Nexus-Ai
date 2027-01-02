import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './lib/supabaseClient'
import { apiFetch } from './lib/api'
import { labels, locales, type Locale, type WorkspaceRole } from './lib/locale'
import Login from './pages/Login'
import CompleteProfile, { needsProfileSetup } from './pages/CompleteProfile'
import ResetPassword from './pages/ResetPassword'
import ExampleAnalysis from './pages/ExampleAnalysis'
import type { WorkspaceTab } from './pages/UploadDataset'
import WorkspaceIcon from './pages/WorkspaceIcon'
import './workspace.css'
import AccountSettings from './pages/AccountSettings'
import { AuthenticatorChallenge } from './pages/Authenticator'
import PublicPage, { PolicyLinks, supportEmail } from './pages/PublicPage'
import PolicyPage from './pages/PolicyPage'
import ScreenBoundary from './pages/ScreenBoundary'
import UsageTelemetry from './pages/UsageTelemetry'
import { getAnalyticsPreference, trackWorkspaceView } from './lib/telemetry'
import publicPages from './lib/publicPages.json'

const UploadDataset = lazy(() => import('./pages/UploadDataset'))

type Alert = { id: string; rule_name: string; message: string; acknowledged_at: string | null }

function NexusMark() {
  return <span className="nexus-mark" aria-hidden="true"><span /><span /><span /><span /></span>
}

function Workspace({ session, locale, setLocale }: {
  session: Session; locale: Locale; setLocale: (locale: Locale) => void
}) {
  const t = labels[locale]
  const [role, setRole] = useState<WorkspaceRole | null>(null)
  const [tab, setTab] = useState<WorkspaceTab>('home')
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [recent, setRecent] = useState<Alert | null>(null)
  const [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState('')
  const seen = useRef(new Set<string>())
  const initialized = useRef(false)
  const trackedTab = useRef<WorkspaceTab | null>(null)
  const unread = alerts.filter((alert) => !alert.acknowledged_at).length
  const fullName = session.user.user_metadata?.full_name
  const displayName = (typeof fullName === 'string' && fullName.trim()) || session.user.email || 'User'

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [tab])

  useEffect(() => {
    function trackView() {
      if (getAnalyticsPreference() !== true) {
        trackedTab.current = null
        return
      }
      if (!role || trackedTab.current === tab) return
      trackedTab.current = tab
      trackWorkspaceView(tab)
    }
    trackView()
    window.addEventListener('nexus-analytics-preference', trackView)
    return () => window.removeEventListener('nexus-analytics-preference', trackView)
  }, [role, tab])

  useEffect(() => {
    if ((role !== 'admin' && tab === 'team') ||
      (role === 'viewer' && ['reports', 'analysis', 'agent', 'automl', 'clean', 'presentations', 'report-builder'].includes(tab))) {
      setTab('home')
    }
  }, [role, tab])

  useEffect(() => {
    let cancelled = false
    async function loadProfile() {
      try {
        const profile = await apiFetch('/me') as { role: WorkspaceRole }
        if (!cancelled) {
          setRole(profile.role)
          setError('')
        }
      } catch (requestError) {
        if (!cancelled) setError((requestError as Error).message)
      }
    }
    void loadProfile()
    const timer = window.setInterval(loadProfile, 60_000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [session.access_token])

  useEffect(() => {
    const controller = new AbortController()
    let inFlight = false
    async function checkAlerts() {
      if (inFlight) return
      inFlight = true
      try {
        const data = await apiFetch('/monitoring/alerts', { signal: controller.signal }) as { alerts: Alert[] }
        if (controller.signal.aborted) return
        const incoming = data.alerts.filter((alert) => !alert.acknowledged_at && !seen.current.has(alert.id))
        if (initialized.current && incoming.length) {
          setRecent(incoming[0])
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            for (const alert of incoming) {
              try {
                const notice = new Notification(alert.rule_name, { body: alert.message, tag: alert.id })
                notice.onclick = () => { window.focus(); setTab('monitoring') }
              } catch {
                // Some browsers allow permission but require a service worker for notifications.
              }
            }
          }
        }
        for (const alert of data.alerts) seen.current.add(alert.id)
        initialized.current = true
        setAlerts(data.alerts)
      } catch {
        // Retry in the next poll. The monitoring page displays configuration errors.
      } finally {
        inFlight = false
      }
    }
    void checkAlerts()
    const timer = window.setInterval(checkAlerts, 30_000)
    window.addEventListener('nexus:alerts-changed', checkAlerts)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('nexus:alerts-changed', checkAlerts)
    }
  }, [])

  function openAlerts() {
    setRecent(null)
    setTab('monitoring')
  }

  async function signOut() {
    setSigningOut(true)
    setSignOutError('')
    try {
      const { error } = await supabase.auth.signOut()
      if (error) throw error
    } catch {
      setSignOutError('Couldn’t sign out. Check your connection and try again.')
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <div className="nexus-workspace nexus-app">
      <header className="nexus-topbar">
        <div className="nexus-topbar-inner">
          <button type="button" className="nexus-brand" onClick={() => setTab('home')}>
            <NexusMark />
            <span>Nexus AI<small>{t.workspace}</small></span>
          </button>
          <div className="nexus-account-tools">
            <label className="nexus-language">
              <span className="sr-only">{t.language}</span>
              <select value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
                {Object.entries(locales).map(([key, option]) => <option key={key} value={key}>{option.label}</option>)}
              </select>
            </label>
            <a className="nexus-account" href="/account" aria-label="Account settings" title={session.user.email}>
              <span className="nexus-avatar" aria-hidden="true">{displayName.charAt(0).toUpperCase()}</span>
            </a>
            <button className="nexus-utility nexus-top-action nexus-signout" type="button" aria-label={signingOut ? t.load : t.signOut}
              disabled={signingOut} onClick={() => void signOut()}>
              <WorkspaceIcon name="logout" /><span className="nexus-top-action-label">{signingOut ? t.load : t.signOut}</span>
            </button>
          </div>
        </div>
      </header>
      <main className="nexus-main">
        {signOutError && <p role="alert" className="nexus-warning">{signOutError}</p>}
        {error && <p role="alert" className="nexus-warning">{error}</p>}
        {role && <Suspense fallback={<p role="status" className="nexus-loading">{t.load}</p>}>
          <UploadDataset activeTab={tab} unreadAlerts={unread}
            onTabChange={(next) => next === 'monitoring' ? openAlerts() : setTab(next)} locale={locale} role={role} />
        </Suspense>}
        {tab === 'usage' && role === 'admin' && <UsageTelemetry />}
        {!role && !error && <p role="status" className="nexus-loading">{t.load}</p>}
        {recent && <button type="button" className="nexus-toast" onClick={openAlerts} role="status">
          <span>{t.newAlert}</span><strong>{recent.rule_name}</strong><span>{recent.message}</span>
        </button>}
      </main>
      <div className="nexus-main nexus-workspace-footer"><PolicyLinks /></div>
    </div>
  )
}

function needsAuthenticator(session: Session) {
  if (!session.user.factors?.some(factor => factor.status === 'verified')) return false
  try {
    const payload = session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(payload)).aal !== 'aal2'
  } catch {
    return true
  }
}

function SessionApp({ account }: { account: boolean }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loadingSession, setLoadingSession] = useState(true)
  const [sessionError, setSessionError] = useState(false)
  const [signInRequired, setSignInRequired] = useState(false)
  const [accountDeleted, setAccountDeleted] = useState(false)
  const [locale, setLocale] = useState<Locale>(() => {
    const saved = window.localStorage.getItem('nexus-locale')
    return saved === 'hi' || saved === 'es' ? saved : 'en'
  })
  const [passwordRecovery, setPasswordRecovery] = useState(false)
  const authMode = new URLSearchParams(window.location.search).get('mode')
  const recoveryLanding = authMode === 'reset-password'

  useEffect(() => {
    window.localStorage.setItem('nexus-locale', locale)
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => {
    let active = true
    const requireSignIn = () => setSignInRequired(true)
    window.addEventListener('nexus:sign-in-required', requireSignIn)
    const { data: listener } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession)
      if (event === 'PASSWORD_RECOVERY') setPasswordRecovery(true)
    })
    supabase.auth.getSession().then(({ data }) => {
      if (active) setSession(data.session)
    }).catch(() => { if (active) setSessionError(true) })
      .finally(() => { if (active) setLoadingSession(false) })
    return () => {
      active = false
      listener.subscription.unsubscribe()
      window.removeEventListener('nexus:sign-in-required', requireSignIn)
    }
  }, [])

  if (loadingSession) return <p role="status" className="nexus-loading">{labels[locale].load}</p>
  if (sessionError && !session) return <PublicPage title="Sign-in service unavailable">
    <p>Check your connection and try again.</p>
    <button type="button" className="nexus-primary" onClick={() => window.location.reload()}>Try again</button>
  </PublicPage>
  if (accountDeleted) return <PublicPage title="Account deleted"><p>Your account and active workspace data were removed.</p>
    <a className="nexus-utility inline-flex" href="/">Return to sign in</a></PublicPage>
  if ((recoveryLanding || passwordRecovery) && !(passwordRecovery && session)) return <PublicPage title="Password reset link expired or invalid">
    <p>Request a fresh link using the email address on your account.</p>
    <a className="nexus-primary inline-flex" href="/?mode=forgot-password">Request a new reset link</a>
    <a className="nexus-utility inline-flex" href="/">Back to sign in</a>
  </PublicPage>
  if (session && needsAuthenticator(session))
    return <AuthenticatorChallenge factors={session.user.factors ?? []} />
  if (passwordRecovery) return <ResetPassword onComplete={() => {
    setPasswordRecovery(false)
    window.history.replaceState(null, '', window.location.pathname)
  }} />
  if (!session || signInRequired || authMode === 'forgot-password') return <ScreenBoundary area="auth">
    {signInRequired && <p role="alert" className="nexus-warning">Your session needs verification. Please sign in again to continue.</p>}
    <Login onLoggedIn={() => setSignInRequired(false)} signedIn={Boolean(session) && !signInRequired} />
  </ScreenBoundary>
  if (account) return <AccountSettings session={session} onDeleted={() => { setAccountDeleted(true); setSession(null) }} />
  if (needsProfileSetup(session.user)) return <CompleteProfile key={session.user.id} user={session.user} />
  return <ScreenBoundary area="workspace"><Workspace key={session.user.id} session={session} locale={locale} setLocale={setLocale} /></ScreenBoundary>
}

export default function App() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/'
  const metadata = Object.prototype.hasOwnProperty.call(publicPages, path)
    ? publicPages[path as keyof typeof publicPages]
    : publicPages['/404']

  useEffect(() => {
    document.title = metadata.title
    document.querySelector('meta[name="description"]')?.setAttribute('content', metadata.description)
  }, [metadata])

  return <ScreenBoundary area="public">
    {path === '/example-analysis' ? <ExampleAnalysis />
      : path === '/privacy' ? <PolicyPage policy="privacy" />
      : path === '/terms' ? <PolicyPage policy="terms" />
        : path === '/contact' ? <PublicPage title="Contact support">
          <p>Email us for help signing in, using the workspace, or making a privacy request.</p>
          <a className="nexus-primary inline-flex break-all" href={`mailto:${supportEmail}`}>{supportEmail}</a>
        </PublicPage>
        : path === '/' || path === '/account' ? <SessionApp account={path === '/account'} />
          : <PublicPage title="Page not found"><p>This address doesn’t match a Nexus AI page.</p>
              <a className="nexus-utility inline-flex" href="/">Back to Nexus AI</a></PublicPage>}
  </ScreenBoundary>
}
