import csv
import io
from types import SimpleNamespace
from uuid import uuid4

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.deps import get_current_user
from app.routers import chat, cleaning, metrics, root_cause
from app.services.calculations import CalculationPlan, MetricDefinition, calculation_evidence, run_calculation
from app.services.quality_review import RangeRule, review


def test_ranked_rate_uses_filtered_nonblank_rows_and_evidence_matches_denominator():
    data = pd.DataFrame({
        "Plan": ["A", "A", "A", "B", "B", "B"],
        "Completed": ["Yes", "No", None, "Yes", "Yes", "No"],
        "Month": [1, 1, 1, 1, 1, 2],
    })
    plan = CalculationPlan(
        metric=MetricDefinition(operation="rate", column="Completed", value="Yes"),
        group_by="Plan", rank="highest",
        filters=[{"column": "Month", "operator": "eq", "value": "1"}],
    )
    result = run_calculation(data, plan)
    assert [(group["label"], group["value"]) for group in result["groups"]] == [("B", 100), ("A", 50)]
    assert result["total"]["value"] == 75
    evidence = calculation_evidence(data, plan, "A", True)
    assert evidence.summary["denominator"] == 2
    assert evidence.page(0)["rows"] == [
        {"source_row": 1, "values": ["A", "Yes", "1"]},
        {"source_row": 2, "values": ["A", "No", "1"]},
    ]


def test_evidence_csv_neutralizes_formulas_in_text_and_retains_numeric_values():
    data = pd.DataFrame({"=field": ["=1+1", " @SUM(A1)"], "score": [-1, 2]})
    plan = CalculationPlan(metric=MetricDefinition(operation="count"))
    evidence = calculation_evidence(data, plan, None, False)
    csv_rows = list(csv.reader(io.StringIO("".join(evidence.csv_chunks()))))
    assert csv_rows == [
        ["Source data row", "'=field", "score"],
        ["1", "'=1+1", "-1"],
        ["2", "' @SUM(A1)", "2"],
    ]


@pytest.mark.parametrize("question", [
    "Show Total Sales by Region.",
    "Show total sales by region and the overall total",
    "Show total sales by region and the grand total.",
    "Showtotal sales by region and the grand total.",
])
def test_chat_calculates_dictated_sales_breakdown_without_model(monkeypatch, question):
    sales = pd.DataFrame({"Sales": [100, 200, 300], "Region": ["North", "West", "North"]})
    monkeypatch.setattr(chat, "is_document_dataset", lambda *_: False)
    monkeypatch.setattr(chat, "get_dataset_dataframe", lambda *_: sales)

    def unexpected_model_call(*args, **kwargs):
        pytest.fail("Grouped totals should be computed from the dataset")

    monkeypatch.setattr(chat, "get_consensus", unexpected_model_call)
    response = _client(chat.router).post("/chat", json={
        "dataset_id": "sales-test", "question": question,
    })
    assert response.status_code == 200
    calculation = response.json()["calculation"]
    assert calculation["total"]["value"] == 600
    assert {row["label"]: row["value"] for row in calculation["groups"]} == {"North": 400, "West": 200}


def test_chat_executes_model_plan_without_giving_it_source_rows(monkeypatch):
    data = pd.DataFrame({"Region": ["North", "North", "Private row"], "Revenue": [10, 20, 9000]})
    monkeypatch.setattr(chat, "is_document_dataset", lambda *_: False)
    monkeypatch.setattr(chat, "get_dataset_dataframe", lambda dataset_id, user_id: data)

    def interpret(prompt, **_):
        assert "Private row" not in prompt and "9000" not in prompt
        return {"plan": {
            "metric": {"operation": "sum", "column": "Revenue"},
            "filters": [{"column": "Region", "operator": "eq", "value": "North"}],
        }}

    monkeypatch.setattr(chat, "get_consensus_json", interpret)
    client = _client(chat.router)
    response = client.post("/chat", json={
        "dataset_id": "dataset", "question": "What is North's total revenue?", "verify_calculation": True,
    })
    assert response.status_code == 200
    calculation = response.json()["calculation"]
    assert calculation["total"]["value"] == 30
    evidence = client.post("/chat/evidence", json={"dataset_id": "dataset", "plan": calculation["plan"]})
    assert evidence.json()["total_rows"] == 2


