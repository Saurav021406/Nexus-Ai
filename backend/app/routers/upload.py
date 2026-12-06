import json
import math
import uuid
from datetime import datetime, timedelta, timezone
from io import BytesIO
from threading import Lock

import pandas as pd
from fastapi import APIRouter, Depends, UploadFile, File, Form, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from app.deps import get_current_user, require_editor
from app.services.datasets import get_dataset_dataframe, get_dataset_record
from app.services.date_columns import DateFormat, inspect_date_column
from app.services.document_chunks import delete_document_chunks, ingest_document_chunks
from app.services.document_extraction import ExtractionError, extract_document_text
from app.services.rate_limiter import rate_limit
from app.supabase_client import supabase_admin
from app.services.upload_formats import DOCUMENT_EXTENSIONS, TABULAR_EXTENSIONS, read_archive, read_tabular

router = APIRouter(prefix="/datasets", tags=["datasets"])
_profile_lock = Lock()

BUCKET_NAME = "datasets"
# Was 25MB - raised to 100MB. Note: Supabase Storage buckets ALSO enforce
# their own max file size (configurable per-bucket in your Supabase
# dashboard under Storage > the "datasets" bucket > Settings - defaults to
# 50MB on many projects). Raising this constant alone isn't enough if that
# bucket-level limit is still lower than what you set here - the upload
# would still get rejected by Supabase itself before this check even runs
# on a genuinely large file.
MAX_FILE_SIZE_MB = 100
ALLOWED_EXTENSIONS = TABULAR_EXTENSIONS + DOCUMENT_EXTENSIONS + (".zip",)


