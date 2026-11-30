import json
import re

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app.config import settings
from app.deps import require_editor
from app.routers.upload import profile_dataframe, store_dataset
from app.services.upload_formats import records_dataframe

router = APIRouter(prefix="/connectors/database", tags=["connectors"])
IDENTIFIER = re.compile(r"[a-zA-Z_][a-zA-Z_0-9]{0,62}")
MAX_ROWS = 1000


def configured_sources() -> dict[str, list[str]]:
    # Format: view:column_a,column_b;other_view:column_c
    sources = {}
    for entry in settings.nexus_database_sources.split(";"):
        table, _, projection = entry.strip().partition(":")
        columns = [column.strip() for column in projection.split(",")]
        if IDENTIFIER.fullmatch(table) and all(IDENTIFIER.fullmatch(column) for column in columns):
            sources[table] = list(dict.fromkeys(columns))
    return sources


class DatabaseImport(BaseModel):
    source: str


@router.get("/sources")
def list_sources(user=Depends(require_editor)):
    return {"sources": list(configured_sources()), "max_rows": MAX_ROWS}


@router.post("/import")
def import_snapshot(payload: DatabaseImport, request: Request, user=Depends(require_editor)):
    columns = configured_sources().get(payload.source)
    if not columns:
        raise HTTPException(404, "This database source is not configured.")
    try:
        response = httpx.get(
            f"{settings.supabase_url.rstrip('/')}/rest/v1/{payload.source}",
            headers={
                "apikey": settings.supabase_public_key,
                "Authorization": f"Bearer {request.state.access_token}",
                "Prefer": "count=exact",
            },
            params={"select": ",".join(columns), "user_id": f"eq.{user.id}", "limit": MAX_ROWS},
            timeout=20,
        )
        response.raise_for_status()
        records = response.json()
    except (httpx.HTTPError, ValueError) as error:
        raise HTTPException(502, "Could not read the database source with your account permissions.") from error
    if not records:
        raise HTTPException(422, "This source has no readable rows for your account.")
    count = response.headers.get("Content-Range", "").rsplit("/", 1)[-1]
    if count.isdigit() and int(count) > len(records):
        raise HTTPException(422, f"The view returns too many rows. Limit it to {min(MAX_ROWS, len(records))} rows per user.")
    try:
        dataframe = records_dataframe(records)
    except (ValueError, TypeError) as error:
        raise HTTPException(422, "The database source did not return usable records.") from error
    filename = f"{payload.source}.json"
    return store_dataset(
        filename, filename, json.dumps(records, ensure_ascii=False).encode("utf-8"),
        profile_dataframe(dataframe), user.id,
    )
