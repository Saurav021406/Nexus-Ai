from io import BytesIO
from types import SimpleNamespace
from unittest.mock import MagicMock
from zipfile import ZipFile

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from PIL import Image
from pptx import Presentation
import pytest

from app.config import settings
from app.deps import get_current_user, user_role
from app.routers import database, team, upload
from app.services.document_extraction import extract_document_text
from app.services.presentation import render_presentation
from app.services.upload_formats import read_archive, read_tabular


def test_role_metadata_is_server_controlled(monkeypatch):
    monkeypatch.setattr(settings, "nexus_admin_user_ids", "admin-id")
    monkeypatch.setattr(settings, "nexus_default_role", "analyst")
    user = SimpleNamespace(id="account-id", user_metadata={"nexus_role": "admin"})
    assert user_role(user) == "analyst"
    user.app_metadata = {"nexus_role": "viewer"}
    assert user_role(user) == "viewer"
    user.id = "admin-id"
    assert user_role(user) == "admin"


def test_viewer_cannot_upload_import_or_manage_team():
    app = FastAPI()
    app.include_router(upload.router)
    app.include_router(database.router)
    app.include_router(team.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="viewer-id", app_metadata={"nexus_role": "viewer"}
    )
    client = TestClient(app)
    assert client.post("/datasets/upload", files={"file": ("data.csv", b"a\n1")}).status_code == 403
    assert client.post("/datasets/upload/signed", json={"filename": "data.csv", "size_bytes": 5}).status_code == 403
    assert client.post("/datasets/sample-sales").status_code == 403
    assert client.post("/connectors/database/import", json={"source": "kpis"}).status_code == 403
    assert client.get("/team/users").status_code == 403


def test_signed_import_is_owned_and_a_completed_request_can_be_retried(monkeypatch):
    app = FastAPI()
    app.include_router(upload.router)
    user = SimpleNamespace(id="signed-import-test-owner", app_metadata={"nexus_role": "analyst"})
    app.dependency_overrides[get_current_user] = lambda: user
    storage = MagicMock()
    storage.create_signed_upload_url.side_effect = lambda path: {"path": path, "token": "test"}
    storage.download.return_value = b"a\n1\n"
    supabase = MagicMock()
    supabase.storage.from_.return_value = storage
    lookup = supabase.table.return_value.select.return_value.eq.return_value.eq.return_value.limit.return_value
    lookup.execute.side_effect = [
        SimpleNamespace(data=[]),
        SimpleNamespace(data=[{"filename": "data.csv", "analysis": '{"kind": "tabular"}'}]),
    ]
    monkeypatch.setattr(upload, "supabase_admin", supabase)
    client = TestClient(app)
    metadata = {"filename": "data.csv", "size_bytes": 4}
    signed = client.post("/datasets/upload/signed", json=metadata)
    assert signed.status_code == 200
    intent = signed.json()
    assert intent["path"] == f'{user.id}/pending-imports/{intent["upload_id"]}'
    complete = {**metadata, "upload_id": intent["upload_id"]}
    result = client.post("/datasets/upload/complete", json=complete)
    assert result.status_code == 200
    assert result.json()["dataset_id"] == intent["upload_id"]
    assert result.json()["row_count"] == 1
    storage.download.assert_called_once_with(intent["path"])
    storage.remove.assert_called_once_with([intent["path"]])
    assert client.post("/datasets/upload/complete", json=complete).json()["dataset_id"] == intent["upload_id"]
    storage.download.assert_called_once()


