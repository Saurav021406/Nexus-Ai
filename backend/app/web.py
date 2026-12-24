import base64
import json
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.types import Scope

from app.config import settings
from app.main import app as api, lifespan

frontend = Path(__file__).resolve().parents[2] / "frontend" / "dist"

# The parent owns the lifespan because mounted ASGI apps don't run their own.
site = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
site.mount("/api", api)


class PublicFiles(StaticFiles):
    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if isinstance(response, RedirectResponse):
            # Directory pages need no redirect through the host's HTTP proxy.
            return await super().get_response(os.path.join(path, "index.html"), scope)
        return response


def is_public_supabase_key(key: str) -> bool:
    if key == settings.supabase_service_role_key:
        return False
    if key.startswith("sb_publishable_"):
        return True
    try:
        _, payload, _ = key.split(".")
        payload += "=" * (-len(payload) % 4)
        claims = json.loads(base64.urlsafe_b64decode(payload))
    except ValueError:
        return False
    # Legacy anon keys are intended for browsers. Never return a service key.
    return isinstance(claims, dict) and claims.get("role") == "anon"


@site.get("/runtime-config.js")
def runtime_public_config():
    key = settings.supabase_public_key
    turnstile_site_key = os.getenv("VITE_TURNSTILE_SITE_KEY", "").strip()
    if not is_public_supabase_key(key) or not turnstile_site_key:
        raise HTTPException(503, "The demo's public sign-in configuration is incomplete.")
    payload = {
        "supabaseUrl": settings.supabase_url,
        "supabasePublicKey": key,
        "turnstileSiteKey": turnstile_site_key,
    }
    return Response(
        f"window.nexusPublicConfig = {json.dumps(payload)};",
        media_type="application/javascript",
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


site.mount(
    "/",
    GZipMiddleware(PublicFiles(directory=frontend, html=True), minimum_size=1024),
    name="frontend",
)
