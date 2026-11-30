import { useState } from 'react'
import type { FormEvent } from 'react'
import { supabase } from '../lib/supabaseClient'
import AuthCard, { authFieldClass } from './AuthCard'

export default function ResetPassword({ onComplete }: { onComplete: () => void }) {
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [passwordSaved, setPasswordSaved] = useState(false)
  const [updated, setUpdated] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)

    if (!passwordSaved && password !== confirmation) {
      setError('The passwords do not match.')
      return
    }

    setLoading(true)
    try {
      if (!passwordSaved) {
        const { error: updateError } = await supabase.auth.updateUser({ password })
        if (updateError) throw updateError
        setPasswordSaved(true)
        setPassword('')
        setConfirmation('')
      }
      const { error: signOutError } = await supabase.auth.signOut({ scope: 'others' })
      if (signOutError) {
        setError('Password updated. Try again to sign out your other sessions.')
        return
      }
      setUpdated(true)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not update the password.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthCard>
      {updated ? (
        <div>          <h1 className="nexus-auth-heading">Password updated</h1>
          <p className="mt-2 text-sm leading-6 text-slate-400">
            Your other sessions have been signed out. You can return to your workspace now.
          </p>
          <button
            type="button"
            onClick={onComplete}
            className="nexus-primary mt-6 w-full"
          >
            Continue to workspace
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          <div>            <h1 className="nexus-auth-heading">Choose a new password</h1>
            <p className="mt-2 text-sm leading-6 text-slate-400">{passwordSaved ? 'Your new password is saved. Finish signing out your other sessions.' : 'Use at least 8 characters for your new password.'}</p>
          </div>

          {!passwordSaved && <><label className="block space-y-2 text-xs font-medium text-slate-300">
            New password
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={authFieldClass}
            />
          </label>

          <label className="block space-y-2 text-xs font-medium text-slate-300">
            Confirm new password
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              className={authFieldClass}
            />
          </label></>}

          {error && (
            <p role="alert" className="rounded-xl border border-red-500/20 bg-red-500/[0.06] px-3.5 py-3 text-sm text-red-300">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="nexus-primary w-full"
          >
            {loading ? 'Please wait…' : passwordSaved ? 'Sign out other sessions' : 'Update password'}
          </button>
        </form>
      )}
    </AuthCard>
  )
}
