# Deployment and operations

See the [development guide](development.md) for local environment setup and the Supabase schema prerequisites.

## Bot protection and two-factor authentication

1. Create a Cloudflare Turnstile widget for the site's hostname. Put its public site key in `frontend/.env` as `VITE_TURNSTILE_SITE_KEY`.
2. Build and deploy the frontend with that key, then enable CAPTCHA protection in Supabase **Authentication → Bot and Abuse Protection**, select **Turnstile**, and enter the matching secret key there. Keep the secret in Supabase. The hosted project validates tokens for email sign-in, signup, confirmation resends and reset link requests.
3. For isolated local testing, use Cloudflare's documented test key pair with a separate test Auth project. Use real widget keys on the live project.
4. Confirm Supabase project Auth allows app authenticator (TOTP) enrollment and verification. In Nexus AI, open **Account settings → Two-factor authentication → Add authenticator**, scan the QR code and verify a code. On the next sign-in, the app prompts for a fresh code. The FastAPI backend requires an AAL2 session for accounts with a verified factor.

## Publish public pages

Set `VITE_PUBLIC_SITE_URL` to the deployment's public HTTPS origin before running `npm run build`. The build generates page-specific metadata, absolute social preview URLs, a sitemap, and robots rules. Publish `frontend/dist` and configure the host to serve the generated route files and return `404.html` with a 404 status for unknown URLs. With no public origin, the build keeps its crawler block in place. The support and privacy inbox defaults to `welcometonexusai@gmail.com` and can be configured with `VITE_PRIVACY_CONTACT_EMAIL`.

For a single HTTPS service, build the root `Dockerfile` with `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_TURNSTILE_SITE_KEY`, and `VITE_PUBLIC_SITE_URL` as public build arguments. Configure the backend values from `backend/.env.example` as private runtime variables on the host. The service serves the frontend at `/` and the FastAPI backend at `/api`. Use `/api/health` as its health check. Keep at least one backend process running when monitoring rules need to run continuously.

In Cloudflare Turnstile, add the public hostname to the widget. In Supabase URL Configuration, use the stable deployment origin as the public Site URL and allow the app origin and its password reset URL ending in `/?mode=reset-password`. For a temporary phone preview, add its exact redirects to the allowlist and keep the regular Site URL.

## Vercel frontend and GitHub

Import this GitHub repository in Vercel with `frontend` as the Root Directory. The checked-in configuration runs the Vite production build and publishes `dist`. Host the FastAPI container separately to preserve uploads, ML dependencies, and the monitoring loop. Set `VITE_API_BASE_URL` to its HTTPS API address without a trailing slash, and add the exact Vercel app origin to the backend's `CORS_ORIGINS`. Set `VITE_PUBLIC_SITE_URL` to the stable Vercel or custom domain, then configure the current Supabase redirect allowlist and Turnstile hostname for that domain.

The Nexus AI Vercel frontend routes `/api/*` to the deployed Vercel container. Set `VITE_API_BASE_URL=/api` and `NEXUS_SERVE_API_SAME_ORIGIN=1` for this site. The browser keeps its existing origin for sign-in and dataset access. API responses are excluded from the rewrite cache.

To test the Vercel Container deployment, use the repository root and the Container framework preset. Set `PORT=8000`, enable Vercel system environment variables, and use the Docker build arguments listed above. The Docker build uses same-origin `/api`. Configure the backend environment on Vercel and set a random `CRON_SECRET` and independent `NEXUS_MODEL_STORAGE_SECRET` as sensitive environment variables. Vercel Schedules invokes `/api/monitoring/scheduled-check` on the configured 15-minute schedule, subject to scheduling jitter. The model storage key signs private model artifacts so predictions can resume on a new instance.

If Vercel's CLI container builder omits the Docker build arguments, set the four public `VITE_*` build values in `frontend/container-public.env` for the deployment. This file is ignored by Git and is used only in the frontend build stage. Keep backend keys and credentials in Vercel's runtime environment.

Before promoting the container deployment, verify `/api/health`, sign in with a test account, and verify an authenticated scheduler run in Vercel. Test uploads, reports, and AutoML with representative data. The Import data screen sends files above 4 MB directly to private Supabase Storage, within the Storage project's upload limits. AutoML batch prediction CSV uploads are still subject to Vercel's request-body limit.

## Render Free demo

Deploy the `codex/nexus-ai-render-demo` branch as a Render Blueprint. The root `render.yaml` provisions a single **Free** Docker web service. The Docker build serves the frontend and FastAPI under one origin and uses Render’s HTTPS service URL for the sitemap and social previews. Set `VITE_PUBLIC_SITE_URL` if a verified custom domain should be the public origin.