def test_saved_metric_is_reused_by_chart_and_comparison_and_preserves_other_settings(monkeypatch):
    data = pd.DataFrame({
        "Run": ["A", "A", "B", "B", "B"],
        "Category": ["First", "Second", "First", "Second", "First"],
        "Completed": [1, 2, 2, 2, 99],
        "Planned": [2, 4, 2, 3, None],
    })
    profile = {"date_mapping": {"column": "Original date"}}
    for module in (metrics, root_cause):
        monkeypatch.setattr(module, "get_dataset_dataframe", lambda *_: data)
    monkeypatch.setattr(metrics, "load_dataset_profile", lambda *_: ({}, profile))
    monkeypatch.setattr(metrics, "change_dataset_profile", lambda dataset_id, user_id, change: change(profile))
    client = _client(metrics.router, root_cause.router)

    path = "/datasets/dataset/metrics"
    saved = client.post(path, json={
        "name": "Completion rate",
        "definition": {"operation": "ratio", "column": "Completed", "denominator_column": "Planned"},
    })
    assert saved.status_code == 200
    metric_id = saved.json()["metrics"][0]["id"]
    assert profile["date_mapping"] == {"column": "Original date"}
    chart = client.post(path + "/evaluate", json={"metric_id": metric_id, "group_by": "Run"})
    assert [row["value"] for row in chart.json()["groups"]] == [50, 80]
    compared = client.post("/root-cause/compare", json={
        "dataset_id": "dataset", "group_column": "Run", "baseline": "A", "comparison": "B",
        "metric": {"kind": "saved", "metric_id": metric_id}, "segment_column": "Category",
    })
    assert compared.status_code == 200
    assert compared.json()["change"] == 30
    assert sum(item["change"] for item in compared.json()["segments"]) == pytest.approx(30)
    assert client.post(path + "/evaluate", json={"metric_id": str(uuid4())}).status_code == 404


def test_cleaning_preview_shows_the_selected_edits_and_keeps_original_unchanged():
    data = pd.DataFrame({"Answer": ["Yes", "Yes", "Y", "No"], "Hours": [5, 5, 10, 201]})
    cleaned, report, _ = review(data, ["duplicates", "labels:Answer", "range:Hours"], RangeRule(column="Hours", maximum=24))
    assert len(data) == 4
    assert data.loc[2, "Answer"] == "Y" and data.loc[3, "Hours"] == 201
    assert cleaned["Answer"].tolist() == ["Yes", "Yes", "No"]
    assert pd.isna(cleaned.loc[3, "Hours"])
    assert report["steps_applied"][1]["samples"] == [{"source_row": 3, "before": "Y", "after": "Yes"}]
    assert report["after"]["row_count"] == 3


def test_cleaning_apply_requires_matching_preview_and_editor_role(monkeypatch):
    data = pd.DataFrame({"Label": ["Yes", "Y"]})
    monkeypatch.setattr(cleaning, "get_dataset_dataframe", lambda *_: data)
    writes = []
    monkeypatch.setattr(cleaning, "_save_cleaned_copy", lambda *args: writes.append(args) or {"version_number": 1})
    client = _client(cleaning.router)
    body = {"dataset_id": "dataset", "issues": ["labels:Label"]}
    preview = client.post("/clean/review/preview", json=body)
    assert preview.status_code == 200
    assert not writes
    assert client.post("/clean/review/apply", json={**body, "preview_token": "0" * 64}).status_code == 409
    assert not writes
    payload = {**body, "preview_token": preview.json()["preview_token"]}
    assert _client(cleaning.router, role="viewer").post("/clean/review/apply", json=payload).status_code == 403
    assert client.post("/clean/review/apply", json=payload).status_code == 200
    assert len(writes) == 1


def test_quality_review_can_open_affected_rows_beyond_the_initial_sample(monkeypatch):
    data = pd.DataFrame({"Value": [50] * 11})
    monkeypatch.setattr(cleaning, "get_dataset_dataframe", lambda *_: data)
    response = _client(cleaning.router).post("/clean/review/rows", json={
        "dataset_id": "dataset", "issue_id": "duplicates", "offset": 8,
    })
    assert response.status_code == 200
    assert response.json()["total"] == 10
    assert [row["source_row"] for row in response.json()["samples"]] == [10, 11]


def _client(*routers, role="analyst"):
    app = FastAPI()
    for router in routers:
        app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="owner", app_metadata={"nexus_role": role})
    return TestClient(app)
