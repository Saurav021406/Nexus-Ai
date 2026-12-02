from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

from app.main import app as api, lifespan

frontend = Path(__file__).resolve().parents[2] / "frontend" / "dist"

# The parent owns the lifespan because mounted ASGI apps don't run their own.
site = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
site.mount("/api", api)
site.mount(
    "/",
    GZipMiddleware(StaticFiles(directory=frontend, html=True), minimum_size=1024),
    name="frontend",
)
