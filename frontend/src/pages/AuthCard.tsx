import type { ReactNode } from 'react'
import { PolicyLinks } from './PublicPage'

export const authFieldClass = 'nexus-auth-field'

export default function AuthCard({ children }: { children: ReactNode }) {
  return (
    <main className="nexus-workspace nexus-auth">
      <header className="nexus-auth-header">
        <a href="/" className="nexus-brand" aria-label="Nexus AI home">
          <span className="nexus-mark" aria-hidden="true"><span /><span /><span /><span /></span>
          <span>Nexus AI<small>Data workspace</small></span>
        </a>
      </header>
      <div className="nexus-auth-layout">
        <div className="nexus-auth-content space-y-6">{children}<PolicyLinks /></div>
        <figure className="nexus-auth-visual">
          <img src="/nexus-auth-studio.webp" alt="Colleagues working together in a studio" />
          <figcaption>Find the story in your data.</figcaption>
        </figure>
      </div>
    </main>
  )
}
