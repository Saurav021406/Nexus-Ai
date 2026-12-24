/// <reference types="vite/client" />

interface Window {
  nexusPublicConfig?: {
    supabaseUrl: string
    supabasePublicKey: string
    turnstileSiteKey: string
  }
}
