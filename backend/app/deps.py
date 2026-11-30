from typing import Literal

from fastapi import Depends, Header, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool
from app.config import settings
from app.services.rate_limiter import check_and_record
from app.supabase_client import supabase_anon


async def get_current_user(request: Request, authorization: str | None = Header(default=None)):
    """
    Expects header: Authorization: Bearer <supabase_access_token>
    The frontend gets this token from supabase.auth.getSession() after login.
    """
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or malformed Authorization header",
        )

    token = authorization.removeprefix("Bearer ").strip()

    try:
        user_response = await run_in_threadpool(supabase_anon.auth.get_user, token)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token"
        )

    if not user_response or not user_response.user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token"
        )
    metadata = getattr(user_response.user, "app_metadata", None) or {}
    if metadata.get("nexus_deletion_pending") is True and not (
        request.method == "DELETE" and request.url.path == "/account"
    ):
        raise HTTPException(status_code=409, detail="Account deletion is pending. Open Account settings to retry.")

    request.state.user_id = user_response.user.id
    request.state.access_token = token
    return user_response.user


Role = Literal["admin", "analyst", "viewer"]


def user_role(user) -> Role:
    admins = {value.strip() for value in settings.nexus_admin_user_ids.split(",")}
    if str(user.id) in admins:
        return "admin"
    role = (getattr(user, "app_metadata", None) or {}).get("nexus_role")
    return role if role in ("admin", "analyst", "viewer") else settings.nexus_default_role


def require_editor(user=Depends(get_current_user)):
    if user_role(user) == "viewer":
        raise HTTPException(status_code=403, detail="This action requires an analyst or admin account.")
    return user


def require_admin(user=Depends(get_current_user)):
    if user_role(user) != "admin":
        raise HTTPException(status_code=403, detail="This action requires an admin account.")
    return user


def limit_analysis(user=Depends(get_current_user)) -> None:
    """Share the same budget across interactive analysis endpoints."""
    check_and_record(user.id, "analysis_requests", max_requests=20, window_seconds=60)
