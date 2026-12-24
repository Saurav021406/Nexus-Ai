import { createClient } from '@supabase/supabase-js'

const runtimeConfig = window.nexusPublicConfig
const supabaseUrl = (runtimeConfig?.supabaseUrl || import.meta.env.VITE_SUPABASE_URL) as string
const supabasePublicKey = (
  runtimeConfig?.supabasePublicKey ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY
) as string

if (!supabaseUrl || !supabasePublicKey) {
  console.warn(
    'Missing VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY. Copy .env.example to .env and fill in your Supabase project keys.'
  )
}

export const supabase = createClient(supabaseUrl, supabasePublicKey)

export async function isGitHubSignInEnabled(signal: AbortSignal) {
  const response = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/settings`, {
    headers: { apikey: supabasePublicKey },
    signal,
  })
  if (!response.ok) throw new Error('Couldn’t load sign-in options.')
  const settings = await response.json()
  return settings.external?.github === true
}
