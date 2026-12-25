import { useEffect, useRef, useState } from 'react'

const siteKey = (window.nexusPublicConfig?.turnstileSiteKey || import.meta.env.VITE_TURNSTILE_SITE_KEY)?.trim()
export const turnstileEnabled = Boolean(siteKey)

type TurnstileClient = {
  render(container: HTMLElement, options: {
    sitekey: string
    theme: 'dark'
    size: 'flexible'
    appearance: 'interaction-only'
    callback: (token: string) => void
    'expired-callback': () => void
    'before-interactive-callback': () => void
    'after-interactive-callback': () => void
    'refresh-expired': 'manual'
    'refresh-timeout': 'manual'
    retry: 'never'
    'timeout-callback': () => void
    'error-callback': (code: string) => void
  }): string
  remove(id: string): void
}

const turnstileWindow = window as Window & { turnstile?: TurnstileClient }
let scriptLoad: Promise<TurnstileClient> | undefined

function loadTurnstile() {
  if (turnstileWindow.turnstile) return Promise.resolve(turnstileWindow.turnstile)
  scriptLoad ??= new Promise<TurnstileClient>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    function failed() {
      window.clearTimeout(timeout)
      script.remove()
      scriptLoad = undefined
      reject(new Error('Could not load Turnstile'))
    }
    const timeout = window.setTimeout(failed, 12_000)
    script.onerror = failed
    script.onload = () => {
      const client = turnstileWindow.turnstile
      if (!client) return failed()
      window.clearTimeout(timeout)
      resolve(client)
    }
    document.head.append(script)
  })
  return scriptLoad
}

export default function Turnstile({ attempt, onToken }: { attempt: number; onToken: (token?: string) => void }) {
  const container = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'pending' | 'interactive' | 'ready' | 'expired' | 'failed' | 'unconfigured'>('pending')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const mount = container.current
    if (!siteKey || !mount) return
    let active = true
    let cleanup: (() => void) | undefined
    setStatus('pending')
    onToken(undefined)
    function failed(code?: unknown) {
      if (!active) return
      onToken(undefined)
      setStatus(String(code) === '110200' ? 'unconfigured' : 'failed')
    }
    void loadTurnstile().then(client => {
      if (!active) return
      const id = client.render(mount, {
        sitekey: siteKey,
        theme: 'dark',
        size: 'flexible',
        appearance: 'interaction-only',
        callback: token => {
          if (!active) return
          onToken(token)
          setStatus('ready')
        },
        'refresh-expired': 'manual',
        'refresh-timeout': 'manual',
        retry: 'never',
        'before-interactive-callback': () => { if (active) setStatus('interactive') },
        'after-interactive-callback': () => { if (active) setStatus(s => s === 'interactive' ? 'pending' : s) },
        'expired-callback': () => {
          if (!active) return
          onToken(undefined)
          setStatus('expired')
        },
        'timeout-callback': () => {
          if (active) {
            onToken(undefined)
            setStatus('expired')
          }
        },
        'error-callback': failed,
      })
      cleanup = () => client.remove(id)
    }).catch(failed)
    return () => { active = false; cleanup?.() }
  }, [attempt, onToken, retry])

  if (!siteKey) return null
  return <div className="space-y-2">
    <div ref={container} />
    {status === 'pending' && <p role="status" className="nexus-muted">Running Cloudflare security check…</p>}
    {status === 'interactive' && <p role="status" className="nexus-muted">Complete the Cloudflare checkbox above to continue.</p>}
    {(status === 'failed' || status === 'expired') && <p className="nexus-warning" role="alert">
      {status === 'expired' ? 'Verification expired. Start a fresh check to continue.' : 'Could not complete verification. Check your connection and retry.'}{' '}
      <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Try again</button>
    </p>}
    {status === 'unconfigured' && <p className="nexus-warning" role="alert">
      Email sign-in is unavailable until security verification is configured for this address.{' '}
      <a className="underline" href="/contact">Contact support</a>
    </p>}
  </div>
}
