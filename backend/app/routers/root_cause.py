"""Root Cause Analysis endpoint (one of the 3 starred features)."""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from app.deps import get_current_user
from app.routers.metrics import resolve_metric
from app.services import group_comparison, root_cause
from app.services.calculations import CalculationFilter, CalculationPlan, MetricDefinition, compare_metric, run_calculation
from app.services.date_columns import DateFormat
from app.services.datasets import get_dataset_dataframe

router = APIRouter(prefix="/root-cause", tags=["root-cause"])


class ComparisonValuesRequest(BaseModel):
    dataset_id: str
    column: str


class CountMetric(BaseModel):
    kind: Literal["count"]


class NumericMetric(BaseModel):
    kind: Literal["sum", "mean"]
    column: str


class RateMetric(BaseModel):
    kind: Literal["rate"]
    column: str
    value: str = Field(min_length=1)


class SavedMetric(BaseModel):
    kind: Literal["saved"]
    metric_id: UUID


class GroupComparisonRequest(BaseModel):
    dataset_id: str
    group_column: str
    baseline: str = Field(min_length=1)
    comparison: str = Field(min_length=1)
    metric: Annotated[CountMetric | NumericMetric | RateMetric | SavedMetric, Field(discriminator="kind")]
    segment_column: str | None = None


@router.post("/comparison/values")
def get_comparison_values(payload: ComparisonValuesRequest, user=Depends(get_current_user)):
    dataframe = get_dataset_dataframe(payload.dataset_id, user.id)
    try:
        return {"values": group_comparison.column_values(dataframe, payload.column)}
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@router.post("/compare")
def compare_groups(payload: GroupComparisonRequest, user=Depends(get_current_user)):
    dataframe = get_dataset_dataframe(payload.dataset_id, user.id)
    try:
        if isinstance(payload.metric, SavedMetric):
            saved = resolve_metric(payload.dataset_id, user.id, payload.metric.metric_id)
            return compare_metric(
                dataframe, MetricDefinition.model_validate(saved["definition"]), payload.group_column,
                payload.baseline, payload.comparison, payload.segment_column,
            )
        return group_comparison.compare_groups(
            dataframe,
            group_column=payload.group_column,
            baseline=payload.baseline,
            comparison=payload.comparison,
            kind=payload.metric.kind,
            metric_column=getattr(payload.metric, "column", None),
            match_value=getattr(payload.metric, "value", None),
            segment_column=payload.segment_column,
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


class RootCauseRequest(BaseModel):
    include_ai_summary: bool = False
    dataset_id: str
    metric_column: str
    date_column: str
    date_format: DateFormat | None = None
    aggregation: str = "sum"  # "sum" | "mean"
    direction: str = "decrease"  # "decrease" | "increase"
    segment_columns: list[str] | None = None  # None = auto-detect


@router.post("/analyze")
async def analyze_root_cause(payload: RootCauseRequest, user=Depends(get_current_user)):
    def _run() -> dict:
        dataframe = get_dataset_dataframe(payload.dataset_id, user.id)
        try:
            result = root_cause.analyze_root_cause(
                dataframe,
                metric_column=payload.metric_column,
                date_column=payload.date_column,
                aggregation=payload.aggregation,
                direction=payload.direction,
                segment_columns=payload.segment_columns,
                date_format=payload.date_format,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))

        business_summary = root_cause.summarize_root_cause(result)
        ai_summary_available = False
        if payload.include_ai_summary:
            try:
                narrative = root_cause.explain_root_cause(result)
                if isinstance(narrative, dict):
                    for name, value in business_summary.items():
                        candidate = narrative.get(name)
                        if isinstance(candidate, type(value)):
                            business_summary[name] = candidate
                            ai_summary_available = True
            except (RuntimeError, ValueError):
                pass

        evidence = {}
        for period, operator in (("before", "lt"), ("after", "gte")):
            try:
                plan = CalculationPlan(
                    metric=MetricDefinition(operation=result.aggregation, column=result.metric_column),
                    filters=[CalculationFilter(
                        column=result.date_column, operator=operator, value=result.split_at,
                        date_format=payload.date_format or "auto",
                    )],
                )
                evidence[period] = run_calculation(dataframe, plan)
            except ValueError:
                # The original analysis remains available for inputs without compatible evidence.
                break

        return {
            "metric_column": result.metric_column,
            "date_column": result.date_column,
            "aggregation": result.aggregation,
            "direction": result.direction,
            "period_before": result.period_before,
            "period_after": result.period_after,
            "overall_before": result.overall_before,
            "overall_after": result.overall_after,
            "overall_change": result.overall_change,
            "overall_pct_change": result.overall_pct_change,
            "segment_columns_analyzed": result.segment_columns_analyzed,
            "top_contributors": [
                {
                    "segment_column": c.segment_column,
                    "segment_value": c.segment_value,
                    "before": c.before,
                    "after": c.after,
                    "delta": c.delta,
                    "contribution_pct": c.contribution_pct,
                }
                for c in result.top_contributors
            ],
            "warnings": result.warnings,
            "business_summary": business_summary,
            "ai_summary_available": ai_summary_available,
            "comparison_evidence": evidence,
        }

    return await run_in_threadpool(_run)
