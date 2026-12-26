FROM node:22-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/ ./
RUN ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci

ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
ARG VITE_TURNSTILE_SITE_KEY
ARG VITE_PUBLIC_SITE_URL
ARG RENDER_EXTERNAL_URL
ARG VERCEL_ENV
ENV VITE_API_BASE_URL=/api
ENV NEXUS_SERVE_API_SAME_ORIGIN=1
RUN if [ -f container-public.env ]; then \
      VERCEL_ENV=production node --env-file=container-public.env /usr/local/bin/npm run build; \
    elif [ -z "$VITE_SUPABASE_URL$VITE_SUPABASE_PUBLISHABLE_KEY$VITE_TURNSTILE_SITE_KEY" ]; then \
      VITE_PUBLIC_SITE_URL="${VITE_PUBLIC_SITE_URL:-https://workspace.nexusai.prod.page}" \
        VITE_RUNTIME_PUBLIC_CONFIG=1 npm run build; \
    else \
      test -n "$VITE_SUPABASE_URL" && test -n "$VITE_SUPABASE_PUBLISHABLE_KEY" && \
      test -n "$VITE_TURNSTILE_SITE_KEY" && \
      VITE_PUBLIC_SITE_URL="${VITE_PUBLIC_SITE_URL:-$RENDER_EXTERNAL_URL}" npm run build; \
    fi

FROM python:3.11-slim-bookworm
WORKDIR /app/backend
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch && pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY --from=frontend /app/frontend/dist /app/frontend/dist
EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn app.web:site --host 0.0.0.0 --port ${PORT:-8000}"]