def test_sales_sample_is_private_reusable_and_contains_a_revenue_drop(monkeypatch):
    app = FastAPI()
    app.include_router(upload.router)
    user = SimpleNamespace(id="sample-owner", app_metadata={"nexus_role": "analyst"})
    app.dependency_overrides[get_current_user] = lambda: user
    supabase = MagicMock()
    table = supabase.table.return_value
    dataset_query = table.select.return_value.eq.return_value.eq.return_value.single.return_value
    records = {}

    def read_record():
        dataset_id = table.select.return_value.eq.call_args.args[1]
        owner_id = table.select.return_value.eq.return_value.eq.call_args.args[1]
        return SimpleNamespace(data=records.get((owner_id, dataset_id)))

    def save_record(record, **_):
        records.setdefault((record["user_id"], record["id"]), record)
        return MagicMock()

    dataset_query.execute.side_effect = read_record
    table.upsert.side_effect = save_record
    monkeypatch.setattr(upload, "supabase_admin", supabase)
    client = TestClient(app)
    first = client.post("/datasets/sample-sales")
    assert first.status_code == 200
    assert first.json()["row_count"] == 360
    assert first.json()["date_mapping"]["distinct_dates"] == 60
    assert client.post("/datasets/sample-sales").json() == first.json()
    table.upsert.assert_called_once()

    storage_path, raw, options = supabase.storage.from_.return_value.upload.call_args.args
    assert storage_path.startswith(f"{user.id}/{first.json()['dataset_id']}_")
    assert options["upsert"] == "true"
    frame = read_tabular(upload.SAMPLE_FILENAME, raw)
    frame["month"] = frame["order_date"].astype(str).str[:7]
    totals = frame.groupby(["region", "channel", "month"])["revenue"].sum().unstack()
    change = totals["2026-10"] - totals["2026-09"]
    assert change.idxmin() == ("West", "Online")
    assert change.sum() < 0

    user.id = "different-sample-owner"
    assert client.get(f"/datasets/{first.json()['dataset_id']}").status_code == 404
    assert client.post("/datasets/sample-sales").json()["dataset_id"] != first.json()["dataset_id"]


def test_database_snapshot_uses_owner_token_and_explicit_columns(monkeypatch):
    monkeypatch.setattr(settings, "nexus_database_sources", "sales:revenue,month")
    app = FastAPI()
    app.include_router(database.router)

    def authenticated(request: Request):
        request.state.access_token = "user-token"
        return SimpleNamespace(id="owner", app_metadata={"nexus_role": "analyst"})

    def read_database(_url, headers, params, **_):
        assert headers["Authorization"] == "Bearer user-token"
        assert params["select"] == "revenue,month"
        assert params["user_id"] == "eq.owner"
        return database.httpx.Response(
            200, request=database.httpx.Request("GET", _url),
            headers={"Content-Range": "0-0/1"}, json=[{"revenue": 120, "month": "01"}]
        )

    app.dependency_overrides[get_current_user] = authenticated
    monkeypatch.setattr(database.httpx, "get", read_database)
    monkeypatch.setattr(database, "store_dataset", lambda filename, _name, raw, profile, owner: {
        "filename": filename, "owner": owner, "row_count": profile["row_count"],
        "month": read_tabular(filename, raw).iloc[0]["month"],
    })
    client = TestClient(app)
    assert client.post("/connectors/database/import", json={"source": "private"}).status_code == 404
    result = client.post("/connectors/database/import", json={"source": "sales"})
    assert result.json() == {"filename": "sales.json", "owner": "owner", "row_count": 1, "month": "01"}


def test_zip_import_combines_matching_schemas_without_extracting_paths():
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        archive.writestr("January.csv", "month,revenue\nJan,50")
        archive.writestr("nested/February.json", '[{"month":"Feb","revenue":70}]')
    frame, document = read_archive(buffer.getvalue())
    assert document is None
    assert frame["revenue"].tolist() == [50, 70]


def test_image_extraction_supports_metadata_without_vision(monkeypatch):
    monkeypatch.setattr(settings, "nexus_image_vision_model", "")
    buffer = BytesIO()
    Image.new("RGB", (32, 16), "white").save(buffer, "PNG")
    profile = extract_document_text(buffer.getvalue(), "sample.png")
    assert (profile["document_type"], profile["width"], profile["height"]) == ("image", 32, 16)
    assert not profile["vision_used"]


@pytest.mark.parametrize("outline", [False, True])
def test_powerpoint_reopens_with_editable_unicode_content(outline):
    deck = render_presentation({
        "title": "व्यापार की समीक्षा",
        "sections": [{"heading": "Ingresos", "bullets": ["Ingresos de enero: 120"]}],
    }, outline=outline)
    reopened = Presentation(BytesIO(deck))
    assert len(reopened.slides) == 2
    assert any(shape.text == "व्यापार की समीक्षा" for shape in reopened.slides[0].shapes)
    assert any("Ingresos de enero: 120" in shape.text for shape in reopened.slides[1].shapes)
