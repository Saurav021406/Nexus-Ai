import json
from types import SimpleNamespace

import pandas as pd
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.deps import get_current_user
from app.routers import forecast, upload
from app.services.date_columns import inspect_date_column
from app.services.root_cause import analyze_root_cause


def test_preview_reports_invalid_and_blank_values_separately():
    data = pd.DataFrame({"Date text": [" 13/01/2026 ", "01/02/2026", "wrong", "", None]})
    result = inspect_date_column(data, "Date text", "%d/%m/%Y")
    assert result == {
        "column": "Date text", "format": "%d/%m/%Y", "nonblank_rows": 3, "parsed_rows": 2,
        "distinct_dates": 2, "first_date": "2026-01-13", "last_date": "2026-02-01",
    }


def test_date_setting_is_validated_saved_with_the_profile_and_can_be_cleared(monkeypatch):
    data = pd.DataFrame({"Date text": ["13/01/2026", "01/02/2026"]})
    original = {"kind": "tabular", "row_count": 2}
    profile = {"id": "d1", "filename": "dates.csv", "analysis": json.dumps(original)}

    class Store:
        def __init__(self):
            self.update_payload = None
            self.filters = {}

        def table(self, table):
            assert table == "datasets"
            self.update_payload = None
            self.filters = {}
            return self

        def select(self, _columns):
            return self

        def update(self, payload):
            self.update_payload = payload
            return self

        def eq(self, field, value):
            self.filters[field] = value
            return self

        def single(self):
            return self

        def execute(self):
            assert self.filters == {"id": "d1", "user_id": "owner"}
            if self.update_payload:
                profile.update(self.update_payload)
                return SimpleNamespace(data=[profile])
            return SimpleNamespace(data=profile)

    monkeypatch.setattr(upload, "supabase_admin", Store())
    monkeypatch.setattr(upload, "get_dataset_dataframe", lambda dataset_id, user_id: data)
    app = FastAPI()
    app.include_router(upload.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="owner", app_metadata={"nexus_role": "analyst"}
    )
    client = TestClient(app)
    path = "/datasets/d1/date-column"
    assert client.put(path, json={"mapping": {"column": "Date text", "format": "%m/%d/%Y"}}).status_code == 422
    assert json.loads(profile["analysis"]) == original

    response = client.put(path, json={"mapping": {"column": "Date text", "format": "%d/%m/%Y"}})
    assert response.status_code == 200
    assert response.json()["date_mapping"]["parsed_rows"] == 2
    assert client.get("/datasets/d1").json()["date_mapping"] == response.json()["date_mapping"]
    assert client.put(path, json={"mapping": None}).json() == {"date_mapping": None}
    assert json.loads(profile["analysis"]) == original


def test_configured_format_controls_root_cause_date_order():
    data = pd.DataFrame({
        "Date text": ["13/01/2026"] * 5 + ["01/02/2026"] * 5,
        "Score": [100] * 5 + [50] * 5,
    })
    result = analyze_root_cause(data, "Score", "Date text", date_format="%d/%m/%Y")
    assert result.overall_before == 500
    assert result.overall_after == 250


def test_forecast_orders_records_using_the_configured_date_format(monkeypatch):
    data = pd.DataFrame({
        "Date text": ["04/02/2026", "13/01/2026", "01/02/2026", "12/01/2026", "03/02/2026", "invalid"],
        "Score": [50, 20, 30, 10, 40, 900],
    })
    monkeypatch.setattr(forecast, "get_dataset_dataframe", lambda dataset_id, user_id: data)
    app = FastAPI()
    app.include_router(forecast.router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="owner")
    client = TestClient(app)
    response = client.post("/forecast", json={
        "dataset_id": "d1", "target_column": "Score", "date_mapping": {"column": "Date text", "format": "%d/%m/%Y"},
    })
    assert response.status_code == 200
    assert response.json()["x_axis_label"] == "Date text"
    assert [record["actual"] for record in response.json()["history"]] == [10, 20, 30, 40, 50]
