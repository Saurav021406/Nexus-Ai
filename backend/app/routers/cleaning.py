"""Data quality inspection and cleaning endpoints."""

import hmac
import io
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool  # <-- Added this missing import
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.config import settings
from app.deps import get_current_user, require_editor
from app.services import approvals, quality_review
from app.services.datasets import get_dataset_dataframe, get_dataset_record, BUCKET_NAME
from app.services.cleaning import analyze_data_quality, clean_dataset
from app.supabase_client import supabase_admin

router = APIRouter(prefix="/clean", tags=["cleaning"])

RESOURCE_TYPE = "cleaning"


class DatasetIdRequest(BaseModel):
    dataset_id: str


class CleanRequest(BaseModel):
    dataset_id: str
    fill_missing: bool = True
    missing_strategy: str = "mean"  # mean | median | mode | drop_rows
    remove_duplicates: bool = True
    fix_types: bool = True


class DownloadCleanedRequest(BaseModel):
    dataset_id: str
    version_id: str | None = None  # None = most recent version


@router.post("/quality")
async def check_quality(payload: DatasetIdRequest, user=Depends(get_current_user)):
    """Read-only - reports issues without modifying anything."""
    # Fixed: wrapped get_dataset_dataframe
    df = await run_in_threadpool(get_dataset_dataframe, payload.dataset_id, user.id)
    return analyze_data_quality(df)


def _save_cleaned_copy(dataset_id: str, user_id: str, cleaned_df, report: dict, options: dict) -> dict:
    dataset = get_dataset_record(dataset_id, user_id)
    cleaned_path = f"{user_id}/{dataset_id}_cleaned_{uuid4()}.csv"
    csv_bytes = cleaned_df.to_csv(index=False).encode("utf-8")
    try:
        supabase_admin.storage.from_(BUCKET_NAME).upload(cleaned_path, csv_bytes, {"content-type": "text/csv"})
        version = approvals.create_version(
            resource_type=RESOURCE_TYPE, resource_id=dataset_id, user_id=user_id,
            content={"report": report, "storage_path": cleaned_path, "options": options}, dataset_id=dataset_id,
        )
    except Exception as error:
        raise HTTPException(502, "Could not save the cleaned copy.") from error

    try:
        supabase_admin.table("datasets").update(
            {"cleaned_storage_path": cleaned_path, "cleaning_report": report}
        ).eq("id", dataset_id).eq("user_id", user_id).execute()
    except Exception as error:
        print(f"Warning: could not save cleaning report: {error}")

    return {
        "dataset_id": dataset_id,
        "filename": dataset["filename"],
        "report": report,
        "preview_rows": cleaned_df.head(10).astype("string").fillna("").to_dict(orient="records"),
        "columns": list(cleaned_df.columns),
        "version_id": version["id"],
        "version_number": version["version_number"],
    }


@router.post("/apply")
def apply_cleaning(payload: CleanRequest, user=Depends(require_editor)):
    df = get_dataset_dataframe(payload.dataset_id, user.id)
    options = payload.model_dump(exclude={"dataset_id"})
    cleaned_df, report = clean_dataset(df, options)
    return _save_cleaned_copy(payload.dataset_id, user.id, cleaned_df, report, options)


class ReviewScan(DatasetIdRequest):
    rule: quality_review.RangeRule | None = None


class ReviewSelection(ReviewScan):
    issues: list[str] = Field(min_length=1, max_length=100)


class ReviewRows(ReviewScan):
    issue_id: str
    offset: int = Field(default=0, ge=0)


class ReviewApply(ReviewSelection):
    preview_token: str = Field(min_length=64, max_length=64)


def _review(payload: ReviewSelection, user_id: str):
    df = get_dataset_dataframe(payload.dataset_id, user_id)
    try:
        return quality_review.review(df, payload.issues, payload.rule)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


def _preview_token(user_id: str, dataset_id: str, digest: str) -> str:
    return hmac.new(
        settings.supabase_service_role_key.encode(), f"{user_id}:{dataset_id}:{digest}".encode(), "sha256",
    ).hexdigest()


