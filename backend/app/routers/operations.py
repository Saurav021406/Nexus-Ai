import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict

from app.deps import require_admin
from app.services.rate_limiter import check_and_record, rate_limit
from app.supabase_client import supabase_admin

router = APIRouter(prefix="/operations", tags=["operations"])
logger = logging.getLogger(__name__)

WorkspaceArea = Literal[
    "upload", "profile", "analysis", "agent", "chat", "forecast", "automl", "root-cause",
    "recommendations", "meeting", "email", "monitoring", "audit-logs", "clean", "eda",
    "visualize", "history", "usage", "team", "presentations", "metrics", "account",
]


class PageView(BaseModel):
    model_config = ConfigDict(extra="forbid")
    area: WorkspaceArea


class ClientError(BaseModel):
    model_config = ConfigDict(extra="forbid")
    area: Literal["auth", "public", "workspace"]


def record_event(kind: str, area: str) -> None:
    try:
        supabase_admin.table("app_events").insert({"kind": kind, "area": area}).execute()
    except Exception as error:
        logger.warning("Could not record %s telemetry (%s)", kind, type(error).__name__)


@router.post("/views", status_code=204, dependencies=[Depends(rate_limit("page_views", 40, 60))])
async def page_view(payload: PageView):
    await run_in_threadpool(record_event, "view", payload.area)
    return Response(status_code=204)


@router.post("/client-errors", status_code=204)
async def client_error(payload: ClientError, request: Request):
    client = request.client.host if request.client else "unknown"
    check_and_record("all-clients", "client_error_total", max_requests=120, window_seconds=60)
    check_and_record(client, "client_error", max_requests=5, window_seconds=60)
    await run_in_threadpool(record_event, "client_error", payload.area)
    return Response(status_code=204)


@router.get("/summary", dependencies=[Depends(require_admin)])
async def operations_summary():
    try:
        response = await run_in_threadpool(lambda: supabase_admin.rpc("nexus_telemetry_summary", {}).execute())
    except Exception as error:
        raise HTTPException(status_code=503, detail="Usage and error counts are temporarily unavailable.") from error
    return {"events": response.data or []}
