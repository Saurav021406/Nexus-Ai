import { supabase } from './supabaseClient'

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL as string

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function apiRequest(path: string, options: RequestInit = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession()

  const headers = new Headers(options.headers)
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  if (session?.access_token) {
    headers.set('Authorization', `Bearer ${session.access_token}`)
  }

  const send = () => fetch(`${API_BASE_URL}${path}`, { ...options, headers })
  let response = await send()
  if (response.status === 401 && session && (options.method ?? 'GET').toUpperCase() === 'GET') {
    const current = (await supabase.auth.getSession()).data.session
    if (current?.user.id === session.user.id) {
      const renewed = current.access_token === session.access_token
        ? (await supabase.auth.refreshSession()).data.session : current
      if (renewed?.user.id === session.user.id && !options.signal?.aborted) {
        headers.set('Authorization', `Bearer ${renewed.access_token}`)
        response = await send()
      }
    }
  }

  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new ApiError(typeof body?.detail === 'string' ? body.detail : `Request failed (${response.status})`, response.status)
  }

  return response
}

export async function apiFetch(path: string, options: RequestInit = {}) {
  return (await apiRequest(path, options)).json()
}
