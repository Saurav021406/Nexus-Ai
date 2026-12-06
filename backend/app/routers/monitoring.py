"""Live KPI monitor and in-app alert endpoints."""

from __future__ import annotations

from hmac import compare_digest
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, field_validator

from app.config import settings
from app.deps import get_current_user, require_editor
from app.services import monitoring
from app.services.datasets import get_dataset_record

router = APIRouter(prefix="/monitoring", tags=["monitoring"])


class MonitorPreviewRequest(BaseModel):
    source_table: str = Field(min_length=1, max_length=63)
    metric_column: str = Field(min_length=1, max_length=63)


class MonitorSettings(BaseModel):
    repeat_minutes: int = Field(default=0, ge=0, le=10080)
    analysis_dataset_id: UUID | None = None

    @field_validator("repeat_minutes")
    @classmethod
    def validate_repeat(cls, value):
        if 0 < value < 15:
            raise ValueError("Choose at least 15 minutes between repeat alerts.")
        return value


class MonitorCreateRequest(MonitorPreviewRequest, MonitorSettings):
    name: str = Field(min_length=1, max_length=100)
    comparison: Literal["above", "below"]
    threshold: float = Field(allow_inf_nan=False)
    email_enabled: bool = False


def _raise_monitoring_error(error: Exception) -> None:
    if isinstance(error, monitoring.MonitoringStorageError):
        raise HTTPException(status_code=503, detail=str(error)) from error
    if isinstance(error, ValueError):
        raise HTTPException(status_code=400, detail=str(error)) from error
    raise error


@router.get("/rules")
async def get_monitor_rules(user=Depends(get_current_user)):
    try:
        rules = await run_in_threadpool(monitoring.list_rules, user.id)
    except monitoring.MonitoringStorageError as error:
        _raise_monitoring_error(error)
    return {
        "rules": rules,
        "poll_interval_seconds": 15 * 60 if settings.vercel else monitoring.POLL_INTERVAL_SECONDS,
        "email_available": settings.alert_email_configured,
    }


@router.post("/scheduled-check", include_in_schema=False)
async def run_scheduled_monitoring_check(authorization: str = Header(default="")):
    if not settings.vercel or not settings.cron_secret:
        raise HTTPException(status_code=404, detail="Not found")
    expected = f"Bearer {settings.cron_secret}".encode()
    if not compare_digest(authorization.encode(), expected):
        raise HTTPException(status_code=401, detail="Unauthorized")
    if not await run_in_threadpool(monitoring.run_monitoring_cycle):
        raise HTTPException(status_code=503, detail="Some monitoring rules could not be checked.")
    return {"status": "ok"}


@router.post("/preview")
async def preview_monitor_source(payload: MonitorPreviewRequest, user=Depends(get_current_user)):
    try:
        value = await run_in_threadpool(
            monitoring.read_metric_value,
            payload.source_table,
            payload.metric_column,
            user.id,
        )
    except ValueError as error:
        _raise_monitoring_error(error)
    return {"current_value": value}


@router.post("/rules", dependencies=[Depends(require_editor)])
async def create_monitor_rule(payload: MonitorCreateRequest, user=Depends(get_current_user)):
    if payload.email_enabled and not settings.alert_email_configured:
        raise HTTPException(
            status_code=503,
            detail=(
                "Email alerts are not configured. Set up Resend or SMTP on the backend."
            ),
        )
    try:
        if payload.analysis_dataset_id:
            await run_in_threadpool(get_dataset_record, str(payload.analysis_dataset_id), user.id)
        current_value = await run_in_threadpool(
            monitoring.read_metric_value,
            payload.source_table,
            payload.metric_column,
            user.id,
        )
        rule = await run_in_threadpool(
            monitoring.create_rule,
            user.id,
            payload.model_dump(mode="json", exclude={"source_table", "metric_column"})
            | {
                "source_table": payload.source_table,
                "metric_column": payload.metric_column,
                "last_value": current_value,
                "last_checked_at": None,
            },
        )
        rule = await run_in_threadpool(monitoring.evaluate_rule, rule, current_value)
    except (ValueError, monitoring.MonitoringStorageError) as error:
        _raise_monitoring_error(error)
    return {"rule": rule}


@router.patch("/rules/{rule_id}", dependencies=[Depends(require_editor)])
async def set_monitor_settings(rule_id: UUID, payload: MonitorSettings, user=Depends(get_current_user)):
    changes = payload.model_dump(mode="json", exclude_unset=True)
    if not changes:
        raise HTTPException(422, "Choose a repeat interval or analysis dataset.")
    if changes.get("analysis_dataset_id"):
        await run_in_threadpool(get_dataset_record, changes["analysis_dataset_id"], user.id)
    try:
        saved = await run_in_threadpool(monitoring.update_rule_settings, str(rule_id), user.id, changes)
    except monitoring.MonitoringStorageError as error:
        _raise_monitoring_error(error)
    if not saved:
        raise HTTPException(404, "Monitor not found.")
    return {"rule": saved}


@router.delete("/rules/{rule_id}", dependencies=[Depends(require_editor)])
async def remove_monitor_rule(rule_id: str, user=Depends(get_current_user)):
    try:
        deleted = await run_in_threadpool(monitoring.delete_rule, rule_id, user.id)
    except monitoring.MonitoringStorageError as error:
        _raise_monitoring_error(error)
    if not deleted:
        raise HTTPException(status_code=404, detail="Monitor not found")
    return {"deleted": True, "rule_id": rule_id}


@router.get("/alerts")
async def get_monitor_alerts(user=Depends(get_current_user)):
    try:
        alerts = await run_in_threadpool(monitoring.list_alerts, user.id)
    except monitoring.MonitoringStorageError as error:
        _raise_monitoring_error(error)
    return {"alerts": alerts}


@router.post("/alerts/{alert_id}/acknowledge")
async def acknowledge_monitor_alert(alert_id: str, user=Depends(get_current_user)):
    try:
        alert = await run_in_threadpool(monitoring.acknowledge_alert, alert_id, user.id)
    except monitoring.MonitoringStorageError as error:
        _raise_monitoring_error(error)
    if not alert:
        raise HTTPException(status_code=404, detail="Alert not found")
    return {"alert": alert}
