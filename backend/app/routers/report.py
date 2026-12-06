"""Report Agent endpoints.

Flow: the frontend already has the Manager's final_output (from
POST /domain/analyze) sitting in state. It posts that here once to get back
structured report content (the "draft"). Human Approval Hooks: every
generate/resubmit call now also persists a new version row (see
services/report_versions.py) so the report can be approved, rejected (with a
reason, then regenerated or edited), or reviewed via version history -
without ever losing a prior version. PDF/DOCX export is blocked server-side
until a version's approval_status is 'approved'.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
from io import BytesIO
from typing import Any
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from PIL import Image
from pydantic import BaseModel, Field, field_validator

from app.agents.report import generate_report_content
from app.deps import get_current_user, limit_analysis, require_editor
from app.services.datasets import get_dataset_dataframe, get_dataset_record
from app.services.presentation import PPTX_MEDIA_TYPE, render_presentation
from app.services.report_charts import generate_report_charts
from app.services.report_render import render_docx, render_pdf
from app.services import report_versions
from app.services.rate_limiter import rate_limit

router = APIRouter(prefix="/report", tags=["report"])


class GenerateReportRequest(BaseModel):
    dataset_id: str
    filename: str
    analysis: dict[str, Any]


class ExportReportRequest(BaseModel):
    report_id: str | None = None
    report: dict[str, Any] | None = None


class RejectReportRequest(BaseModel):
    reason: str


class ResubmitReportRequest(BaseModel):
    executive_summary: str


class ComposedSection(BaseModel):
    heading: str = Field(min_length=1, max_length=160)
    body: str = Field(default="", max_length=3000)
    image_base64: str | None = Field(default=None, max_length=450_000)

    @field_validator("image_base64")
    @classmethod
    def validate_chart(cls, value: str | None) -> str | None:
        if value is None:
            return None
        try:
            with Image.open(BytesIO(base64.b64decode(value, validate=True)), formats=["PNG"]) as image:
                if image.width * image.height > 2_000_000:
                    raise ValueError("Chart image is too large.")
                image.verify()
        except (ValueError, OSError, Image.DecompressionBombError) as error:
            raise ValueError("Provide a valid PNG chart.") from error
        return value


class ComposeReportRequest(BaseModel):
    dataset_id: UUID
    title: str = Field(min_length=1, max_length=120)
    sections: list[ComposedSection] = Field(min_length=1, max_length=12)


def _version_response(version: dict[str, Any]) -> dict[str, Any]:
    """Flatten a report_versions row into the shape the frontend already
    expects from /generate (the content fields), plus approval metadata."""
    return {
        **version["content"],
        "id": version["id"],
        "version_number": version["version_number"],
        "approval_status": version["approval_status"],
        "rejection_reason": version.get("rejection_reason"),
        "created_at": version.get("created_at"),
    }


@router.post("/generate", dependencies=[Depends(limit_analysis)])
async def generate_report(payload: GenerateReportRequest, user=Depends(require_editor)):
    if not payload.analysis:
        raise HTTPException(status_code=400, detail="analysis payload is required")

    try:
        # FIXED: Variable name is now 'dataframe' to match the next line
        dataframe = await run_in_threadpool(get_dataset_dataframe, payload.dataset_id, user.id)
        # FIXED: Wrapped chart generation too to avoid CPU blocking
        charts = await run_in_threadpool(generate_report_charts, dataframe)
    except HTTPException:
        raise
    except Exception as e:
        # Charts are a nice-to-have, never block report generation on them.
        print(f"Chart generation skipped: {e}")
        charts = []

    content = await run_in_threadpool(
        generate_report_content,
        analysis=payload.analysis,
        filename=payload.filename,
        dataset_id=payload.dataset_id,
        charts=charts,
    )

    try:
        # FIXED: Wrapped database call
        version = await run_in_threadpool(
            report_versions.create_version, payload.dataset_id, user.id, content
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Could not save report version: {e}")

    return _version_response(version)


@router.get("/versions")
async def get_versions(dataset_id: str, user=Depends(get_current_user)):
    # FIXED: Wrapped database call
    versions = await run_in_threadpool(report_versions.list_versions, dataset_id, user.id)
    return {"versions": [_version_response(v) for v in versions]}


@router.post("/composed", dependencies=[Depends(rate_limit("compose_report", 10, 60))])
def compose_report(payload: ComposeReportRequest, user=Depends(require_editor)):
    dataset_id = str(payload.dataset_id)
    dataset = get_dataset_record(dataset_id, user.id)
    if not payload.title.strip() or any(not item.heading.strip() or not (item.body.strip() or item.image_base64)
                                       for item in payload.sections):
        raise HTTPException(422, "Enter a report title and include text or a chart in every item.")
    if sum(len(item.image_base64 or "") for item in payload.sections) > 2_500_000:
        raise HTTPException(413, "The report contains too many large charts. Remove a chart and retry.")
    content = {
        "title": payload.title.strip(), "subtitle": dataset["filename"], "filename": dataset["filename"],
        "dataset_id": dataset_id, "primary_domain": "General",
        "generated_at": datetime.now(timezone.utc).date().isoformat(),
        "executive_summary": "", "key_metrics": [], "recommendation": "", "participating_agents": [],
        "sections": [section.model_dump(exclude_none=True) for section in payload.sections],
        "composed": True,
    }
    try:
        return _version_response(report_versions.create_version(dataset_id, user.id, content))
    except Exception as error:
        raise HTTPException(502, "Could not save the report draft. Your items are still in the builder.") from error


@router.get("/recent")
def get_recent_versions(user=Depends(get_current_user)):
    return report_versions.list_recent(user.id)


@router.get("/versions/{report_id}")
def get_saved_version(report_id: UUID, user=Depends(get_current_user)):
    version = report_versions.get_version(str(report_id), user.id)
    if not version:
        raise HTTPException(404, "Report version not found.")
    return _version_response(version)


@router.post("/{report_id}/approve")
async def approve_report(report_id: str, user=Depends(require_editor)):
    try:
        # FIXED: Wrapped database call
        version = await run_in_threadpool(
            report_versions.set_status, report_id, user.id, "approved"
        )
    except Exception as e:
        raise HTTPException(status_code=404, detail=f"Report version not found: {e}")
    return _version_response(version)


@router.post("/{report_id}/reject")
async def reject_report(report_id: str, payload: RejectReportRequest, user=Depends(require_editor)):
    if not payload.reason.strip():
        raise HTTPException(status_code=400, detail="A rejection reason is required")
    try:
        # FIXED: Wrapped database call
        version = await run_in_threadpool(
            report_versions.set_status, report_id, user.id, "rejected", payload.reason.strip()
        )
    except Exception as e:
        raise HTTPException(status_code=404, detail=f"Report version not found: {e}")
    return _version_response(version)


@router.post("/{report_id}/resubmit")
async def resubmit_report(report_id: str, payload: ResubmitReportRequest, user=Depends(require_editor)):
    """Edit the executive summary of a rejected (or any prior) report and
    resubmit it as a new pending version. The version being edited stays in
    history untouched."""
    
    # FIXED: Wrapped database call
    previous = await run_in_threadpool(report_versions.get_version, report_id, user.id)
    if not previous:
        raise HTTPException(status_code=404, detail="Report version not found")

    if not payload.executive_summary.strip():
        raise HTTPException(status_code=400, detail="Executive summary cannot be empty")

    new_content = {**previous["content"], "executive_summary": payload.executive_summary.strip()}

    try:
        # FIXED: Wrapped database call
        version = await run_in_threadpool(
            report_versions.create_version, previous["dataset_id"], user.id, new_content
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Could not save report version: {e}")

    return _version_response(version)


def _export_report(payload: ExportReportRequest, user_id: str, extension: str, media_type: str, render):
    report_id = payload.report_id or (payload.report or {}).get("id")
    if not report_id:
        raise HTTPException(422, "A saved report ID is required.")
    try:
        report_id = str(UUID(report_id))
    except (TypeError, ValueError, AttributeError) as error:
        raise HTTPException(422, "Provide a valid saved report ID.") from error
    version = report_versions.get_version(report_id, user_id)
    if not version:
        raise HTTPException(404, "Report version not found.")
    if version["approval_status"] != "approved":
        raise HTTPException(403, "This report must be approved before it can be downloaded.")
    content = version["content"]
    filename = f"{content.get('filename', 'report')}_report.{extension}"
    return Response(
        content=render(content), media_type=media_type,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}"},
    )


@router.post("/pdf")
def export_pdf(payload: ExportReportRequest, user=Depends(get_current_user)):
    return _export_report(payload, user.id, "pdf", "application/pdf", render_pdf)


@router.post("/docx")
def export_docx(payload: ExportReportRequest, user=Depends(get_current_user)):
    return _export_report(
        payload, user.id, "docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document", render_docx,
    )


@router.post("/pptx")
def export_pptx(payload: ExportReportRequest, user=Depends(get_current_user)):
    return _export_report(payload, user.id, "pptx", PPTX_MEDIA_TYPE, render_presentation)
