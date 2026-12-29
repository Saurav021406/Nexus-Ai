import type { ReactNode } from 'react'
import CookiePreferences from './CookiePreferences'

export const supportEmail = import.meta.env.VITE_PRIVACY_CONTACT_EMAIL?.trim() || 'welcometonexusai@gmail.com'

export function PolicyLinks() {
  return <footer className="space-y-3">
    <nav aria-label="Support and legal" className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-400">
      <a className="hover:text-emerald-200 hover:underline" href="/privacy">Privacy</a>
      <a className="hover:text-emerald-200 hover:underline" href="/terms">Terms</a>
      <a className="hover:text-emerald-200 hover:underline" href="/contact">Contact</a>
    </nav>
    <CookiePreferences />
  </footer>
}

export default function PublicPage({ title, children }: { title: string; children: ReactNode }) {
  return <div className="nexus-workspace">
    <header className="nexus-topbar">
      <div className="nexus-topbar-inner"><a href="/" className="nexus-brand">
        <span className="nexus-mark" aria-hidden="true"><span /><span /><span /><span /></span>Nexus AI
      </a></div>
    </header>
    <main className="mx-auto max-w-3xl space-y-6 px-5 py-12 sm:px-8 sm:py-16">
      <h1 className="nexus-auth-heading">{title}</h1>
      <div className="space-y-6 text-sm leading-7 text-slate-300">{children}</div>
      <PolicyLinks />
    </main>
  </div>
}
