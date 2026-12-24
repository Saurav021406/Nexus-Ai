<h1 align="center">Nexus AI</h1>

<p align="center">Import a dataset, answer questions about it, and turn the findings into reports.</p>

<p align="center">
  <a href="https://workspace.nexusai.prod.page/"><strong>Open live demo</strong></a>
  · <a href="docs/development.md">Developer guide</a>
  · <a href="docs/deployment.md">Deployment</a>
</p>

<p align="center">
  <a href="https://workspace.nexusai.prod.page/">
    <img src="docs/images/workspace.jpg" width="960" alt="Nexus AI Visualize workspace with a monthly revenue chart using fictional retail data">
  </a>
  <br>
  <sub>Revenue analysis with fictional retail data.</sub>
</p>

## What you can do

1. **Prepare data.** Import spreadsheets, documents, images, or configured database snapshots. Review data quality and keep dataset versions.
2. **Explore an analysis.** Ask questions, inspect supporting rows, and build Plotly charts. Compare data across periods or groups, forecast trends, and train AutoML models.
3. **Share and monitor.** Build versioned reports, export PDF, Word, or editable PowerPoint, and receive alerts when a metric crosses its threshold.

## Run it locally

The [demo branch](https://github.com/Saurav021406/Nexus-Ai/tree/codex/nexus-ai-blitz-demo) contains the code running on Blitz Free. The first visit after a quiet period can take a moment. The [developer guide](docs/development.md) covers Python 3.11, Node.js 22.12+, Supabase setup, and tests.

```bash
git clone --branch codex/nexus-ai-blitz-demo https://github.com/Saurav021406/Nexus-Ai.git
cd Nexus-Ai
```

**Built with** React, TypeScript, Plotly, FastAPI, and Supabase. [Architecture diagram](docs/development.md#architecture)
