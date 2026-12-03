import pandas as pd
import pytest
from fastapi.testclient import TestClient

import app.routers.root_cause as root_cause_router
from app.routers.upload import sample_sales_frame
from app.main import app


class FakeUser:
    id = "user-1"


@pytest.fixture(autouse=True)
def _auth_override():
    app.dependency_overrides[root_cause_router.get_current_user] = lambda: FakeUser()
    yield
    app.dependency_overrides.clear()


def _build_revenue_drop_dataset() -> pd.DataFrame:
    dates = pd.date_range("2026-01-01", periods=60, freq="D")
    rows = []
    for i, date in enumerate(dates):
        is_after = i >= 30
        rows.append({"date": date, "region": "West", "revenue": 200 if is_after else 1000})
        rows.append({"date": date, "region": "East", "revenue": 980})
    return pd.DataFrame(rows)


def test_analyze_endpoint_finds_the_real_driver(monkeypatch):
    df = _build_revenue_drop_dataset()
    monkeypatch.setattr(root_cause_router, "get_dataset_dataframe", lambda dataset_id, user_id: df)
    monkeypatch.setattr(
        root_cause_router.root_cause,
        "explain_root_cause",
        lambda result: {"summary": "s", "key_metrics": ["m"], "recommendation": "r"},
    )

    client = TestClient(app)
    response = client.post(
        "/root-cause/analyze",
        json={"dataset_id": "d1", "metric_column": "revenue", "date_column": "date"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["overall_change"] < 0
    assert body["top_contributors"][0]["segment_value"] == "West"
    assert body["business_summary"]["summary"] == "s"


@pytest.mark.parametrize("include_narrative", [False, True])
def test_sales_demo_returns_exact_numbers_without_a_working_model(monkeypatch, include_narrative):
    calls = []

    def unavailable(_result):
        calls.append(True)
        raise RuntimeError("Model providers are unavailable")

    monkeypatch.setattr(root_cause_router, "get_dataset_dataframe", lambda *_: sample_sales_frame())
    monkeypatch.setattr(root_cause_router.root_cause, "explain_root_cause", unavailable)
    response = TestClient(app).post("/root-cause/analyze", json={
        "dataset_id": "sample",
        "metric_column": "revenue",
        "date_column": "order_date",
        "date_format": "%Y-%m-%d",
        "segment_columns": ["region", "channel"],
        "include_narrative": include_narrative,
    })
    assert response.status_code == 200
    body = response.json()
    assert body["period_before"]["end"] == "2026-09-30"
    assert body["period_after"]["start"] == "2026-10-01"
    assert body["overall_change"] < 0
    assert {segment["segment_value"] for segment in body["top_contributors"][:2]} == {"West", "Online"}
    assert "decreased" in body["business_summary"]["summary"]
    assert len(calls) == int(include_narrative)


def test_analyze_endpoint_returns_400_for_unknown_metric_column(monkeypatch):
    df = _build_revenue_drop_dataset()
    monkeypatch.setattr(root_cause_router, "get_dataset_dataframe", lambda dataset_id, user_id: df)

    client = TestClient(app)
    response = client.post(
        "/root-cause/analyze",
        json={"dataset_id": "d1", "metric_column": "does_not_exist", "date_column": "date"},
    )

    assert response.status_code == 400


def test_analyze_endpoint_respects_explicit_segment_columns(monkeypatch):
    df = _build_revenue_drop_dataset()
    df["extra_col"] = "always_the_same"
    monkeypatch.setattr(root_cause_router, "get_dataset_dataframe", lambda dataset_id, user_id: df)
    monkeypatch.setattr(
        root_cause_router.root_cause,
        "explain_root_cause",
        lambda result: {"summary": "s", "key_metrics": [], "recommendation": "r"},
    )

    client = TestClient(app)
    response = client.post(
        "/root-cause/analyze",
        json={
            "dataset_id": "d1",
            "metric_column": "revenue",
            "date_column": "date",
            "segment_columns": ["region"],
        },
    )

    assert response.status_code == 200
    assert response.json()["segment_columns_analyzed"] == ["region"]


def test_group_endpoints_read_the_users_dataset_and_need_no_dates(monkeypatch):
    df = pd.DataFrame({"Version": ["first", "second", "second"], "Passed": ["Yes", "Yes", "No"]})

    def load(dataset_id, user_id):
        assert dataset_id == "dataset"
        assert user_id == FakeUser.id
        return df

    monkeypatch.setattr(root_cause_router, "get_dataset_dataframe", load)
    client = TestClient(app)
    options = client.post("/root-cause/comparison/values", json={"dataset_id": "dataset", "column": "Version"})
    assert options.json()["values"] == [{"value": "first", "rows": 1}, {"value": "second", "rows": 2}]

    result = client.post("/root-cause/compare", json={
        "dataset_id": "dataset", "group_column": "Version", "baseline": "first", "comparison": "second",
        "metric": {"kind": "rate", "column": "Passed", "value": "Yes"},
    })
    assert result.status_code == 200
    assert result.json()["change"] == -50
