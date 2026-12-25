import { apiRequest } from './api'

const analyticsPreferenceKey = 'nexus-analytics'
let analyticsPreference: boolean | null = null

export function getAnalyticsPreference() {
  try {
    const saved = localStorage.getItem(analyticsPreferenceKey)
    return saved === 'allow' ? true : saved === 'essential' ? false : analyticsPreference
  } catch {
    return analyticsPreference
  }
}

export function setAnalyticsPreference(allowed: boolean) {
  analyticsPreference = allowed
  try { localStorage.setItem(analyticsPreferenceKey, allowed ? 'allow' : 'essential') } catch { /* Use session memory. */ }
  window.dispatchEvent(new Event('nexus-analytics-preference'))
}

export function trackWorkspaceView(area: string) {
  if (getAnalyticsPreference() !== true) return
  void apiRequest('/operations/views', { method: 'POST', body: JSON.stringify({ area }) }).catch(() => {})
}

export function trackClientError(area: 'auth' | 'public' | 'workspace') {
  void fetch(`${import.meta.env.VITE_API_BASE_URL}/operations/client-errors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ area }),
    keepalive: true,
  }).catch(() => {})
}
