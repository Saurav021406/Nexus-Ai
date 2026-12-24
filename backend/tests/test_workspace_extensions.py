from io import BytesIO
from types import SimpleNamespace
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
    assert client.post("/connectors/database/import", json={"source": "kpis"}).status_code == 403
    assert client.get("/team/users").status_code == 403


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
