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
from app.routers import chat, report, upload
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