@router.post("/review/findings")
def find_issues(payload: ReviewScan, user=Depends(get_current_user)):
    df = get_dataset_dataframe(payload.dataset_id, user.id).reset_index(drop=True)
    try:
        return {"findings": [finding.preview(df) for finding in quality_review.inspect(df, payload.rule)]}
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@router.post("/review/rows")
def list_issue_rows(payload: ReviewRows, user=Depends(get_current_user)):
    df = get_dataset_dataframe(payload.dataset_id, user.id).reset_index(drop=True)
    try:
        findings = quality_review.inspect(df, payload.rule)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    finding = next((item for item in findings if item.id == payload.issue_id), None)
    if finding is None:
        raise HTTPException(404, "This finding is no longer in the scan.")
    rows = finding.rows[payload.offset:payload.offset + quality_review.SAMPLE_SIZE]
    return {
        "samples": finding.preview(df, rows)["samples"],
        "total": len(finding.rows),
        "offset": payload.offset,
    }


@router.post("/review/preview")
def preview_review(payload: ReviewSelection, user=Depends(get_current_user)):
    _, report, digest = _review(payload, user.id)
    return {"report": report, "preview_token": _preview_token(user.id, payload.dataset_id, digest)}


@router.post("/review/apply")
def apply_review(payload: ReviewApply, user=Depends(require_editor)):
    cleaned, report, digest = _review(payload, user.id)
    expected = _preview_token(user.id, payload.dataset_id, digest)
    if not hmac.compare_digest(expected, payload.preview_token):
        raise HTTPException(409, "These findings changed. Preview your selected fixes again.")
    options = payload.model_dump(exclude={"dataset_id", "preview_token"})
    return _save_cleaned_copy(payload.dataset_id, user.id, cleaned, report, options)


@router.get("/versions")
async def list_cleaning_versions(dataset_id: str, user=Depends(get_current_user)):
    """History of every past cleaning run for this dataset (Human Approval
    Hooks pattern) - lets the UI show "Version 3 (2 min ago)" etc. instead
    of only ever exposing the single most recent result."""
    versions = await run_in_threadpool(approvals.list_versions, RESOURCE_TYPE, dataset_id, user.id)
    return {
        "versions": [
            {
                "id": v["id"],
                "version_number": v["version_number"],
                "created_at": v["created_at"],
                "report": v["content"].get("report"),
                "options": v["content"].get("options"),
            }
            for v in versions
        ]
    }


@router.post("/download")
async def download_cleaned(payload: DownloadCleanedRequest, user=Depends(get_current_user)):
    """Downloads a cleaned CSV that /clean/apply already saved to storage -
    this endpoint doesn't clean anything itself, it just serves back what's
    already there, same StreamingResponse + Content-Disposition pattern
    routers/report.py already uses for PDF/DOCX downloads.

    With no version_id given, downloads the most recent version (via the
    datasets table's cleaned_storage_path, unchanged fast path). With a
    version_id, downloads that SPECIFIC historical version instead - see
    /clean/versions for the list to pick from.
    """

    def _fetch() -> tuple[str, bytes]:
        try:
            dataset_result = (
                supabase_admin.table("datasets")
                .select("filename, cleaned_storage_path")
                .eq("id", payload.dataset_id)
                .eq("user_id", user.id)
                .single()
                .execute()
            )
        except Exception as e:
            raise HTTPException(status_code=404, detail=f"Dataset not found: {e}")

        dataset_row = dataset_result.data
        if not dataset_row:
            raise HTTPException(status_code=404, detail="Dataset not found")

        if payload.version_id:
            version = approvals.get_version(payload.version_id, user.id)
            if not version or version["resource_type"] != RESOURCE_TYPE or version["resource_id"] != payload.dataset_id:
                raise HTTPException(status_code=404, detail="Cleaning version not found")
            storage_path = version["content"].get("storage_path")
        else:
            storage_path = dataset_row.get("cleaned_storage_path")

        if not storage_path:
            raise HTTPException(
                status_code=400,
                detail="No cleaned version exists yet for this dataset - run 'Apply cleaning' first.",
            )

        try:
            raw_bytes = supabase_admin.storage.from_(BUCKET_NAME).download(storage_path)
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Could not download the cleaned dataset: {e}")

        return dataset_row["filename"], raw_bytes

    filename, raw_bytes = await run_in_threadpool(_fetch)

    base_name = filename.rsplit(".", 1)[0] if "." in filename else filename
    download_filename = f"{base_name}_cleaned.csv"

    return StreamingResponse(
        io.BytesIO(raw_bytes),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{download_filename}"'},
    )
