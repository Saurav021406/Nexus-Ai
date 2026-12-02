import base64
import binascii
import json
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
    # Supabase Auth verified this same token above. Only then read its assurance claim.
    try:
        payload = token.split(".")[1]
        decoded = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        claims = decoded if isinstance(decoded, dict) else {}
    except (IndexError, ValueError, binascii.Error):
        claims = {}
    factors = getattr(user_response.user, "factors", None) or []
    has_mfa = any(factor.status == "verified" for factor in factors)
    admin_requires_mfa = settings.nexus_require_admin_mfa and user_role(user_response.user) == "admin"
    if admin_requires_mfa and not has_mfa:
        raise HTTPException(status_code=403, detail="Set up two-factor authentication in Account settings to continue.")
    if has_mfa and claims.get("aal") != "aal2":
        raise HTTPException(status_code=403, detail="Verify your authenticator code to continue.")
    metadata = getattr(user_response.user, "app_metadata", None) or {}
    route = getattr(request.scope.get("route"), "path", request.url.path)
    if metadata.get("nexus_deletion_pending") is True and not (
        request.method == "DELETE" and route == "/account"
    ):
        raise HTTPException(status_code=409, detail="Account deletion is pending. Open Account settings to retry.")

    request.state.user_id = user_response.user.id
    request.state.access_token = token
    request.state.authentication_methods = claims.get("amr")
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
