import { isAuthError } from '@supabase/supabase-js'
import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../lib/api'
import { isGitHubSignInEnabled, supabase } from '../lib/supabaseClient'
import AuthCard, { authFieldClass } from './AuthCard'
import SignupEmailNotice from './SignupEmailNotice'
import Turnstile, { turnstileEnabled } from './Turnstile'

type AuthMode = 'sign-in' | 'sign-up' | 'forgot-password' | 'resend-confirmation'

const expiredConfirmationMessage = 'This confirmation link has expired. Request a fresh email below.'

function authCallbackError() {
  if (typeof window === 'undefined') return null
  const search = new URLSearchParams(window.location.search)
  const hash = new URLSearchParams(window.location.hash.slice(1))
  const code = search.get('error_code') || hash.get('error_code') || search.get('error') || hash.get('error')
  if (code === 'otp_expired') return expiredConfirmationMessage
  if (code === 'access_denied') return 'Sign-in wasn’t completed. You can try again or continue with email.'
  if (code) return 'We couldn’t complete sign-in. Try again or continue with email.'
  return null
}

const commonEmailDomainTypos: Record<string, string> = {
  'gmail.con': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'outlok.com': 'outlook.com',
  'yaho.com': 'yahoo.com',
}

function signupEmailDomain(address: string) {
  const [mailbox, domain, extra] = address.split('@')
  if (!mailbox || !domain || extra !== undefined || address.length > 254 || mailbox.length > 64) return null
  if (mailbox.startsWith('.') || mailbox.endsWith('.') || mailbox.includes('..')) return null
  const labels = domain.split('.')
  if (labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null
  return domain.toLowerCase()
}

async function hasInvalidSignupDomain(domain: string) {
  try {
    const query = new URLSearchParams({ domain })
    const result = await apiFetch(`/signup/email-domain?${query}`, { signal: AbortSignal.timeout(3200) })
    return result.status === 'invalid'
  } catch {
    // If DNS is unavailable, Supabase's confirmation email still verifies ownership.
    return false
  }
}

export default function Login({ onLoggedIn, signedIn = false }: { onLoggedIn: () => void; signedIn?: boolean }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<AuthMode>(() =>
    new URLSearchParams(window.location.search).get('mode') === 'forgot-password' ? 'forgot-password' : 'sign-in',
  )
  const [confirmation, setConfirmation] = useState<{ email: string; recentlyRequested: boolean } | null>(null)
  const [error, setError] = useState(authCallbackError)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [resetSent, setResetSent] = useState(false)
  const [loading, setLoading] = useState(false)
  const [oauthLoading, setOauthLoading] = useState(false)
  const [githubEnabled, setGithubEnabled] = useState(false)
  const [captchaToken, setCaptchaToken] = useState<string>()
  const [waitingForVerification, setWaitingForVerification] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const submitting = useRef(false)

  useEffect(() => {
    if (waitingForVerification && captchaToken) formRef.current?.requestSubmit()
  }, [waitingForVerification, captchaToken])

  function cancelVerification() {
    setWaitingForVerification(false)
    setCaptchaToken(undefined)
  }
  const signupHeading = useRef<HTMLHeadingElement>(null)
  const emailInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (mode === 'sign-up' && !confirmation) signupHeading.current?.focus()
  }, [mode, confirmation])

  useEffect(() => {
    const controller = new AbortController()
    void isGitHubSignInEnabled(AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]))
      .then((enabled) => { if (!controller.signal.aborted) setGithubEnabled(enabled) })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (emailError && !loading) emailInput.current?.focus()
  }, [emailError, loading])

  function changeMode(next: AuthMode) {
    if (signedIn && next === 'sign-in') {
      window.location.assign('/')
      return
    }
    if (next === 'sign-in') {
      const url = new URL(window.location.href)
      if (url.searchParams.get('mode') === 'forgot-password') {
        url.searchParams.delete('mode')
        window.history.replaceState(window.history.state, '', url)
      }
    }
    setError(null)
    setEmailError(null)
    setResetSent(false)
    cancelVerification()
    if (next !== 'sign-up') setPassword('')
    setMode(next)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (submitting.current || loading || oauthLoading || confirmation) return
    if (turnstileEnabled && !captchaToken) {
      setError(null)
      setWaitingForVerification(true)
      return
    }
    submitting.current = true
    setError(null)
    setEmailError(null)
    setLoading(true)

    try {
      const address = email.trim()
      if (mode === 'forgot-password') {
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(address, {
          redirectTo: `${window.location.origin}/?mode=reset-password`,
          captchaToken,
        })
        if (resetError) throw resetError
        setResetSent(true)
        return
      }

      if (mode === 'resend-confirmation') {
        const { error: resendError } = await supabase.auth.resend({
          type: 'signup',
          email: address,
          options: { emailRedirectTo: window.location.origin, captchaToken },
        })
        if (resendError) throw resendError
        setConfirmation({ email: address, recentlyRequested: true })
        return
      }

      if (mode === 'sign-up') {
        const domain = signupEmailDomain(address)
        if (!domain) {
          setEmailError('Enter a complete email address, like you@example.com.')
          return
        }
        if (await hasInvalidSignupDomain(domain)) {
          setEmailError('This email domain can’t receive mail. Check the address and try again.')
          return
        }
        const { data, error: signupError } = await supabase.auth.signUp({
          email: address,
          password,
          options: {
            emailRedirectTo: window.location.origin,
            captchaToken,
            data: { profile_setup_required: true },
          },
        })
        if (signupError?.code === 'email_address_invalid') {
          setEmailError('This email address is invalid. Check it and try again.')
          return
        }
        if (signupError?.code === 'over_email_send_rate_limit') {
          setError('Too many confirmation emails were requested. Wait a few minutes and try again.')
          return
        }
        if (signupError?.code === 'invalid_credentials') {
          setError('We couldn’t create the account. Check your email and password.')
          return
        }
        if (signupError) throw signupError
        setPassword('')
        if (!data.session) {
          setConfirmation({ email: address, recentlyRequested: true })
          return
        }
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: address, password, options: { captchaToken },
        })
        if (signInError?.code === 'email_not_confirmed') {
          setPassword('')
          setConfirmation({ email: address, recentlyRequested: false })
          return
        }
        if (signInError?.code === 'invalid_credentials') {
          setError('Email or password is incorrect. Try again or reset your password.')
          return
        }
        if (signInError) throw signInError
      }
      onLoggedIn()
    } catch (requestError) {
      if (isAuthError(requestError) && requestError.code === 'captcha_failed') {
        setError('The security check wasn’t accepted. Wait for it to refresh, then try again.')
      } else if (isAuthError(requestError) && requestError.status === 429 &&
        (mode === 'forgot-password' || mode === 'resend-confirmation')) {
        setError('Too many email requests. Wait a minute and try again.')
      } else {
        setError(requestError instanceof Error ? requestError.message : 'Authentication request failed.')
      }
    } finally {
      setLoading(false)
      submitting.current = false
      cancelVerification()
    }
  }

  async function handleGitHubSignIn() {
    if (loading || oauthLoading || !githubEnabled) return
    setError(null)
    cancelVerification()
    setOauthLoading(true)

    try {
      const { data, error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: 'github',
        options: { redirectTo: window.location.origin, skipBrowserRedirect: true },
      })
      if (oauthError || !data.url) throw oauthError || new Error('Missing sign-in URL')
      window.location.assign(data.url)
    } catch {
      setError('GitHub sign-in couldn’t start. Try again or continue with email.')
      setOauthLoading(false)
    }
  }

  const isSignIn = mode === 'sign-in'
  const isSignUp = mode === 'sign-up'
  const isForgotPassword = mode === 'forgot-password'
  const isResendConfirmation = mode === 'resend-confirmation'
  const isEmailLinkRequest = isForgotPassword || isResendConfirmation
  const backLabel = signedIn ? 'Back to workspace' : 'Back to sign in'
  const canSubmit = !loading && !oauthLoading && !waitingForVerification
  const emailDomain = isSignUp ? signupEmailDomain(email.trim()) : null
  const suggestedDomain = emailDomain ? commonEmailDomainTypos[emailDomain] : undefined
  const suggestedEmail = suggestedDomain ? `${email.trim().split('@')[0]}@${suggestedDomain}` : undefined

  return (
    <AuthCard>
      {confirmation ? (
        <SignupEmailNotice email={confirmation.email} recentlyRequested={confirmation.recentlyRequested}
          onEdit={() => { setConfirmation(null); setEmailError(null) }}
          onResetPassword={() => { setConfirmation(null); changeMode('forgot-password') }}
          onSignIn={() => { setConfirmation(null); changeMode('sign-in') }} />
      ) : resetSent ? (
        <section className="space-y-5" aria-labelledby="reset-sent-heading">
          <h1 id="reset-sent-heading" className="nexus-auth-heading">Check your inbox</h1>
          <p role="status" className="nexus-muted">If an account exists for <strong className="break-all">{email.trim()}</strong>, a password reset link is on its way. Check your spam folder if it doesn’t arrive.</p>
          <button type="button" className="nexus-primary w-full" onClick={() => changeMode('sign-in')}>{backLabel}</button>
        </section>
      ) : (
        <form ref={formRef} onSubmit={handleSubmit} className="space-y-6">
          <header className="space-y-2">
            <h1 ref={isSignUp ? signupHeading : undefined} tabIndex={isSignUp ? -1 : undefined} className="nexus-auth-heading">
              {isResendConfirmation ? 'Resend confirmation email' : isForgotPassword ? 'Reset your password' : isSignIn ? 'Sign in to Nexus AI' : 'Create your account'}
            </h1>
            {isSignUp && <p className="nexus-muted">Use an email address you can access. We’ll send you a link to confirm it.</p>}
            {isForgotPassword && <p className="nexus-muted">Enter your account email to get a reset link.</p>}
            {isResendConfirmation && <p className="nexus-muted">Enter the email address you used to create your account.</p>}
          </header>

          <div className="space-y-4">
            <div className="space-y-2">
              <label htmlFor="login-email" className="block text-xs font-medium text-slate-300">Email address</label>
              <input
                id="login-email"
                name="email"
                readOnly={waitingForVerification}
                ref={emailInput}
                type="email"
                autoComplete="email"
                required
                maxLength={isSignUp ? 254 : undefined}
                disabled={loading}
                aria-invalid={Boolean(emailError)}
                aria-describedby={emailError ? 'signup-email-error' : undefined}
                value={email}
                onChange={(event) => { setEmail(event.target.value); setEmailError(null) }}
                onInvalid={(event) => {
                  if (isSignUp && event.currentTarget.validity.typeMismatch) setEmailError('Enter a valid email address, like you@example.com.')
                }}
                placeholder="you@company.com"
                className={authFieldClass}
              />
              {emailError && <p id="signup-email-error" role="alert" className="text-sm text-red-300">{emailError}</p>}
              {suggestedEmail && <p className="break-all text-sm text-slate-300">
                Did you mean{' '}
                <button type="button" disabled={loading} className="text-emerald-200 underline"
                  onClick={() => { setEmail(suggestedEmail); setEmailError(null); emailInput.current?.focus() }}>{suggestedEmail}</button>?
              </p>}
            </div>

            {!isEmailLinkRequest && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor="login-password" className="block text-xs font-medium text-slate-300">Password</label>
                  {isSignIn && (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => changeMode('forgot-password')}
                      className="text-xs font-medium text-emerald-200 hover:underline"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  id="login-password"
                  name="password"
                  readOnly={waitingForVerification}
                  type="password"
                  autoComplete={isSignIn ? 'current-password' : 'new-password'}
                  required
                  minLength={isSignUp ? 8 : undefined}
                  disabled={loading}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isSignUp ? 'At least 8 characters' : 'Enter your password'}
                  className={authFieldClass}
                />
              </div>
            )}
          </div>

          {error && (
            <div className="space-y-2 rounded-xl border border-red-500/20 bg-red-500/[0.06] px-3.5 py-3 text-sm text-red-300">
              <p role="alert">{error}</p>
              {isSignIn && error === expiredConfirmationMessage && (
                <button type="button" className="font-medium underline" onClick={() => changeMode('resend-confirmation')}>
                  Resend confirmation email
                </button>
              )}
            </div>
          )}
          {waitingForVerification && !loading && <div className="space-y-2">
            <Turnstile key={mode} attempt={0} onToken={setCaptchaToken} />
            <p className="nexus-muted" role="status">
              {isForgotPassword ? 'Your reset request will be sent as soon as verification completes.' : 'Your form will be submitted as soon as verification completes.'}
            </p>
            <button type="button" onClick={cancelVerification} className="text-sm underline">Cancel verification</button>
          </div>}

          <div className="nexus-mobile-submit">
              <button
                type="submit"
                disabled={!canSubmit}
                className="nexus-primary w-full"
              >
                {loading
                  ? 'Please wait...'
                  : waitingForVerification ? 'Waiting for verification'
                    : isResendConfirmation ? 'Send confirmation email'
                    : isForgotPassword ? 'Send reset link'
                      : isSignIn ? 'Sign in' : 'Create account'}
              </button>
          </div>
          <div className="space-y-4">
              {isEmailLinkRequest && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => changeMode('sign-in')}
                  className="w-full rounded-xl border border-slate-700/80 px-4 py-3 text-sm font-medium text-slate-300 transition hover:bg-white/[0.04] hover:text-white"
                >
                  {backLabel}
                </button>
              )}

            {!isEmailLinkRequest && githubEnabled && (
              <button type="button" disabled={loading || oauthLoading}
                onClick={() => void handleGitHubSignIn()} className="nexus-auth-provider w-full">
                <svg viewBox="0 0 24 24" className="h-5 w-5 fill-current" aria-hidden="true">
                    <path d="M12 .9a11.1 11.1 0 0 0-3.51 21.63c.56.1.76-.24.76-.54v-2.08c-3.1.67-3.76-1.32-3.76-1.32-.5-1.28-1.24-1.62-1.24-1.62-1.02-.7.08-.69.08-.69 1.13.08 1.73 1.16 1.73 1.16 1 .1.76 2.3 3.87 1.63.1-.73.4-1.23.7-1.52-2.48-.28-5.09-1.24-5.09-5.52 0-1.22.44-2.22 1.16-3-.12-.29-.5-1.43.11-2.98 0 0 .95-.3 3.05 1.15a10.6 10.6 0 0 1 5.55 0c2.1-1.43 3.05-1.15 3.05-1.15.61 1.55.23 2.7.11 2.98.72.78 1.16 1.78 1.16 3 0 4.29-2.61 5.23-5.1 5.51.4.35.76 1.03.76 2.08v3.08c0 .3.2.65.77.54A11.1 11.1 0 0 0 12 .9Z" />
                  </svg>
                {oauthLoading ? 'Connecting…' : 'Continue with GitHub'}
              </button>
            )}

            {!isEmailLinkRequest && (
              <p className="text-center text-sm text-slate-400">
                {isSignIn ? "Don't have an account?" : 'Already have an account?'}{' '}
                <button
                  type="button"
                  disabled={loading || oauthLoading}
                  onClick={() => changeMode(isSignIn ? 'sign-up' : 'sign-in')}
                  className="font-medium text-emerald-200 hover:underline"
                >
                  {isSignIn ? 'Create account' : 'Sign in'}
                </button>
                {isSignIn && <a href="/example-analysis" className="mt-2 block text-emerald-200 underline">
                  See an example analysis
                </a>}
              </p>
            )}
          </div>
        </form>
      )}
    </AuthCard>
  )
}
