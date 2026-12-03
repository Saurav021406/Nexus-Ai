import { useEffect, useRef, useState } from 'react'
import type { Factor } from '@supabase/supabase-js'
import { supabase } from '../lib/supabaseClient'
import AuthCard, { authFieldClass } from './AuthCard'

function CodeForm({ factorId, onVerified, label, onCancel }: {
  factorId: string
  label: string
  onVerified?: () => void
  onCancel?: () => Promise<void>
}) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function verify(event: React.FormEvent) {
    event.preventDefault()
    if (busy || !/^\d{6}$/.test(code)) return
    setBusy(true)
    setError('')
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code })
      if (error) {
        setError(error.code === 'mfa_verification_failed' || error.code === 'mfa_challenge_expired'
          ? 'That code is incorrect or expired. Try the current code from your authenticator.'
          : 'Couldn’t verify the code. Check your connection and try again.')
        return
      }
      onVerified?.()
    } catch {
      setError('Couldn’t verify the code. Check your connection and try again.')
    } finally {
      setBusy(false)
      setCode('')
    }
  }

  async function cancel() {
    if (busy || !onCancel) return
    setBusy(true)
    setError('')
    try { await onCancel() }
    catch { setError('Couldn’t cancel. Please try again.') }
    finally { setBusy(false) }
  }

  return <form onSubmit={verify} className="max-w-sm space-y-3">
    <label className="block space-y-2 font-medium">
      <span>Six-digit code</span>
      <input className={authFieldClass} inputMode="numeric" autoComplete="one-time-code"
        pattern="[0-9]{6}" maxLength={6} required disabled={busy} value={code}
        onChange={event => setCode(event.target.value.replace(/\D/g, ''))} />
    </label>
    {error && <p role="alert" className="nexus-warning">{error}</p>}
    <div className="flex flex-wrap gap-3">
      <button type="submit" className="nexus-primary" disabled={busy || code.length !== 6}>{busy ? 'Please wait…' : label}</button>
      {onCancel && <button type="button" className="nexus-utility" disabled={busy} onClick={() => void cancel()}>Cancel</button>}
    </div>
  </form>
}

export function AuthenticatorChallenge({ factors }: { factors: Factor[] }) {
  const apps = factors.filter(factor => factor.factor_type === 'totp' && factor.status === 'verified')
  const [selected, setSelected] = useState('')
  const factor = apps.find(item => item.id === selected) ?? apps[0]
  return <AuthCard>
    <h1 className="nexus-auth-heading">Verify your sign-in</h1>
    <p className="nexus-muted">Open your authenticator app and enter your Nexus AI code.</p>
    {apps.length > 1 && <label className="block space-y-2 text-sm">
      <span>Authenticator</span>
      <select className={authFieldClass} value={factor?.id} onChange={event => setSelected(event.target.value)}>
        {apps.map((item, index) => <option key={item.id} value={item.id}>{item.friendly_name || `Authenticator ${index + 1}`}</option>)}
      </select>
    </label>}
    {factor ? <CodeForm key={factor.id} factorId={factor.id} label="Verify and continue" />
      : <p role="alert" className="nexus-warning">No compatible authenticator is available. Contact support for help accessing your account.</p>}
    <button type="button" className="nexus-utility" onClick={() => void supabase.auth.signOut({ scope: 'local' })}>Back to sign in</button>
  </AuthCard>
}

type Enrollment = { id: string; qr: string; secret: string }

export function AuthenticatorSettings() {
  const [factors, setFactors] = useState<Factor[] | null>(null)
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (window.location.hash === '#two-factor') heading.current?.focus()
  }, [])

  useEffect(() => {
    let active = true
    void supabase.auth.mfa.listFactors().then(({ data, error }) => {
      if (!active) return
      if (error) throw error
      setFactors(data.all)
    }).catch(() => { if (active) setError('Couldn’t load your authenticators. Try again.') })
    return () => { active = false }
  }, [refresh])

  async function enroll() {
    if (busy || !factors || enrollment) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', issuer: 'Nexus AI' })
      if (error) throw error
      setEnrollment({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret })
    } catch {
      setError('Couldn’t start authenticator setup. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { error } = await supabase.auth.mfa.unenroll({ factorId: id })
      if (error) throw error
      setFactors(current => current?.filter(factor => factor.id !== id) ?? null)
      setNotice('Authenticator removed.')
      await supabase.auth.refreshSession()
    } catch {
      setError('Couldn’t remove this authenticator. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="space-y-3 rounded-xl border border-white/15 p-5" aria-labelledby="two-factor">
    <h2 id="two-factor" tabIndex={-1} ref={heading} className="text-lg font-semibold text-white">Two-factor authentication</h2>
    <p>Once enabled, you’ll enter a six-digit code from your authenticator app after signing in. Add a backup authenticator before replacing your primary device.</p>
    {factors === null && !error && <p role="status">Loading authenticators…</p>}
    {error && <p role="alert" className="nexus-warning">{error}{' '}
      {factors === null && <button type="button" className="underline" onClick={() => { setError(''); setRefresh(value => value + 1) }}>Retry</button>}
    </p>}
    {notice && <p role="status">{notice}</p>}
    {factors?.filter(factor => factor.factor_type === 'totp' && factor.status === 'verified').map((factor, index) =>
      <div key={factor.id} className="flex flex-wrap items-center justify-between gap-3">
        <span>{factor.friendly_name || `Authenticator ${index + 1}`}</span>
        <button type="button" className="nexus-utility" disabled={busy || Boolean(enrollment)} onClick={() => void remove(factor.id)}>Remove</button>
      </div>,
    )}
    {enrollment ? <div className="space-y-3">
      <p>Scan this QR code with your authenticator app, or enter the setup key manually.</p>
      <img className="h-44 w-44 rounded-md bg-white p-2" src={enrollment.qr} alt="QR code for adding Nexus AI to an authenticator app" />
      <details><summary>Show setup key</summary><code className="select-all break-all">{enrollment.secret}</code></details>
      <CodeForm factorId={enrollment.id} label="Enable two-factor authentication"
        onVerified={() => {
          setEnrollment(null)
          setNotice('Two-factor authentication enabled.')
          setRefresh(value => value + 1)
        }}
        onCancel={async () => {
          const { error } = await supabase.auth.mfa.unenroll({ factorId: enrollment.id })
          if (error) throw error
          setEnrollment(null)
        }} />
    </div> : <button type="button" className="nexus-utility" disabled={busy || !factors} onClick={() => void enroll()}>
      {busy ? 'Please wait…' : 'Add authenticator'}
    </button>}
  </section>
}
