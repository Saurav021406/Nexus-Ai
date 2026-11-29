# Nexus AI

This project has grown beyond the original foundation phase and includes AutoML, RAG, and additional AI tools. The setup steps below describe the local development environment.

## 1. Create your Supabase project

1. Go to https://supabase.com, sign in, click **New project**.
2. Pick a name (e.g. `nexus-ai`), a strong DB password (save it somewhere), and a region close to you.
3. Once it's created, go to **Project Settings → API**. You'll need:
   - `Project URL`
   - `publishable` key (preferred; the app retains support for the legacy `anon public` key)
   - `service_role` key (keep this secret — backend only, never in frontend code)
4. Go to **Authentication → Providers** and make sure **Email** is enabled (it is by default). For now leave "Confirm email" on or off, your choice — off is easier while developing.

## 2. Backend setup (VS Code, terminal 1)

```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate
source .venv/bin/activate
pip install -r requirements.txt

cp .env.example .env
# set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SERVICE_ROLE_KEY

uvicorn app.main:app --reload
```

Visit http://localhost:8000/docs — you should see the FastAPI auto-generated API docs with `/health` and `/me` endpoints. `/health` should work immediately in the browser.

## 3. Frontend setup (VS Code, terminal 2 — separate terminal, backend keeps running)

```bash
cd frontend
npm install

cp .env.example .env
# set the SAME Supabase URL + publishable key (never the service-role key)
# VITE_API_BASE_URL should stay http://localhost:8000 for local dev

npm run dev
```

Visit http://localhost:5173. You should see a login screen.

## 4. Verify the full chain

1. On the login screen, click "Don't have an account? Sign up", enter any email/password (6+ chars), sign up.
2. If email confirmation is on, follow the link from Supabase before signing in.
3. Once logged in, open **Import data**. An analyst can import a small CSV and open **Data profile**. The account menu shows the role returned by the backend.

## Troubleshooting

- **CORS error in browser console**: check `CORS_ORIGINS` in `backend/.env` includes `http://localhost:5173`.
- **401 on /me**: session token might not be attached yet — refresh the page after signing in, or check that `VITE_SUPABASE_URL`/`VITE_SUPABASE_PUBLISHABLE_KEY` match your project exactly.
- **Backend won't start**: confirm `.env` exists in `backend/` (not just `.env.example`) and all three Supabase values are filled in.

## Live Monitoring email alerts

The backend checks KPIs every five minutes while it is running. A threshold crossing creates one persistent alert until the KPI returns to normal. The signed-in workspace shows unread alerts across tools. Browser notifications require permission from **Live monitoring** and work while the workspace is open.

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

## Workspace features

- **PowerPoint.** Use **PowerPoint** for an editable deck from source notes or export an approved report from **AI analysis**. Deck generation uses the project's configured AI providers.
- **Team access.** Set `NEXUS_ADMIN_USER_IDS` to the comma-separated Supabase Auth user IDs of workspace admins. In **Team access**, admins can assign analyst or viewer access. Analysts can import and run workflows. Viewers can open their own datasets and use read-only tools. Set `NEXUS_DEFAULT_ROLE=viewer` if unassigned accounts should start with viewer access. Run `backend/workspace_permissions.sql` to keep app-owned tables and the `datasets` bucket behind the API. It also provisions the report versions table if needed. Assigning roles does not share datasets across accounts.
- **Language and voice.** The workspace navigation, import and PowerPoint controls, and dataset chat support English, Hindi, and Spanish. Existing specialist panels still include English copy. In **Ask your data**, choose **Dictate** to draft a question and **Read reply** to hear the answer. Dictation and available voices depend on the browser and operating system.
- **Uploads.** JSON accepts an object, an array of records, or an object with a `records` array. ZIP supports up to 25 entries and 100 MB uncompressed. It combines tabular files with matching columns or indexes its documents and images together. PNG, JPEG, and WebP show image dimensions by default. To extract visible text and describe content, set `OPENAI_API_KEY` and `NEXUS_IMAGE_VISION_MODEL` to a configured image-capable model. When enabled, image uploads are sent to that provider during extraction.
- **Database snapshots.** In `backend/.env`, set `NEXUS_DATABASE_SOURCES=user_sales:order_date,revenue;user_inventory:sku,quantity`. Sources are public-schema tables or security-invoker views with a `user_id` column. Grant authenticated users read access to the published projection and apply RLS so each account can read its own rows. Imports use the user's token, return up to 1,000 rows per snapshot, and enter the same dataset workflow as file uploads.
- **Compare runs or versions.** Open **Root cause** and choose **Compare runs or versions**. Pick a grouping column and two values. Compare row counts, sums, averages, or the percentage of records matching a selected answer. Add a breakdown column to see each segment's contribution to the overall difference. **Compare date periods** remains available for time-based analysis.
- **Dataset readiness.** In **Data Profile**, see which tools fit the active dataset and open them directly. Use **Set a date column** to check a text date format and save it for date comparisons and forecasting. The saved setting stays with the dataset when it is reopened from history, and the source file is unchanged.
