<p align="center">
  <img src="https://raw.githubusercontent.com/Saurav021406/Nexus-Ai/1ee64423476fd309840a4a10811419239b6c229e/frontend/public/nexus-icon.png" width="64" height="64" alt="Nexus AI logo">
</p>

<h1 align="center">Nexus AI</h1>

<p align="center">
  An AI workspace for exploring datasets, building reports, and monitoring business metrics.
</p>

<p align="center">
  <a href="https://nexus-ai-saurav-demo.vercel.app/"><img src="https://img.shields.io/badge/Open_Live_Demo-94EBCD?style=for-the-badge&amp;logo=vercel&amp;logoColor=0C1719" alt="Open live demo"></a>
  <a href="#local-development"><img src="https://img.shields.io/badge/Local_Setup-25433E?style=for-the-badge" alt="Local setup"></a>
  <a href="https://github.com/Saurav021406/Nexus-Ai/tree/codex/nexus-ai-vercel-demo"><img src="https://img.shields.io/badge/Deployed_Source-252E35?style=for-the-badge&amp;logo=github&amp;logoColor=white" alt="Deployed source"></a>
</p>

<p align="center">
  <a href="https://nexus-ai-saurav-demo.vercel.app/"><img src="docs/images/workspace.jpg" width="900" alt="Nexus AI workspace showing the last dataset, recent datasets, saved reports, and alert navigation"></a>
</p>

<p align="center"><em>Nexus AI workspace with fictional datasets and reports.</em></p>

## Explore Nexus AI

**Import and prepare.** Bring in CSV, Excel, JSON, PDF, Word, images, and ZIP archives, or snapshot a configured Supabase source. Profile columns, preview cleaning changes, and track dataset versions.

**Explore and explain.** Ask questions in natural language, inspect the rows behind calculations, and build interactive Plotly charts. Reuse custom metrics and compare time periods or dataset groups.

**Forecast and monitor.** Train and compare AutoML models, explore scenarios, and monitor KPIs with threshold alerts. Receive opted-in emails and reopen the linked analysis from an alert.

**Build and share reports.** Assemble analysis findings, review saved versions, export approved reports as PDF or Word, and generate editable PowerPoint decks.

Workspace roles include admin, analyst, and viewer. Accounts support email verification, password recovery, GitHub sign-in, and authenticator-based two-factor authentication. Core controls are available in English, Hindi, and Spanish, with browser-dependent dictation and read-aloud in dataset chat.

## Try the demo

1. Sign in with email or GitHub. If you create an email account, confirm your address and complete your profile.
2. Choose **Import data**, preview a file, and open its **Data profile**.
3. Use **More tools** on mobile or the grouped sidebar on desktop to explore the data, ask a question, or build a chart.
4. Save an analysis and return to it from **Home**. Open **Reports** for recent saved reports or **Alerts** to manage monitors.

## Architecture

```mermaid
flowchart LR
    UI["React and Vite workspace"]
    Auth["Supabase Auth"]
    API["FastAPI"]
    Data["Supabase Postgres and Storage"]
    AI["Configured AI providers"]
    Schedule["Vercel schedule"]

    UI --> Auth
    UI --> API
    API --> Data
    API --> AI
    Schedule --> API
```

- **Frontend** uses React, TypeScript, Vite, and Plotly.
- **Backend** uses FastAPI and Python, with pandas and scikit-learn for data processing and modeling.
- **Deployment** uses Vercel for the frontend and FastAPI container. The workspace reaches the backend through the frontend's same-origin `/api` route. [Live API health](https://nexus-ai-saurav-demo.vercel.app/api/health)
- **Account and data controls** use Supabase Auth, server-side role and ownership checks, private Storage, and Cloudflare Turnstile for bot protection on email authentication.

## Local development

The demo runs from `codex/nexus-ai-vercel-demo`. Use that branch for the same features and configuration documented here. You’ll need Git, Python 3.11, Node.js 22.12 or newer, and a development Supabase project.

```bash
git clone --branch codex/nexus-ai-vercel-demo https://github.com/Saurav021406/Nexus-Ai.git
cd Nexus-Ai
```

### 1. Prepare Supabase

Start with a development project provisioned with Nexus AI’s base `public.datasets` table and private `datasets` Storage bucket. The repository SQL extends that base schema. Apply the feature SQL under `backend/` for the features you plan to use, then apply the workspace permissions script and the numbered migrations in order. Monitoring rules and alerts must be provisioned before applying the dataset-versions and alert-repeats migration. [Backend SQL](https://github.com/Saurav021406/Nexus-Ai/tree/codex/nexus-ai-vercel-demo/backend) · [Migrations](https://github.com/Saurav021406/Nexus-Ai/tree/codex/nexus-ai-vercel-demo/supabase/migrations)

Enable email authentication and set the local site URL to `http://localhost:5173`. For password recovery, allow `http://localhost:5173/?mode=reset-password` as a redirect. Set up custom SMTP if welcome and recovery emails need to reach users outside the Supabase project team. [Email template](https://github.com/Saurav021406/Nexus-Ai/blob/codex/nexus-ai-vercel-demo/supabase/templates/welcome-confirm.html) · [Auth setup notes](https://github.com/Saurav021406/Nexus-Ai/blob/codex/nexus-ai-vercel-demo/README.md#welcome-email-for-new-accounts)

### 2. Start FastAPI

In PowerShell, open a terminal from the repository root.

```powershell
Set-Location backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
```

Fill in `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in `backend/.env`. Add an AI provider key for workflows such as dataset chat or PowerPoint generation. Keep service-role keys, AI provider keys, and SMTP passwords in the backend environment. [Backend environment template](https://github.com/Saurav021406/Nexus-Ai/blob/codex/nexus-ai-vercel-demo/backend/.env.example)

```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

On macOS or Linux, use `cp .env.example .env` and `.venv/bin/python` in place of the PowerShell equivalents. FastAPI serves interactive docs at [localhost:8000/docs](http://localhost:8000/docs).

### 3. Start the frontend

Open a second terminal from the repository root.

```powershell
Set-Location frontend
npm ci
Copy-Item .env.example .env
```

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` to the same development project. Set `VITE_API_BASE_URL` to `http://localhost:8000`. Vite includes `VITE_` values in the browser bundle, so these settings use public values. [Frontend environment template](https://github.com/Saurav021406/Nexus-Ai/blob/codex/nexus-ai-vercel-demo/frontend/.env.example)

```powershell
npm run dev
```

Open [localhost:5173](http://localhost:5173), sign in, and try importing a small CSV.

## Tests and deployment

- **Backend tests** run from `backend/` with the virtual environment active. Install `pytest` and `pytest-asyncio`, then run `python -m pytest -q tests`.
- **Frontend build** runs from `frontend/` with `npm run build`.
- **Hosting and operations.** The deployed branch documents environment setup, GitHub OAuth, Turnstile hostnames, scheduled monitoring, and separate backup procedures for Postgres and Storage. Auth emails are configured in Supabase. Monitoring email is configured separately in the backend. [Deployment and operator notes](https://github.com/Saurav021406/Nexus-Ai/blob/codex/nexus-ai-vercel-demo/README.md)

For a bug report, include the workflow, browser, and steps to reproduce. Use a small fictional dataset when a file is needed. [GitHub issues](https://github.com/Saurav021406/Nexus-Ai/issues)
