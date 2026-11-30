from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from app.deps import require_admin, user_role
from app.supabase_client import supabase_admin

router = APIRouter(prefix="/team", tags=["team"], dependencies=[Depends(require_admin)])
PAGE_SIZE = 25


class RoleUpdate(BaseModel):
    role: Literal["analyst", "viewer"]


@router.get("/users")
def list_users(page: int = Query(1, ge=1)):
    try:
        users = supabase_admin.auth.admin.list_users(page=page, per_page=PAGE_SIZE)
    except Exception as error:
        raise HTTPException(502, "Could not load workspace accounts.") from error
    return {
        "users": [{"id": user.id, "email": user.email, "role": user_role(user)} for user in users],
        "has_more": len(users) == PAGE_SIZE,
    }


@router.patch("/users/{user_id}")
def update_role(user_id: UUID, payload: RoleUpdate):
    try:
        target = supabase_admin.auth.admin.get_user_by_id(str(user_id)).user
    except Exception as error:
        if getattr(error, "status", None) == 404:
            raise HTTPException(404, "Workspace account not found.") from error
        raise HTTPException(502, "Could not load the workspace account.") from error
    if not target:
        raise HTTPException(404, "Workspace account not found.")
    if user_role(target) == "admin":
        raise HTTPException(409, "Admin accounts are managed by the project operator.")
    try:
        updated = supabase_admin.auth.admin.update_user_by_id(
            str(user_id), {"app_metadata": {**(target.app_metadata or {}), "nexus_role": payload.role}}
        ).user
    except Exception as error:
        raise HTTPException(502, "Could not update the account role.") from error
    return {"id": updated.id, "email": updated.email, "role": user_role(updated)}
