import base64
import json
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from PIL import Image
from pptx import Presentation

from app.deps import get_current_user
from app.routers import chat, monitoring, report, upload, viz
from app.services.upload_formats import read_tabular


def client_for(*routers):
    app = FastAPI()
    for router in routers:
        app.include_router(router)
    user = SimpleNamespace(id="workspace-owner", app_metadata={"nexus_role": "analyst"})
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app), user


def test_excel_review_then_import_keeps_selected_sheet_and_types(monkeypatch):
    file = BytesIO()
    with pd.ExcelWriter(file, engine="openpyxl") as writer:
        pd.DataFrame({"Reference": ["ignore"]}).to_excel(writer, sheet_name="Readme", index=False)
        pd.DataFrame({
            "Revenue": ["$1,250.50", "$2,000.00"],
            "Period": ["31/01/2025", "01/02/2025"],
        }).to_excel(writer, sheet_name="Sales", index=False)

    client, _ = client_for(upload.router)
    raw = file.getvalue()
    files = {"file": ("report.xlsx", raw)}
    options = {"sheet": "Sales", "numeric_columns": ["Revenue"], "date": {"column": "Period", "format": "%d/%m/%Y"}}
    preview = client.post("/datasets/upload/review", files=files, data={"options": json.dumps(options)})
    assert preview.status_code == 200
    assert preview.json()["sheets"] == ["Readme", "Sales"]
    assert preview.json()["rows"][0][0] == "1250.5"
    assert preview.json()["date_mapping"]["distinct_dates"] == 2

    def capture(filename, stored_filename, payload, profile, owner, **_):
        assert filename == "report.xlsx"
        assert owner == "workspace-owner"
        assert read_tabular(stored_filename, payload)["Revenue"].tolist() == [1250.5, 2000.0]
        assert profile["date_mapping"]["parsed_rows"] == 2
        return profile

    monkeypatch.setattr(upload, "store_dataset", capture)
    saved = client.post("/datasets/upload", files=files, data={"options": json.dumps(options)})
    assert saved.status_code == 200
    assert saved.json()["row_count"] == 2
    invalid = {**options, "date": {"column": "Period", "format": "%m/%d/%Y"}}
    assert client.post("/datasets/upload", files=files, data={"options": json.dumps(invalid)}).status_code == 422


def test_private_workspace_save_latest_reopen_and_other_owner_denied(monkeypatch):
    client, user = client_for(upload.router)
    dataset_id = str(uuid4())
    storage = MagicMock()
    db = MagicMock()
    db.storage.from_.return_value = storage
    stored = {}
    storage.upload.side_effect = lambda key, data, _options: stored.__setitem__(key, data)
    storage.download.side_effect = lambda key: stored[key]
    storage.list.side_effect = lambda prefix, _options: [
        {"name": key.rsplit("/", 1)[1]} for key in stored if key.startswith(f"{prefix}/")
    ]

    def owned(key, caller):
        if key != dataset_id or caller != "workspace-owner":
            raise HTTPException(404, "Dataset not found")
        return {"filename": "revenue.csv"}

    monkeypatch.setattr(upload, "get_dataset_record", owned)
    monkeypatch.setattr(upload, "supabase_admin", db)
    path = f"/datasets/{dataset_id}/workspace"
    assert client.get(path).json() is None
    snapshot = {"version": 1, "tab": "chat", "messages": [{"role": "user", "content": "How many rows?"}]}
    assert client.put(path, json={"state": snapshot}).status_code == 200
    assert client.get(path).json()["state"] == snapshot
    assert client.get("/datasets/workspace/latest").json()["id"] == dataset_id
    user.id = "another-owner"
    assert client.get(path).status_code == 404
    assert client.put(path, json={"state": snapshot}).status_code == 404
    assert client.get("/datasets/workspace/latest").json() is None


def test_normal_chat_attaches_rows_for_an_exact_calculation(monkeypatch):
    client, _ = client_for(chat.router)
    frame = pd.DataFrame({"revenue": [12, 9, 14]})
    monkeypatch.setattr(chat, "is_document_dataset", lambda *_: False)
    monkeypatch.setattr(chat, "get_dataset_dataframe", lambda *_: frame)
    monkeypatch.setattr(chat, "get_consensus", MagicMock(side_effect=AssertionError("No model needed")))
    answer = client.post("/chat", json={"dataset_id": "test-file", "question": "Total of revenue"})
    assert answer.status_code == 200
    calculation = answer.json()["calculation"]
    assert calculation["total"]["value"] == 35
    evidence = client.post("/chat/evidence", json={"dataset_id": "test-file", "plan": calculation["plan"]})
    assert evidence.status_code == 200
    assert evidence.json()["total_rows"] == 3