1. Enter the existing Supabase URL and public key for both the backend and the frontend. Set the server-only Supabase service-role key and the public Turnstile site key in the Render dashboard. Add the existing AI provider keys as runtime environment variables.
2. After Render assigns the URL, add its exact hostname to the Cloudflare Turnstile widget. Add the HTTPS origin and the `/?mode=reset-password` redirect to Supabase Auth. Keep existing sign-in redirects during verification. For a custom domain, verify the Render service before switching DNS.
3. Check `/api/health`, sign in, and test an AI response with a small test dataset. Send a signup or password recovery email through Supabase and confirm receipt. Supabase continues to send Auth emails using its own SMTP configuration.
4. Render Free blocks SMTP egress from the app. For monitoring emails, set the existing `RESEND_API_KEY` and `RESEND_FROM_EMAIL` when a verified Resend sending domain is available. Render Free can sleep when idle, so the app’s monitoring loop runs while the service is awake. Use small datasets for the demo and verify AutoML and document indexing against the Free instance’s memory limit.

## Blitz Free demo

Use the public repository and select the `codex/nexus-ai-blitz-demo` branch. The demo runs at [workspace.nexusai.prod.page](https://workspace.nexusai.prod.page/). Choose the web app option so Blitz assigns a public HTTPS address when reproducing the deployment. The Dockerfile listens on the platform's `PORT` and the frontend calls the backend through `/api`.

Configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (or the legacy anon key), `SUPABASE_SERVICE_ROLE_KEY`, `VITE_TURNSTILE_SITE_KEY` and the existing AI provider key in the app's Environment settings. The build can run before these values are entered. At runtime the browser receives the public Supabase URL and key and the Turnstile site key. Keep the service-role key and AI provider keys in the host's environment settings. Set `NVIDIA_TEXT_MODEL` to `nvidia/nemotron-3.5-lightning-30b-a3b` for the demo's text analysis. With the existing `OPENROUTER_API_KEY`, set `NVIDIA_OPENROUTER_MODEL` to `nvidia/nemotron-3.5-lightning:free` to try the free route before the direct NVIDIA endpoint.

Add `workspace.nexusai.prod.page` to the Cloudflare Turnstile widget. In Supabase Auth URL Configuration, set the Site URL to `https://workspace.nexusai.prod.page` and add that origin and `https://workspace.nexusai.prod.page/?mode=reset-password` to the redirect list. Verify a test recovery link lands on the new host.

Blitz Free sleeps after 30 minutes without visitors. Open the public page in a browser to wake it before testing the API. Supabase Cron checks monitoring rules every five minutes, including while Blitz sleeps. Supabase Auth handles signup and recovery emails.

## Optional Clerk and Resend migration

- Keep the current Supabase login working while staging Clerk. Set each imported Clerk user's `external_id` to the existing Supabase user UUID. From `backend`, run `python -m scripts.verify_clerk_mapping` with the staging `CLERK_SECRET_KEY` in the shell environment. It reports missing or duplicate mappings, unknown external IDs, and mismatches in previously verified email addresses. The UUID owns datasets and storage objects, and the existing backend uses Supabase Auth for roles, deletion, and database connector credentials. Test ownership, role checks, revocation, account deletion, and MFA in staging before cutting over.
- Enable Clerk's Turnstile-backed signup protection and verify enrollment and verification for workspace admins. On the current Supabase flow, activate `NEXUS_REQUIRE_ADMIN_MFA=true` on the backend after admins enroll their authenticators.
- For Resend monitoring emails, verify a sending domain in Resend and set `RESEND_API_KEY` and `RESEND_FROM_EMAIL` in the backend environment. The backend uses Resend when both are set and uses the existing SMTP configuration otherwise. Resend requests use the alert ID as the idempotency key. For Clerk verification and recovery emails sent through Resend, verify Clerk's signed `email.created` webhook, make delivery idempotent, and verify both message flows before turning off Clerk delivery for those templates.

## Verify the deployment

1. On the login screen, choose **Create account** and use an inbox you can access with a password of at least eight characters.
2. If email confirmation is on, follow the link from Supabase. New accounts then complete the profile before entering the workspace.
3. Open **Import data**. An analyst can import a small CSV and open **Data profile**. The account menu shows the role returned by the backend.

## Troubleshooting

- **CORS error in browser console**: check `CORS_ORIGINS` in `backend/.env` includes `http://localhost:5173`.
- **401 on /me**: session token might not be attached yet — refresh the page after signing in, or check that `VITE_SUPABASE_URL`/`VITE_SUPABASE_PUBLISHABLE_KEY` match your project exactly.
- **Backend won't start**: confirm `.env` exists in `backend/` (not just `.env.example`) and all three Supabase values are filled in.

## Welcome email for new accounts

The welcome message doubles as the email confirmation for new email-and-password accounts. After signing up, users see **Check your inbox** and can request a fresh link. After confirming, the link returns them to the workspace.

After a new signup confirms their email, the app asks for a name and an optional profession and saves them as profile metadata in Supabase. Before sending the email, the backend checks whether the domain accepts mail using Google Public DNS over HTTPS. The lookup sends only the domain. The confirmation link verifies access to the individual inbox, including when DNS is unavailable.

1. In **Authentication → SMTP Settings**, configure your email provider and authorized sender so Supabase can deliver to Gmail and other inboxes. Supabase’s built-in mailer restricts delivery to project team addresses. Supabase Auth has its own SMTP settings. If your provider allows it, you can use the sender already configured for monitoring alerts.
2. In **Supabase Dashboard → Authentication → Email Templates → Confirm sign up**, set the subject to **Welcome to Nexus AI. Confirm your email** and paste the HTML from `supabase/templates/welcome-confirm.html`. Keep the `{{ .ConfirmationURL }}` placeholders so Supabase can insert a link for each user.
3. In **Authentication → URL Configuration**, set the **Site URL** to your deployed app and allow its exact URL. Add `http://localhost:5173` for local testing. A confirmation link that returns to localhost must be opened on the machine running the app. Then enable **Confirm email** in **Authentication → Sign In / Providers**.
4. Sign up with a fresh Gmail address, open the welcome email, and follow the confirmation link. Check Spam if the message doesn’t appear.

## Live Monitoring email alerts

The Blitz deployment uses Supabase Cron to call the `nexus-monitoring` Edge Function. It checks up to 50 active rules per run, starting with the least recently checked. FastAPI can also check rules while awake. Both use the same database transaction to record a threshold crossing once. A rule can send reminder alerts if its owner configures a repeat interval. The signed-in workspace shows unread alerts across tools. Browser notifications require permission from **Live monitoring** and work while the workspace is open.

For another Supabase project, apply the monitoring tables and numbered migrations, then store that project's HTTPS Supabase URL in Vault as `nexus_monitoring_project_url`. Set `NEXUS_SMTP_PASSWORD` in Edge Function Secrets to the dedicated Nexus AI Gmail app password and deploy `nexus-monitoring` with the checked-in function configuration. The setup migration generates the private schedule credential. The function uses Gmail over TLS on port 465. Check both the Cron run and the function response. An HTTP 200 response includes the numbers checked, sent and failed. To verify delivery, cross a threshold on an email-enabled test rule and check its recipient inbox.

To enable the per-monitor **Also email me** option, set these values in `backend/.env` and restart the backend:

```env
SMTP_HOST=
SMTP_PORT=587
SMTP_USERNAME=
SMTP_PASSWORD=
SMTP_FROM_EMAIL=
```

The SMTP server must support STARTTLS on the configured port. Email alerts are sent to the signed-in Supabase account address and only for monitors where email delivery was explicitly enabled. SMTP credentials belong only in the backend environment; do not put them in the frontend or commit them.

Run `backend/monitoring_tables.sql` in the Supabase SQL Editor before deploying the updated backend. It installs the database function that records each threshold crossing. `backend/monitoring_demo_kpi.sql` provides a sample source.

## Account and operating controls

- Apply `supabase/migrations/20261129204618_app_reliability.sql` after the existing application tables are provisioned. The migration restricts direct client access to app-owned tables and the uploads bucket, adds cascading account ownership, and installs first-party diagnostics with an admin-only summary under **Usage**. Database connector projections are configured separately and continue to use their own RLS policies.
- **Account settings** has a permanent delete action for the signed-in account. It requires typing `DELETE` and verifying that the current session authenticated within the previous 15 minutes. It removes the account’s uploaded files and current workspace rows. It leaves prior backups to the operator’s configured retention schedule.
- Signup and password reset use Supabase Auth’s email and request limits. The backend also limits domain checks, uploads, and analysis requests, and returns `429` with `Retry-After`. The backend limits apply per process. Use a shared limiter or gateway policy before scaling across several API workers.
- The `/privacy` and `/terms` pages describe the current app behavior. Review the wording for your deployment, set `VITE_PRIVACY_CONTACT_EMAIL` to your public support inbox, and confirm applicable notice and retention requirements before opening the app to outside users. Unrecognized app paths render a 404 screen. Configure your production static host to serve the SPA on direct navigation to these routes.

### Database backups on the Free plan

Install PostgreSQL client tools compatible with the hosted server. In the runner's PostgreSQL service file, create a profile such as `nexus-backup` using the direct connection or session pooler from Supabase **Connect**. Use the project’s verified TLS settings and keep its password in the runner’s protected password file or secret store. The backup script accepts a profile name and does not take a connection password as an argument.

From this repository, run the following on a trusted runner with an encrypted backup destination outside the repository. Add `-Plan` to verify the destination and profile name without connecting.

```powershell
pwsh -File backend/scripts/backup-database.ps1 -PgService nexus-backup -BackupDirectory 'E:\NexusAiBackups'
```

The script lists the archive successfully before publishing it. Configure a recurring run in the runner’s scheduler and periodically restore into a disposable, isolated project to prove recovery works. Store a protected off-site copy and set a retention schedule. Export the Supabase Storage objects separately so the backed-up metadata can be paired with the uploaded files. Database archives do not contain the object bytes. Supabase’s project settings and OAuth or SMTP credentials also have their own configuration and recovery process.

On Windows, `backend/scripts/backup-encrypted.ps1` supports an owner-restricted destination and a PostgreSQL credential protected with Windows DPAPI. It checks that `pg_restore` can read the complete archive before publishing an encrypted `.dump.dpapi` file and keeps the unencrypted archive in memory. Use `-VerifyArchive` with `-PgBin` to verify an encrypted file under the same Windows account. DPAPI backups require that account’s Windows encryption keys for recovery. Use a separately recoverable encrypted off-site backup for laptop-loss recovery.

Run `python -m scripts.backup_storage --destination <protected-directory>` from `backend` with the backend environment configured to export the private `datasets` bucket on Windows. The script encrypts object data and the manifest with DPAPI, checks the object inventory before and after export, and verifies each object's size and SHA-256 hash before publishing the archive. Run `python -m scripts.backup_storage --verify <archive.zip>` under the same Windows account to check a saved archive.

## Workspace features

- **PowerPoint.** Use **PowerPoint** for an editable deck from source notes or export an approved report from **AI analysis**. Deck generation uses the project's configured AI providers.
- **Team access.** Set `NEXUS_ADMIN_USER_IDS` to the comma-separated Supabase Auth user IDs of workspace admins. In **Team access**, admins can assign analyst or viewer access. Analysts can import and run workflows. Viewers can open their own datasets and use read-only tools. Set `NEXUS_DEFAULT_ROLE=viewer` if unassigned accounts should start with viewer access. Run `backend/workspace_permissions.sql` to keep app-owned tables and the `datasets` bucket behind the API. It also provisions the report versions table if needed. Assigning roles does not share datasets across accounts.
- **Language and voice.** The workspace navigation, import and PowerPoint controls, and dataset chat support English, Hindi, and Spanish. Existing specialist panels still include English copy. In **Ask your data**, choose **Dictate** to draft a question and **Read reply** to hear the answer. Dictation and available voices depend on the browser and operating system.
- **Uploads.** JSON accepts an object, an array of records, or an object with a `records` array. ZIP supports up to 25 entries and 100 MB uncompressed. It combines tabular files with matching columns or indexes its documents and images together. PNG, JPEG, and WebP show image dimensions by default. To extract visible text and describe content, set `OPENAI_API_KEY` and `NEXUS_IMAGE_VISION_MODEL` to a configured image-capable model. When enabled, image uploads are sent to that provider during extraction.
- **Database snapshots.** In `backend/.env`, set `NEXUS_DATABASE_SOURCES=user_sales:order_date,revenue;user_inventory:sku,quantity`. Sources are public-schema tables or security-invoker views with a `user_id` column. Grant authenticated users read access to the published projection and apply RLS so each account can read its own rows. Imports use the user's token, return up to 1,000 rows per snapshot, and enter the same dataset workflow as file uploads.
- **Compare runs or versions.** Open **Root cause** and choose **Compare runs or versions**. Pick a grouping column and two values. Compare row counts, sums, averages, or the percentage of records matching a selected answer. Add a breakdown column to see each segment's contribution to the overall difference. **Compare date periods** remains available for time-based analysis.
- **Dataset readiness.** In **Data Profile**, see which tools fit the active dataset and open them directly. Use **Set a date column** to check a text date format and save it for date comparisons and forecasting. The saved setting stays with the dataset when it is reopened from history, and the source file is unchanged.
- **Verified chat calculations.** In **Ask your data**, enable **Show calculation** and ask a tabular question. Open the formula, filters, group results, and supporting rows, or download the evidence CSV. Grouped questions and complex filters use the configured AI providers to interpret the question. Nexus AI computes the numeric result from the dataset.
- **Custom metrics.** Use **Custom metrics** to define a count, sum, average, matching rate, or percentage ratio of sums. Save the definition with the dataset and reuse it in a grouped chart or in **Root cause → Compare runs or versions**.
- **Review data quality fixes.** In **Clean data**, scan for exact duplicates, label variants, and invalid numeric values. Set an allowed range when you know the business rule. Select findings, preview their changes, and save a separate cleaned version to download.
