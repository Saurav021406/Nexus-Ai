# Development guide

## Local development

The demo runs from `codex/nexus-ai-vercel-demo`. Use that branch for the same features and configuration documented here. You’ll need Git, Python 3.11, Node.js 22.12 or newer, and a development Supabase project.

```bash
git clone --branch codex/nexus-ai-vercel-demo https://github.com/Saurav021406/Nexus-Ai.git
cd Nexus-Ai
```

### 1. Prepare Supabase

Start with a development project provisioned with Nexus AI’s base `public.datasets` table and private `datasets` Storage bucket. The repository SQL extends that base schema. Apply the feature SQL under `backend/` for the features you plan to use, then apply the workspace permissions script and the numbered migrations in order. Monitoring rules and alerts must be provisioned before applying the dataset-versions and alert-repeats migration. [Backend SQL](https://github.com/Saurav021406/Nexus-Ai/tree/codex/nexus-ai-vercel-demo/backend) · [Migrations](https://github.com/Saurav021406/Nexus-Ai/tree/codex/nexus-ai-vercel-demo/supabase/migrations)

Enable email authentication and set the local site URL to `http://localhost:5173`. For password recovery, allow `http://localhost:5173/?mode=reset-password` as a redirect. Set up custom SMTP if welcome and recovery emails need to reach users outside the Supabase project team. [Email template](https://github.com/Saurav021406/Nexus-Ai/blob/codex/nexus-ai-vercel-demo/supabase/templates/welcome-confirm.html) · [Auth setup notes](deployment.md#welcome-email-for-new-accounts)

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

## Tests and hosting

- **Backend tests** run from `backend/` with the virtual environment active. Install `pytest` and `pytest-asyncio`, then run `python -m pytest -q tests`.
- **Frontend build** runs from `frontend/` with `npm run build`.
- **Hosting and operations.** The deployed branch documents environment setup, GitHub OAuth, Turnstile hostnames, scheduled monitoring, and separate backup procedures for Postgres and Storage. Auth emails are configured in Supabase. Monitoring email is configured separately in the backend. [Deployment and operator notes](deployment.md)

For a bug report, include the workflow, browser, and steps to reproduce. Use a small fictional dataset when a file is needed. [GitHub issues](https://github.com/Saurav021406/Nexus-Ai/issues)

## Architecture

```mermaid
flowchart LR
    UI["React and Vite workspace"]
    Auth["Supabase Auth"]
    API["FastAPI"]
    Data["Supabase Postgres and Storage"]
    AI["Configured AI providers"]
    Schedule["Monitoring loop"]

    UI --> Auth
    UI --> API
    API --> Data
    API --> AI
    Schedule --> API
```

- **Frontend** uses React, TypeScript, Vite, and Plotly.
- **Backend** uses FastAPI and Python, with pandas and scikit-learn for data processing and modeling.
- **Deployment** uses one Docker service on Blitz Free for the frontend and FastAPI. The workspace reaches the backend through the frontend's same-origin `/api` route. [Live API health](https://workspace.nexusai.prod.page/api/health)
- **Account and data controls** use Supabase Auth, server-side role and ownership checks, private Storage, and Cloudflare Turnstile for bot protection on email authentication.