def test_composed_report_preserves_chart_order_and_approval_gate(monkeypatch):
    client, _ = client_for(report.router)
    dataset_id, report_id = str(uuid4()), str(uuid4())
    monkeypatch.setattr(report, "get_dataset_record", lambda *_: {"filename": "revenue.csv"})
    saved = {"id": report_id, "version_number": 1, "approval_status": "pending"}

    def create(_dataset_id, _owner, content):
        saved["content"] = content
        return saved

    monkeypatch.setattr(report.report_versions, "create_version", create)
    monkeypatch.setattr(report.report_versions, "get_version", lambda *_: saved)
    chart = BytesIO()
    Image.new("RGB", (20, 12), (70, 100, 160)).save(chart, format="PNG")
    payload = {"dataset_id": dataset_id, "title": "Revenue & findings", "sections": [
        {"heading": "First finding", "body": "Revenue grew by 12%."},
        {"heading": "Second chart", "image_base64": base64.b64encode(chart.getvalue()).decode()},
        {"heading": "Third finding", "body": "Compare again next month."},
    ]}
    assert client.post("/report/composed", json=payload).status_code == 200
    assert client.post("/report/pdf", json={"report_id": report_id}).status_code == 403
    saved["approval_status"] = "approved"
    pptx = client.post("/report/pptx", json={"report_id": report_id})
    assert pptx.status_code == 200
    deck = Presentation(BytesIO(pptx.content))
    assert [slide.shapes[0].text for slide in list(deck.slides)[1:]] == ["First finding", "Second chart", "Third finding"]
    pdf = client.post("/report/pdf", json={"report_id": report_id})
    assert pdf.status_code == 200
    assert pdf.content.startswith(b"%PDF")


def test_uploaded_revision_preserves_family_and_compares_duplicates(monkeypatch):
    client, _ = client_for(upload.router)
    parent, family = str(uuid4()), str(uuid4())
    previous = pd.DataFrame({"Region": ["East", "East", "West"], "Revenue": [10, 10, 30]})
    updated = pd.DataFrame({"Region": ["East", "West", "North"], "Revenue": [10, 60, 8], "Channel": ["A"] * 3})
    monkeypatch.setattr(upload, "load_dataset_profile", lambda *_: (
        {"id": parent, "version_family_id": family}, {"kind": "tabular"},
    ))

    def capture(_filename, _stored_name, _content, profile, owner, **keys):
        assert owner == "workspace-owner"
        assert keys["parent_version_id"] == parent and keys["version_family_id"] == family
        return profile

    monkeypatch.setattr(upload, "store_dataset", capture)
    response = client.post("/datasets/upload", data={"version_of": parent},
                           files={"file": ("next.csv", updated.to_csv(index=False).encode())})
    assert response.status_code == 200
    assert response.json()["parent_version_id"] == parent
    assert response.json()["import_timings"]["processing_ms"] >= 0
    compare = upload._compare_frames(previous, updated)
    assert (compare["rows_added"], compare["rows_removed"]) == (2, 2)
    assert compare["columns_added"] == ["Channel"]
    assert compare["metrics"][0] == {"column": "Revenue", "before": 50, "after": 78, "change": 28}


def test_filtered_dashboard_and_drilldown_use_the_same_rows(monkeypatch):
    client, _ = client_for(viz.router)
    frame = pd.DataFrame({
        "Date": ["2025-01-01", "2025-01-02", "2025-01-03", "2025-01-04"],
        "Region": ["West", "East", "West", "West"],
        "Revenue": [10, 20, 30, 40],
    })
    monkeypatch.setattr(viz, "get_dataset_dataframe", lambda *_: frame)
    recipe = {"chart_type": "bar", "x": "Region", "y": "Revenue", "agg": "sum", "title": "Revenue by region"}
    filters = {"date_column": "Date", "start": "2025-01-02", "end": "2025-01-03", "category_column": "Region",
               "category_value": "West"}
    base = {"dataset_id": "local-chart", "filters": filters}
    dashboard = client.post("/viz/dashboard", json={**base, "recipes": [
        recipe, {**recipe, "y": "removed_column", "title": "Outdated chart"},
    ]}).json()
    assert dashboard["row_count"] == 1 and len(dashboard["charts"]) == 1
    assert "removed_column" in dashboard["skipped"][0]
    source = client.post("/viz/drilldown", json={**base, "recipe": recipe, "category": "West"}).json()
    assert source["total"] == 1 and source["aggregate"] == 30
    assert source["rows"][0][0] == "3"


def test_csv_page_preserves_records_with_embedded_newlines(monkeypatch):
    client, _ = client_for(upload.router)
    db = MagicMock()
    db.storage.from_.return_value.download.return_value = b'label,amount\n"a\nmultiline",1\nb,2\nc,3\n'
    monkeypatch.setattr(upload, "get_dataset_record", lambda *_: {"storage_path": "owned.csv"})
    monkeypatch.setattr(upload, "supabase_admin", db)
    response = client.get(f"/datasets/{uuid4()}/rows?offset=1&limit=1")
    assert response.status_code == 200
    assert response.json()["rows"] == [["b", "2"]]
    assert response.json()["more"] is True


def test_monitor_settings_validate_repeat_and_owner_link(monkeypatch):
    client, _ = client_for(monitoring.router)
    rule, dataset = str(uuid4()), str(uuid4())
    check_owner = MagicMock(return_value={"id": dataset})
    store = MagicMock(return_value={"id": rule})
    monkeypatch.setattr(monitoring, "get_dataset_record", check_owner)
    monkeypatch.setattr(monitoring.monitoring, "update_rule_settings", store)
    assert client.patch(f"/monitoring/rules/{rule}", json={"repeat_minutes": 2}).status_code == 422
    settings = {"repeat_minutes": 30, "analysis_dataset_id": dataset}
    assert client.patch(f"/monitoring/rules/{rule}", json=settings).status_code == 200
    check_owner.assert_called_once_with(dataset, "workspace-owner")
    store.assert_called_once_with(rule, "workspace-owner", settings)