class SignedDatasetUpload(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    size_bytes: int = Field(gt=0, le=MAX_FILE_SIZE_MB * 1024 * 1024)


class DateColumnChoice(BaseModel):
    column: str
    format: DateFormat


class ImportOptions(BaseModel):
    sheet: str | None = Field(default=None, max_length=100)
    numeric_columns: list[str] = Field(default_factory=list, max_length=100)
    date: DateColumnChoice | None = None


class CompleteDatasetUpload(SignedDatasetUpload):
    upload_id: uuid.UUID
    options: ImportOptions | None = None


def _validate_file_extension(filename: str | None) -> None:
    if not filename or not filename.lower().endswith(ALLOWED_EXTENSIONS):
        raise HTTPException(400, "Use CSV, XLSX, XLS, JSON, PDF, DOCX, PNG, JPEG, WebP, or ZIP.")


def _upload_prefix(user_id: str) -> str:
    return f"{user_id}/pending-imports"


def _remove_stale_uploads(bucket, prefix: str) -> None:
    try:
        entries = bucket.list(prefix, {"limit": 100, "sortBy": {"column": "created_at", "order": "asc"}})
        cutoff = datetime.now(timezone.utc) - timedelta(hours=3)
        expired_paths = []
        for entry in entries:
            if not entry.get("created_at") or not entry.get("id"):
                continue
            name = str(uuid.UUID(entry["name"]))
            if datetime.fromisoformat(entry["created_at"]) < cutoff:
                expired_paths.append(f"{prefix}/{name}")
        if expired_paths:
            bucket.remove(expired_paths)
    except Exception:
        # A cleanup failure shouldn't make a valid upload unavailable.
        return


@router.post("/upload/signed", dependencies=[Depends(rate_limit("dataset_upload", 10, 60))])
def sign_dataset_upload(payload: SignedDatasetUpload, user=Depends(require_editor)):
    _validate_file_extension(payload.filename)
    prefix = _upload_prefix(user.id)
    upload_id = str(uuid.uuid4())
    bucket = supabase_admin.storage.from_(BUCKET_NAME)
    _remove_stale_uploads(bucket, prefix)
    try:
        signed = bucket.create_signed_upload_url(f"{prefix}/{upload_id}")
    except Exception as error:
        raise HTTPException(502, "Could not start the file upload. Please try again.") from error
    return {"upload_id": upload_id, "path": signed["path"], "token": signed["token"]}


@router.post("/upload/complete", dependencies=[Depends(rate_limit("dataset_upload_complete", 10, 60))])
def complete_dataset_upload(payload: CompleteDatasetUpload, user=Depends(require_editor)):
    _validate_file_extension(payload.filename)
    dataset_id = str(payload.upload_id)
    existing = (
        supabase_admin.table("datasets").select("filename, analysis").eq("id", dataset_id)
        .eq("user_id", user.id).limit(1).execute().data
    )
    if existing:
        return {"dataset_id": dataset_id, "filename": existing[0]["filename"], **json.loads(existing[0]["analysis"])}
    bucket, path, raw_bytes = _pending_file(payload, user.id)
    result = process_upload(payload.filename, raw_bytes, user.id, dataset_id=dataset_id, options=payload.options)
    try:
        bucket.remove([path])
    except Exception:
        pass
    return result


def _pending_file(payload: CompleteDatasetUpload, user_id: str):
    bucket = supabase_admin.storage.from_(BUCKET_NAME)
    path = f"{_upload_prefix(user_id)}/{payload.upload_id}"
    try:
        raw_bytes = bucket.download(path)
    except Exception as error:
        raise HTTPException(400, "The uploaded file was not found. Upload it again.") from error
    if len(raw_bytes) != payload.size_bytes:
        raise HTTPException(400, "The uploaded file has a different size. Upload it again.")
    return bucket, path, raw_bytes


def _form_options(value: str | None) -> ImportOptions | None:
    if not value:
        return None
    try:
        return ImportOptions.model_validate_json(value)
    except ValueError as error:
        raise HTTPException(422, "Check the import options and try again.") from error


def _review_table(filename: str, raw: bytes, options: ImportOptions, *, preview: bool = False):
    if not filename.lower().endswith(TABULAR_EXTENSIONS):
        raise HTTPException(400, "Review is available for CSV, Excel, and JSON.")
    is_excel = filename.lower().endswith((".xlsx", ".xls"))
    if options.sheet is not None and not is_excel:
        raise HTTPException(422, "Only Excel files have sheets.")
    try:
        sheets = []
        if is_excel and preview:
            with pd.ExcelFile(BytesIO(raw)) as workbook:
                sheets = workbook.sheet_names
                frame = workbook.parse(sheet_name=options.sheet if options.sheet is not None else 0, nrows=8)
        else:
            frame = read_tabular(filename, raw, sheet=options.sheet if options.sheet is not None else 0,
                                 nrows=8 if preview else None)
    except Exception as error:
        raise HTTPException(400, "Could not read the file or selected sheet.") from error

    if options.date and options.date.column in options.numeric_columns:
        raise HTTPException(422, "A column cannot be mapped as both a number and a date.")
    for column in dict.fromkeys(options.numeric_columns):
        if column not in frame.columns:
            raise HTTPException(422, f"Column {column} was not found.")
        source = frame[column].astype("string").str.strip()
        cleaned = source.str.replace(r"^[₹$€£]\s*", "", regex=True)
        grouped = cleaned.str.fullmatch(r"[+-]?\d{1,3}(,\d{3})+(\.\d+)?", na=False)
        cleaned = cleaned.mask(grouped, cleaned.str.replace(",", "", regex=False))
        converted = pd.to_numeric(cleaned, errors="coerce")
        provided = source.notna() & source.ne("")
        bad = provided & (converted.isna() | converted.isin([float("inf"), float("-inf")]))
        if bad.any():
            raise HTTPException(422, f"Column {column} contains {int(bad.sum())} value(s) that cannot be read as numbers.")
        frame[column] = converted

    mapping = None
    if options.date is not None:
        try:
            mapping = inspect_date_column(frame, options.date.column, options.date.format)
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        if not preview and (mapping["distinct_dates"] < 2 or mapping["parsed_rows"] != mapping["nonblank_rows"]):
            raise HTTPException(422, "Choose a date format that reads every nonblank value and at least two distinct dates.")
    return frame, sheets, mapping


def _review_response(filename: str, raw: bytes, options: ImportOptions | None):
    frame, sheets, mapping = _review_table(filename, raw, options or ImportOptions(), preview=True)
    preview = frame.iloc[:, :80].astype("string").fillna("")
    return {
        "sheets": sheets, "sheet": (options and options.sheet) or (sheets[0] if sheets else None),
        "columns": [{"name": str(name), "dtype": _dtype_to_simple(dtype)} for name, dtype in frame.dtypes.iloc[:80].items()],
        "column_count": len(frame.columns),
        "rows": [[cell[:240] for cell in row] for row in preview.itertuples(index=False, name=None)],
        "date_mapping": mapping,
    }


@router.post("/upload/review", dependencies=[Depends(rate_limit("dataset_import_review", 24, 60))])
async def review_dataset_file(
    file: UploadFile = File(...), options: str | None = Form(None), user=Depends(require_editor),
):
    raw = await file.read(MAX_FILE_SIZE_MB * 1024 * 1024 + 1)
    if not file.filename or not raw or len(raw) > MAX_FILE_SIZE_MB * 1024 * 1024:
        raise HTTPException(400, "Choose a readable file within the upload limit.")
    return await run_in_threadpool(_review_response, file.filename, raw, _form_options(options))


@router.post("/upload/review-signed", dependencies=[Depends(rate_limit("dataset_import_review", 24, 60))])
def review_signed_dataset(payload: CompleteDatasetUpload, user=Depends(require_editor)):
    _validate_file_extension(payload.filename)
    _, _, raw = _pending_file(payload, user.id)
    return _review_response(payload.filename, raw, payload.options)


def _dtype_to_simple(dtype) -> str:
    """Map pandas dtypes to simple labels for the frontend."""
    dtype_str = str(dtype)
    if "int" in dtype_str or "float" in dtype_str:
        return "numeric"
    if "datetime" in dtype_str:
        return "datetime"
    if "bool" in dtype_str:
        return "boolean"
    return "text"


def analyze_csv(df: pd.DataFrame) -> dict:
    """Compute basic EDA stats used by later steps (domain detection etc)."""
    columns_info = []
    for col in df.columns:
        series = df[col]
        col_info = {
            "name": col,
            "dtype": _dtype_to_simple(series.dtype),
            "missing_count": int(series.isna().sum()),
            "missing_pct": round(float(series.isna().mean()) * 100, 2),
            "unique_count": int(series.nunique()),
        }
        if _dtype_to_simple(series.dtype) == "numeric":
            desc = series.describe()
            col_info["stats"] = {
                key: round(float(desc[key]), 2) if math.isfinite(desc[key]) else None
                for key in ("mean", "min", "max", "std")
            }
        columns_info.append(col_info)

    preview = df.head(10).astype("string").fillna("").to_dict(orient="records")

    return {
        "row_count": len(df),
        "column_count": len(df.columns),
        "columns": columns_info,
        "preview_rows": preview,
    }


@router.post("/upload", dependencies=[Depends(rate_limit("dataset_upload", 10, 60))])
async def upload_dataset(
    file: UploadFile = File(...),
    options: str | None = Form(None),
    user=Depends(require_editor),
):
    _validate_file_extension(file.filename)

    raw_bytes = await file.read(MAX_FILE_SIZE_MB * 1024 * 1024 + 1)
    if len(raw_bytes) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    size_mb = len(raw_bytes) / (1024 * 1024)
    if size_mb > MAX_FILE_SIZE_MB:
        raise HTTPException(
            status_code=400, detail=f"File too large ({size_mb:.1f}MB). Max is {MAX_FILE_SIZE_MB}MB."
        )

    return await run_in_threadpool(process_upload, file.filename, raw_bytes, user.id, options=_form_options(options))


def process_upload(
    filename: str, raw_bytes: bytes, user_id: str, *, dataset_id: str | None = None,
    options: ImportOptions | None = None,
) -> dict:
    stored_filename = filename
    if options and (options.sheet is not None or options.numeric_columns or options.date):
        frame, _, mapping = _review_table(filename, raw_bytes, options)
        if options.sheet is not None or options.numeric_columns:
            stored_filename = filename + ".nexus-table.json"
            raw_bytes = frame.to_json(orient="table", date_format="iso", index=False, double_precision=15).encode("utf-8")
            frame = read_tabular(stored_filename, raw_bytes)
        analysis = profile_dataframe(frame)
        if mapping:
            analysis["date_mapping"] = mapping
    elif filename.lower().endswith(".zip"):
        try:
            dataframe, extraction = read_archive(raw_bytes)
        except (ValueError, OSError, RecursionError) as error:
            raise HTTPException(400, "Could not import ZIP: " + str(error)) from error
        if dataframe is not None:
            if dataframe.empty:
                raise HTTPException(400, "The ZIP contains no data rows.")
            stored_filename = filename + ".json"
            raw_bytes = dataframe.to_json(orient="records", date_format="iso", double_precision=15).encode("utf-8")
            analysis = profile_dataframe(read_tabular(stored_filename, raw_bytes))
        else:
            analysis = document_profile(extraction)
    elif filename.lower().endswith(DOCUMENT_EXTENSIONS):
        try:
            analysis = document_profile(extract_document_text(raw_bytes, filename))
        except ExtractionError as error:
            raise HTTPException(400, str(error)) from error
    else:
        analysis = _handle_tabular_upload(filename, raw_bytes)
    return store_dataset(filename, stored_filename, raw_bytes, analysis, user_id, dataset_id=dataset_id)


def store_dataset(
    filename: str, stored_filename: str, raw_bytes: bytes, analysis: dict, user_id: str,
    *, dataset_id: str | None = None,
) -> dict:
    if len(raw_bytes) > MAX_FILE_SIZE_MB * 1024 * 1024:
        raise HTTPException(413, "The prepared dataset exceeds the 100 MB storage limit.")
    dataset_id = dataset_id or str(uuid.uuid4())
    safe_filename = stored_filename.replace("/", "_").replace("\\", "_")
    storage_path = f"{user_id}/{dataset_id}_{safe_filename}"

    content_type_map = {
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".xls": "application/vnd.ms-excel",
        ".csv": "text/csv",
        ".pdf": "application/pdf",
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".json": "application/json",
        ".zip": "application/zip",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
    }
    ext = "." + stored_filename.lower().rsplit(".", 1)[-1]
    content_type = content_type_map.get(ext, "application/octet-stream")

    try:
        supabase_admin.storage.from_(BUCKET_NAME).upload(
            storage_path,
            raw_bytes,
            {"content-type": content_type},
        )
    except Exception:
        raise HTTPException(status_code=500, detail="Could not store the uploaded file. Please try again.")

    try:
        supabase_admin.table("datasets").insert(
            {
                "id": dataset_id,
                "user_id": user_id,
                "filename": filename,
                "storage_path": storage_path,
                # row_count/column_count stay meaningful for tabular data;
                # documents get 0 here since the real detail lives in `analysis`
                # (word_count, page_count, etc.) - kept for schema compatibility
                # rather than adding new NOT NULL columns for one file kind.
                "row_count": analysis.get("row_count", 0),
                "column_count": analysis.get("column_count", 0),
                "analysis": json.dumps(analysis),
            }
        ).execute()
    except Exception as error:
        try:
            supabase_admin.storage.from_(BUCKET_NAME).remove([storage_path])
        except Exception:
            pass
        raise HTTPException(502, "Could not save the dataset profile. Please try again.") from error

    chunks_ingested = analysis.get("chunks_ingested")
    if analysis["kind"] == "document":
        # Step 3 of the RAG design: chunk + embed + store, once, right now
        # at upload time - never at query time. Non-blocking: a failure
        # here (e.g. embedding model unavailable) shouldn't take down the
        # whole upload when the document itself is already safely stored -
        # the dataset just won't be searchable via RAG until re-ingested.
        try:
            chunks_ingested = ingest_document_chunks(dataset_id, user_id, analysis["extracted_text"])
        except Exception as e:
            print(f"Warning: could not ingest document chunks for {dataset_id}: {e}")
            chunks_ingested = 0
        try:
            supabase_admin.table("datasets").update(
                {"analysis": json.dumps({**analysis, "chunks_ingested": chunks_ingested})}
            ).eq("id", dataset_id).eq("user_id", user_id).execute()
        except Exception:
            pass

    return {
        "dataset_id": dataset_id,
        "filename": filename,
        "chunks_ingested": chunks_ingested,
        **analysis,
    }


def _handle_tabular_upload(filename: str, raw_bytes: bytes) -> dict:
    is_excel = filename.lower().endswith((".xlsx", ".xls"))
    try:
        df = read_tabular(filename, raw_bytes)
    except Exception as error:
        file_type = "Excel" if is_excel else filename.rsplit(".", 1)[-1].upper()
        detail = " Use a JSON object or an array of records." if file_type == "JSON" else ""
        raise HTTPException(400, f"Could not parse {file_type} file.{detail}") from error
    return profile_dataframe(df)


def profile_dataframe(df: pd.DataFrame) -> dict:
    if df.empty:
        raise HTTPException(status_code=400, detail="Uploaded file appears to be empty")

    analysis = analyze_csv(df)
    analysis["kind"] = "tabular"
    return analysis


def document_profile(extraction: dict) -> dict:
    text = extraction["text"]
    return {
        "kind": "document",
        "document_type": extraction["document_type"],
        "page_count": extraction.get("page_count"),
        "paragraph_count": extraction.get("paragraph_count"),
        "width": extraction.get("width"),
        "height": extraction.get("height"),
        "vision_used": extraction.get("vision_used"),
        "word_count": extraction["word_count"],
        "char_count": extraction["char_count"],
        "text_preview": text[:1000] + ("..." if len(text) > 1000 else ""),
        "extracted_text": text,
    }


@router.get("")
async def list_datasets(limit: int = 10, user=Depends(get_current_user)):
    """Dataset history - only ever returns datasets owned by the current
    user, most recent first. Capped at `limit` (default 10) so this list
    doesn't grow unbounded as someone re-uploads/tests the same file
    repeatedly - older uploads are still in Supabase, just not shown here."""
    try:
        result = (
            supabase_admin.table("datasets")
            .select("id, filename, row_count, column_count, created_at")
            .eq("user_id", user.id)
            .order("created_at", desc=True)
            .limit(limit)
            .execute()
        )
        return result.data
    except Exception:
        raise HTTPException(status_code=500, detail="Could not load your datasets. Please try again.")


def load_dataset_profile(dataset_id: str, user_id: str) -> tuple[dict, dict]:
    try:
        result = (
            supabase_admin.table("datasets")
            .select("id, filename, storage_path, analysis, user_id")
            .eq("id", dataset_id)
            .eq("user_id", user_id)
            .single()
            .execute()
        )
    except Exception:
        raise HTTPException(status_code=404, detail="Dataset not found")

    dataset = result.data
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    try:
        analysis = dataset.get("analysis")
        if isinstance(analysis, str):
            analysis = json.loads(analysis)
    except Exception:
        analysis = None

    if not isinstance(analysis, dict) or not analysis:
        raise HTTPException(status_code=500, detail="This dataset's profile could not be loaded")
    return dataset, analysis


@router.get("/{dataset_id}")
def get_dataset(dataset_id: str, user=Depends(get_current_user)):
    """Re-open a previously uploaded dataset using its owner-scoped profile."""
    dataset, analysis = load_dataset_profile(dataset_id, user.id)
    return {
        "dataset_id": dataset["id"],
        "filename": dataset["filename"],
        **analysis,
    }


def _workspace_prefix(user_id: str) -> str:
    return f"{user_id}/saved-analyses"


def _workspace_path(user_id: str, dataset_id: str) -> str:
    return f"{_workspace_prefix(user_id)}/{dataset_id}.json"


@router.get("/workspace/latest")
def latest_workspace(user=Depends(get_current_user)):
    try:
        entries = supabase_admin.storage.from_(BUCKET_NAME).list(
            _workspace_prefix(user.id), {"limit": 5, "sortBy": {"column": "updated_at", "order": "desc"}},
        )
    except Exception as error:
        raise HTTPException(502, "Could not load the latest saved analysis.") from error
    for entry in entries:
        try:
            name = entry["name"]
            if not name.endswith(".json"):
                continue
            dataset_id = str(uuid.UUID(name[:-5]))
            dataset = get_dataset_record(dataset_id, user.id)
            return {"id": dataset_id, "filename": dataset["filename"]}
        except (KeyError, ValueError, HTTPException):
            continue
    return None


class WorkspaceSnapshot(BaseModel):
    state: dict


@router.get("/{dataset_id}/workspace")
def read_workspace(dataset_id: uuid.UUID, user=Depends(get_current_user)):
    key = str(dataset_id)
    get_dataset_record(key, user.id)
    bucket = supabase_admin.storage.from_(BUCKET_NAME)
    try:
        entries = bucket.list(_workspace_prefix(user.id), {"search": f"{key}.json", "limit": 2})
        if not any(item.get("name") == f"{key}.json" for item in entries):
            return None
        return json.loads(bucket.download(_workspace_path(user.id, key)))
    except Exception as error:
        raise HTTPException(502, "Could not load this saved analysis. Try again.") from error


@router.put("/{dataset_id}/workspace", dependencies=[Depends(rate_limit("save_workspace", 30, 60))])
def save_workspace(dataset_id: uuid.UUID, payload: WorkspaceSnapshot, user=Depends(get_current_user)):
    key = str(dataset_id)
    get_dataset_record(key, user.id)
    snapshot = {"state": payload.state, "saved_at": datetime.now(timezone.utc).isoformat()}
    try:
        encoded = json.dumps(snapshot, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (ValueError, UnicodeError) as error:
        raise HTTPException(422, "This analysis contains values that cannot be saved.") from error
    if len(encoded) > 2_000_000:
        raise HTTPException(413, "This analysis exceeds 2 MB. Remove a large chart or report item and retry.")
    try:
        supabase_admin.storage.from_(BUCKET_NAME).upload(
            _workspace_path(user.id, key), encoded, {"content-type": "application/json", "upsert": "true"},
        )
    except Exception as error:
        raise HTTPException(502, "Could not save your analysis. Try again.") from error
    return {"saved_at": snapshot["saved_at"]}


class DateColumnUpdate(BaseModel):
    mapping: DateColumnChoice | None


def change_dataset_profile(dataset_id: str, user_id: str, change):
    # Date and metric edits share the same profile. Keep their writes serialized
    # within the backend worker so one cannot overwrite the other's changes.
    with _profile_lock:
        _, analysis = load_dataset_profile(dataset_id, user_id)
        if analysis.get("kind") == "document":
            raise HTTPException(400, "Profile settings apply to tabular datasets.")
        result = change(analysis)
        try:
            saved = (
                supabase_admin.table("datasets")
                .update({"analysis": json.dumps(analysis)})
                .eq("id", dataset_id)
                .eq("user_id", user_id)
                .execute()
            )
        except Exception as error:
            raise HTTPException(502, "Could not save this dataset’s settings. Please try again.") from error
        if not saved.data:
            raise HTTPException(404, "Dataset not found.")
        return result


def _inspect_date_choice(dataset_id: str, user_id: str, choice: DateColumnChoice) -> dict:
    dataframe = get_dataset_dataframe(dataset_id, user_id)
    try:
        return inspect_date_column(dataframe, choice.column, choice.format)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error


@router.post("/{dataset_id}/date-column/preview")
def preview_date_column(dataset_id: str, choice: DateColumnChoice, user=Depends(get_current_user)):
    return _inspect_date_choice(dataset_id, user.id, choice)


@router.put("/{dataset_id}/date-column")
def save_date_column(dataset_id: str, choice: DateColumnUpdate, user=Depends(require_editor)):
    mapping = None
    if choice.mapping is not None:
        mapping = _inspect_date_choice(dataset_id, user.id, choice.mapping)
        if mapping["distinct_dates"] < 2:
            raise HTTPException(422, "The selected format must read at least two different dates.")

    def change(profile):
        if mapping is None:
            profile.pop("date_mapping", None)
        else:
            profile["date_mapping"] = mapping
        return {"date_mapping": mapping}

    return change_dataset_profile(dataset_id, user.id, change)


@router.delete("/{dataset_id}")
async def delete_dataset(dataset_id: str, user=Depends(require_editor)):
    """Deletes both the stored file and its metadata row. Ownership is
    enforced - a user can only delete their own datasets."""
    try:
        result = (
            supabase_admin.table("datasets")
            .select("id, storage_path, user_id")
            .eq("id", dataset_id)
            .eq("user_id", user.id)
            .single()
            .execute()
        )
    except Exception:
        raise HTTPException(status_code=404, detail="Dataset not found")

    dataset = result.data
    if not dataset:
        raise HTTPException(status_code=404, detail="Dataset not found")

    try:
        supabase_admin.storage.from_(BUCKET_NAME).remove([dataset["storage_path"], _workspace_path(user.id, dataset_id)])
    except Exception as e:
        print(f"Warning: could not delete storage file: {e}")

    try:
        supabase_admin.table("datasets").delete().eq("id", dataset_id).eq("user_id", user.id).execute()
    except Exception:
        raise HTTPException(status_code=500, detail="Could not delete dataset record")

    # Best-effort - chunks (if any; only documents have them) shouldn't
    # outlive the dataset they came from, but a cleanup failure here
    # shouldn't block the delete the user actually asked for.
    try:
        delete_document_chunks(dataset_id, user.id)
    except Exception as e:
        print(f"Warning: could not delete document chunks for {dataset_id}: {e}")

    return {"deleted": True, "dataset_id": dataset_id}
