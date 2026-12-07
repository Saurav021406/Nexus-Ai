# Nexus AI

**An AI workspace for exploring datasets, building reports, and monitoring metrics.**

[Open live demo](https://nexus-ai-saurav-demo.vercel.app/) · [Local setup](docs/development.md) · [Deployment guide](docs/deployment.md)

[![Nexus AI workspace with the last dataset, recent datasets, saved reports, and alerts](docs/images/workspace.jpg)](https://nexus-ai-saurav-demo.vercel.app/)

<sub>Workspace preview with fictional data.</sub>

## Features

- **Import and prepare** files or Supabase snapshots, profile columns, review cleaning changes, and track dataset versions.
- **Explore and explain** data with chat, interactive charts, source rows, custom metrics, and period or group comparisons.
- **Forecast and monitor** trends with forecasting, AutoML, and threshold alerts that reach your workspace and inbox.
- **Build and share** versioned reports, PDF and Word exports, and editable PowerPoint decks.

## Quick start

The live demo uses the [Vercel demo branch](https://github.com/Saurav021406/Nexus-Ai/tree/codex/nexus-ai-vercel-demo). For local development, clone that branch with Python 3.11 and Node.js 22.12+ available.

```bash
git clone --branch codex/nexus-ai-vercel-demo https://github.com/Saurav021406/Nexus-Ai.git
cd Nexus-Ai
```

Follow the [development guide](docs/development.md) to configure Supabase, start the frontend and API, and run the tests.

## Stack

React, TypeScript, Vite, and Plotly power the frontend. FastAPI and Python serve the analysis workflows. Supabase handles auth, Postgres, and private Storage. Vercel hosts the demo. [Architecture diagram](docs/development.md#architecture)
