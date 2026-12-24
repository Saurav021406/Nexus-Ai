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
    'timeout-callback': () => void
    'error-callback': () => void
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
  const [status, setStatus] = useState<'pending' | 'ready' | 'failed'>('pending')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const mount = container.current
    if (!siteKey || !mount) return
    let active = true
    let cleanup: (() => void) | undefined
    setStatus('pending')
    onToken(undefined)
    function failed() {
      if (!active) return
      onToken(undefined)
      setStatus('failed')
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
        'expired-callback': () => {
          if (!active) return
          onToken(undefined)
          setStatus('pending')
        },
        'timeout-callback': failed,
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
    {status === 'failed' && <p className="nexus-warning" role="alert">
      The security check didn’t load.{' '}
      <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Try again</button>
    </p>}
  </div>
}
