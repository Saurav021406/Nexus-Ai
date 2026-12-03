import { useEffect, useRef, useState } from 'react'
import type { User } from '@supabase/supabase-js'
import { supabase } from '../lib/supabaseClient'
import AuthCard, { authFieldClass } from './AuthCard'

export function needsProfileSetup(user: User) {
  if (user.user_metadata?.profile_completed === true) return false
  const provider = user.app_metadata?.provider
  return user.user_metadata?.profile_setup_required === true || provider === 'google' || provider === 'github'
}

export default function CompleteProfile({ user }: { user: User }) {
  const [fullName, setFullName] = useState(() => {
    const name = user.user_metadata?.full_name ?? user.user_metadata?.name
    return typeof name === 'string' ? name.slice(0, 100) : ''
  })
  const [profession, setProfession] = useState(() => {
    const value = user.user_metadata?.profession
    return typeof value === 'string' ? value.slice(0, 80) : ''
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => { heading.current?.focus() }, [])

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const submitter = (event.nativeEvent as SubmitEvent).submitter
    const setupAuthenticator = submitter?.getAttribute('value') === 'setup-authenticator'
    const name = fullName.trim()
    if (!name) {
      setError('Enter your name to continue.')
      return
    }
    setError('')
    setSaving(true)
    try {
      const { error: saveError } = await supabase.auth.updateUser({ data: {
        full_name: name,
        profession: profession.trim() || null,
        profile_completed: true,
      } })
      if (saveError) throw saveError
      if (setupAuthenticator) window.location.assign('/account#two-factor')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'We couldn’t save your profile. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  async function signOut() {
    setSaving(true)
    setError('')
    try {
      const { error: signOutError } = await supabase.auth.signOut()
      if (signOutError) throw signOutError
    } catch {
      setError('We couldn’t sign you out. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <AuthCard>
      <form onSubmit={saveProfile} className="space-y-6">
        <header className="space-y-2">
          <h2 ref={heading} tabIndex={-1} className="nexus-auth-heading">Tell us about yourself</h2>
          <p className="nexus-muted">Set up your profile before opening your Nexus AI workspace.</p>
        </header>
        <div className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="profile-name" className="block text-xs font-medium text-slate-300">Full name</label>
            <input id="profile-name" name="name" autoComplete="name" required maxLength={100} disabled={saving}
              value={fullName} onChange={(event) => { setFullName(event.target.value); setError('') }}
              placeholder="Your name" className={authFieldClass} />
          </div>
          <div className="space-y-2">
            <label htmlFor="profile-profession" className="block text-xs font-medium text-slate-300">
              Profession <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <input id="profile-profession" maxLength={80} disabled={saving}
              value={profession} onChange={(event) => setProfession(event.target.value)}
              placeholder="e.g. Student, analyst, founder" className={authFieldClass} />
          </div>
        </div>
        {error && <p role="alert" className="nexus-warning">{error}</p>}
        <div className="space-y-3 text-center">
          <button type="submit" className="nexus-primary w-full" disabled={saving}>{saving ? 'Please wait…' : 'Continue to workspace'}</button>
          <button type="submit" value="setup-authenticator" className="nexus-utility w-full" disabled={saving}>
            Save profile and set up 2FA
          </button>
          <button type="button" onClick={() => void signOut()} disabled={saving} className="text-sm font-medium text-emerald-200 hover:underline disabled:opacity-50">Sign out</button>
        </div>
      </form>
    </AuthCard>
  )
}
