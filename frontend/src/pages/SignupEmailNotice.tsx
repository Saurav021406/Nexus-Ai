import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import Turnstile, { turnstileEnabled } from './Turnstile'

const resendDelayMs = 60_000

export default function SignupEmailNotice({ email, recentlyRequested, onEdit, onResetPassword, onSignIn }: {
  email: string
  recentlyRequested: boolean
  onEdit: () => void
  onResetPassword: () => void
  onSignIn: () => void
}) {
  const [availableAt, setAvailableAt] = useState(() => recentlyRequested ? Date.now() + resendDelayMs : 0)
  const [secondsLeft, setSecondsLeft] = useState(recentlyRequested ? resendDelayMs / 1000 : 0)
  const [resending, setResending] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [captchaToken, setCaptchaToken] = useState<string>()
  const [captchaAttempt, setCaptchaAttempt] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => { heading.current?.focus() }, [])

  useEffect(() => {
    function updateCountdown() {
      const remaining = Math.max(0, Math.ceil((availableAt - Date.now()) / 1000))
      setSecondsLeft(remaining)
      if (remaining === 0) window.clearInterval(timer)
    }
    const timer = window.setInterval(updateCountdown, 1000)
    updateCountdown()
    return () => window.clearInterval(timer)
  }, [availableAt])

  async function resend() {
    if (resending || Date.now() < availableAt || (turnstileEnabled && !captchaToken)) return
    setResending(true)
    setNotice('')
    setError('')
    try {
      const { error: resendError } = await supabase.auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo: window.location.origin, captchaToken },
      })
      if (resendError) {
        if (resendError.status === 429) {
          setAvailableAt(Date.now() + resendDelayMs)
          setError('Too many email requests. Please wait before trying again.')
        } else {
          setError('We couldn’t resend the confirmation email. Check the address and try again.')
        }
        return
      }
      setAvailableAt(Date.now() + resendDelayMs)
      setNotice('If this address still needs confirmation, a fresh link is on its way.')
    } catch {
      setError('We couldn’t reach the sign-in service. Please try again.')
    } finally {
      setResending(false)
      setCaptchaToken(undefined)
      setCaptchaAttempt(value => value + 1)
    }
  }

  return (
    <section className="space-y-5" aria-labelledby="signup-email-title">
      <div className="space-y-2">
        <h2 ref={heading} tabIndex={-1} id="signup-email-title" className="nexus-auth-heading">
          Check your inbox
        </h2>
        <p className="break-words text-sm leading-6 text-slate-300">
          If this address needs verification, a welcome email with a confirmation link will be sent to{' '}
          <strong className="font-semibold text-white">{email}</strong>.
        </p>
        <p className="nexus-muted">Verify your email to open your workspace.</p>
        <p className="nexus-muted">Check your spam folder for the email. Already have an account? Sign in or reset your password below.</p>
      </div>
      {notice && <p className="nexus-muted" role="status">{notice}</p>}
      {error && <p className="nexus-warning" role="alert">{error}</p>}
      {secondsLeft === 0 && <Turnstile attempt={captchaAttempt} onToken={setCaptchaToken} />}
      <button type="button" className="nexus-primary w-full" disabled={resending || secondsLeft > 0 || (turnstileEnabled && !captchaToken)}
        onClick={() => void resend()}>
        {resending ? 'Resending…' : secondsLeft > 0 ? `Resend in ${secondsLeft}s` : 'Resend confirmation email'}
      </button>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <button type="button" className="font-medium text-emerald-200 hover:underline" disabled={resending} onClick={onEdit}>
          Change email address
        </button>
        <button type="button" className="font-medium text-emerald-200 hover:underline" disabled={resending} onClick={onSignIn}>
          Back to sign in
        </button>
        <button type="button" className="font-medium text-emerald-200 hover:underline" disabled={resending} onClick={onResetPassword}>
          Forgot password?
        </button>
      </div>
    </section>
  )
}
