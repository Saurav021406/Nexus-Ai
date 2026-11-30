import PublicPage, { supportEmail } from './PublicPage'

export default function PolicyPage({ policy }: { policy: 'privacy' | 'terms' }) {
  if (policy === 'terms') return <PublicPage title="Terms of use">
    <section><h2 className="text-lg font-semibold text-white">Using Nexus AI</h2>
      <p>Use the workspace and upload data only when you have permission to do so. Keep your sign-in details private and respect other users’ access and data.</p></section>
    <section><h2 className="text-lg font-semibold text-white">Analysis and generated output</h2>
      <p>Review calculations, summaries, forecasts and exports before relying on them. AI-generated output can contain errors or omit context.</p></section>
    <section><h2 className="text-lg font-semibold text-white">Your account</h2>
      <p>You can sign out, export results from the workspace and delete your account from Account settings. Save any files or results you need before deleting your account.</p></section>
  </PublicPage>
  return <PublicPage title="Privacy policy">
    <section><h2 className="text-lg font-semibold text-white">What the workspace uses</h2>
      <p>Supabase handles your account and authentication. Nexus AI stores your profile details, uploads, analysis results and settings to provide the workspace. Your browser stores your session and language preference.</p></section>
    <section><h2 className="text-lg font-semibold text-white">Services used to process data</h2>
      <p>Email verification and alerts use the configured email service. Signup checks send only the email domain to a public DNS resolver. When enabled, Cloudflare Turnstile processes browser and network signals to prevent automated abuse of email forms. If you enable and use a third-party AI tool or workflow, relevant prompts and data may be sent to that configured provider to complete the request.</p></section>
    <section><h2 className="text-lg font-semibold text-white">Usage and diagnostics</h2>
      <p>Optional first-party analytics count workspace views by area and time. You can change your choice under Cookie preferences. Technical error diagnostics and the signed-in audit log support service reliability and account security.</p></section>
    <section><h2 className="text-lg font-semibold text-white">Managing your data</h2>
      <p>Use Account settings to delete your account and its active workspace data. Copies in backups are removed according to the backup schedule. Exports you saved elsewhere and data sent to other services follow those services’ policies.</p>
      <p>For a privacy request, email <a href={`mailto:${supportEmail}`} className="text-emerald-200 underline">{supportEmail}</a>.</p></section>
  </PublicPage>
}
