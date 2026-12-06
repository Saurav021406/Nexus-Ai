from time import time
import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict

from app.deps import get_current_user
from app.services.datasets import BUCKET_NAME
from app.services.rate_limiter import rate_limit
from app.supabase_client import supabase_admin

router = APIRouter(tags=["account"])
logger = logging.getLogger(__name__)


class AccountDeletion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirmation: Literal["DELETE"]


def _recent_sign_in(methods) -> bool:
    if not isinstance(methods, list):
        return False
    now = time()
    return any(
        type(method.get("timestamp")) is int
        and 0 <= now - method["timestamp"] <= 15 * 60
        for method in methods if isinstance(method, dict)
    )


def _remove_uploads(bucket, prefix: str) -> None:
    previous_batch = None
    while True:
        entries = bucket.list(prefix, {"limit": 100, "sortBy": {"column": "name", "order": "asc"}})
        if not entries:
            return
        batch = tuple(entry["name"] for entry in entries)
        if batch == previous_batch:
            raise RuntimeError("Storage cleanup made no progress")
        files = []
        for entry in entries:
            name = entry["name"]
            if not name or name in (".", "..") or "/" in name or "\\" in name:
                raise RuntimeError("Unexpected storage object name")
            path = f"{prefix}/{name}"
            if entry.get("id") is None:
                _remove_uploads(bucket, path)
            else:
                files.append(path)
        if files:
            bucket.remove(files)
        previous_batch = batch


def _delete_owned_account(user) -> None:
    readiness = supabase_admin.rpc("nexus_account_deletion_ready", {}).execute()
    if readiness.data is not True:
        raise RuntimeError("Account deletion schema is unavailable")
    # Suspend ordinary API requests during cleanup. Failed cleanup can be retried by the owner.
    metadata = {**(getattr(user, "app_metadata", None) or {}), "nexus_deletion_pending": True}
    supabase_admin.auth.admin.update_user_by_id(user.id, {"app_metadata": metadata})
    _remove_uploads(supabase_admin.storage.from_(BUCKET_NAME), str(user.id))
    supabase_admin.auth.admin.delete_user(user.id)


@router.delete("/account", status_code=204, dependencies=[Depends(rate_limit("account_delete", 2, 60))])
async def delete_account(request: Request, _payload: AccountDeletion, user=Depends(get_current_user)):
    pending = (getattr(user, "app_metadata", None) or {}).get("nexus_deletion_pending") is True
    if not pending and not _recent_sign_in(getattr(request.state, "authentication_methods", None)):
        raise HTTPException(status_code=403, detail="Sign out and sign back in before deleting your account.")
    try:
        await run_in_threadpool(_delete_owned_account, user)
    except Exception as error:
        logger.error("Account cleanup failed (%s)", type(error).__name__)
        raise HTTPException(status_code=503, detail="We couldn’t finish deleting your account. You can retry safely.") from error
    request.state.user_id = None
    return Response(status_code=204)
