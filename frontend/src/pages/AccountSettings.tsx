import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { apiRequest } from '../lib/api'
import { supabase } from '../lib/supabaseClient'
import { trackWorkspaceView } from '../lib/telemetry'
import PublicPage from './PublicPage'
import { AuthenticatorSettings } from './Authenticator'

export default function AccountSettings({ session, onDeleted }: { session: Session; onDeleted: () => void }) {
  const [confirmation, setConfirmation] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => { trackWorkspaceView('account') }, [])

  async function deleteAccount(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (deleting || confirmation !== 'DELETE') return
    setDeleting(true)
    setError('')
    try {
      await apiRequest('/account', { method: 'DELETE', body: JSON.stringify({ confirmation }) })
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Account deletion failed. Please try again.')
      setDeleting(false)
      return
    }
    onDeleted()
    void supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }

  async function signOut() {
    setSigningOut(true)
    setError('')
    try {
      const { error } = await supabase.auth.signOut()
      if (error) throw error
    } catch {
      setError('Couldn’t sign out. Check your connection and try again.')
    } finally {
      setSigningOut(false)
    }
  }

  return <PublicPage title="Account settings">
    <p className="break-all">Signed in as {session.user.email}</p>
    <div className="flex flex-wrap gap-3">
      <a className="nexus-utility inline-flex" href="/">Back to workspace</a>
      <button type="button" className="nexus-utility" disabled={deleting || signingOut} onClick={() => void signOut()}>
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
    </div>
    <AuthenticatorSettings />
    <section className="space-y-3 rounded-xl border border-red-400/30 p-5">
      <h2 className="text-lg font-semibold text-white">Delete account</h2>
      <p>This permanently removes your account, uploads, reports and active workspace data. Save anything you need first.</p>
      <form className="max-w-sm space-y-3" onSubmit={deleteAccount}>
        <label htmlFor="delete-confirmation" className="block font-medium text-white">Type DELETE to confirm</label>
        <input id="delete-confirmation" className="nexus-auth-field" autoComplete="off" spellCheck={false}
          disabled={deleting || signingOut} required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
        {error && <p role="alert" className="nexus-warning">{error}</p>}
        <button className="rounded-lg bg-red-700 px-4 py-2 font-semibold text-white hover:bg-red-600 disabled:opacity-50"
          type="submit" disabled={confirmation !== 'DELETE' || deleting || signingOut}>{deleting ? 'Deleting account…' : 'Permanently delete account'}</button>
      </form>
    </section>
  </PublicPage>
}
