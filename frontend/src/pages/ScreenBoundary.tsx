import { Component, type ReactNode } from 'react'
import { trackClientError } from '../lib/telemetry'
import PublicPage from './PublicPage'

export default class ScreenBoundary extends Component<{
  children: ReactNode; area: 'auth' | 'public' | 'workspace'
}, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() { return { failed: true } }

  componentDidCatch() { trackClientError(this.props.area) }

  render() {
    if (!this.state.failed) return this.props.children
    return <PublicPage title="This page couldn’t load">
      <p>Reload Nexus AI and try again.</p>
      <button type="button" className="nexus-primary" onClick={() => window.location.reload()}>Reload page</button>
    </PublicPage>
  }
}
