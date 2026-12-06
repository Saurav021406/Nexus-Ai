import io
import json
from pathlib import PurePosixPath
from zipfile import BadZipFile, ZipFile

import pandas as pd

from app.services.document_extraction import ExtractionError, extract_document_text

TABULAR_EXTENSIONS = (".csv", ".xlsx", ".xls", ".json")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp")
DOCUMENT_EXTENSIONS = (".pdf", ".docx", *IMAGE_EXTENSIONS)
STORED_DOCUMENT_EXTENSIONS = (*DOCUMENT_EXTENSIONS, ".zip")
MAX_ARCHIVE_MEMBERS = 25
MAX_ARCHIVE_BYTES = 100 * 1024 * 1024


def records_dataframe(records: object) -> pd.DataFrame:
    if not isinstance(records, list) or not records or not all(isinstance(row, dict) for row in records):
        raise ValueError("Provide a JSON array of records or an object with a records array.")
    dataframe = pd.json_normalize(records)
    for column, dtype in dataframe.dtypes.items():
        if pd.api.types.is_object_dtype(dtype):
            dataframe[column] = dataframe[column].map(
                lambda value: json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else value
            )
    if dataframe.empty:
        raise ValueError("The dataset has no columns.")
    return dataframe


def read_tabular(
    filename: str, data: bytes, *, sheet: str | int = 0, nrows: int | None = None
) -> pd.DataFrame:
    if filename.lower().endswith(".nexus-table.json"):
        frame = pd.read_json(io.BytesIO(data), orient="table")
        return frame.head(nrows) if nrows is not None else frame
    if filename.lower().endswith(".json"):
        records = json.loads(data)
        if isinstance(records, dict):
            records = records.get("records", [records])
        return records_dataframe(records[:nrows] if isinstance(records, list) and nrows is not None else records)
    if filename.lower().endswith((".xlsx", ".xls")):
        return pd.read_excel(io.BytesIO(data), sheet_name=sheet, nrows=nrows)
    return pd.read_csv(io.BytesIO(data), nrows=nrows)


def read_archive(raw: bytes) -> tuple[pd.DataFrame | None, dict | None]:
    """Read supported members without extracting files to the filesystem."""
    try:
        with ZipFile(io.BytesIO(raw)) as archive:
            entries = archive.infolist()
            if len(entries) > MAX_ARCHIVE_MEMBERS or sum(entry.file_size for entry in entries) > MAX_ARCHIVE_BYTES:
                raise ValueError("A ZIP can contain up to 25 entries and 100 MB of uncompressed data.")
            members = [
                entry for entry in entries
                if not entry.is_dir()
                and "__MACOSX" not in PurePosixPath(entry.filename).parts
                and PurePosixPath(entry.filename).name.lower().endswith(TABULAR_EXTENSIONS + DOCUMENT_EXTENSIONS)
            ]
            if not members:
                raise ValueError("The ZIP has no supported data, document, or image files.")
            is_tabular = [entry.filename.lower().endswith(TABULAR_EXTENSIONS) for entry in members]
            if all(is_tabular):
                frames = [read_tabular(entry.filename, archive.read(entry)) for entry in members]
                columns = set(frames[0].columns)
                if any(set(frame.columns) != columns for frame in frames):
                    raise ValueError("Tabular files in the ZIP must have matching column names.")
                return pd.concat(frames, ignore_index=True), None
            if any(is_tabular):
                raise ValueError("Put tabular files and documents or images in separate ZIP uploads.")
            documents = [extract_document_text(archive.read(entry), entry.filename) for entry in members]
            text = "\n\n".join(
                f"{PurePosixPath(entry.filename).name}\n{document['text']}"
                for entry, document in zip(members, documents)
            )
            return None, {
                "document_type": "zip", "text": text, "word_count": len(text.split()), "char_count": len(text),
                "vision_used": any(document.get("vision_used") for document in documents),
            }
    except (BadZipFile, RuntimeError, NotImplementedError) as error:
        raise ValueError("Could not read the ZIP. Use a valid ZIP without password protection.") from error
    except ExtractionError as error:
        raise ValueError(str(error)) from error
