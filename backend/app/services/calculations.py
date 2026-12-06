"""Owner-scoped callers run these declarative calculations on a DataFrame."""

from __future__ import annotations

import csv
import io
import math
from dataclasses import dataclass
from typing import Literal

import pandas as pd
from pydantic import BaseModel, ConfigDict, Field, model_validator
from app.services.date_columns import DateFormat

MAX_GROUPS = 100
EVIDENCE_PAGE_SIZE = 20
Operation = Literal["count", "sum", "mean", "rate", "ratio"]


class CalculationFilter(BaseModel):
    model_config = ConfigDict(extra="forbid")

    column: str
    operator: Literal["eq", "ne", "gt", "gte", "lt", "lte"]
    value: str = Field(max_length=500)
    date_format: DateFormat | Literal["auto"] | None = None


class MetricDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation: Operation
    column: str | None = None
    value: str | None = Field(default=None, max_length=500)
    denominator_column: str | None = None

    @model_validator(mode="after")
    def validate_operands(self):
        if self.operation == "count":
            if any(item is not None for item in (self.column, self.value, self.denominator_column)):
                raise ValueError("Count uses no operands. Use filters to select rows.")
            return self
        if not self.column:
            raise ValueError("Choose the metric column.")
        if self.operation == "rate":
            if not self.value:
                raise ValueError("Choose the value to count in the rate.")
        elif self.value is not None:
            raise ValueError("Only a matching rate takes a value.")
        if self.operation == "ratio":
            if not self.denominator_column:
                raise ValueError("Choose the denominator column.")
        elif self.denominator_column is not None:
            raise ValueError("Only a ratio takes a denominator column.")
        return self


class CalculationPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    metric: MetricDefinition
    group_by: str | None = None
    filters: list[CalculationFilter] = Field(default_factory=list, max_length=5)
    rank: Literal["highest", "lowest"] | None = None

    @model_validator(mode="after")
    def validate_rank(self):
        if self.rank and not self.group_by:
            raise ValueError("Ranking requires a group column.")
        return self


def metric_unit(definition: MetricDefinition) -> Literal["percent", "number"]:
    return "percent" if definition.operation in ("rate", "ratio") else "number"


def metric_formula(metric: MetricDefinition) -> str:
    if metric.operation == "count":
        return "Count of matching rows"
    if metric.operation == "sum":
        return f'Sum of “{metric.column}”'
    if metric.operation == "mean":
        return f'Sum of “{metric.column}” ÷ number of rows with a numeric value'
    if metric.operation == "rate":
        return f'Count where “{metric.column}” equals “{metric.value}” ÷ nonblank rows × 100'
    return f'Sum of “{metric.column}” ÷ sum of “{metric.denominator_column}” × 100 (rows with both values)'


def _column(frame: pd.DataFrame, name: str) -> pd.Series:
    if name not in frame.columns:
        raise ValueError(f"Column '{name}' is not in this dataset.")
    return frame[name]


def _labels(series: pd.Series) -> pd.Series:
    values = series.astype("string")
    return values.mask(values.str.strip().eq(""))


def _numeric(series: pd.Series) -> pd.Series:
    if not pd.api.types.is_numeric_dtype(series) or pd.api.types.is_bool_dtype(series):
        raise ValueError(f"'{series.name}' must be a numeric column.")
    return series.replace([math.inf, -math.inf], float("nan")).astype(float)


def _filter(frame: pd.DataFrame, condition: CalculationFilter) -> pd.Series:
    series = _column(frame, condition.column)
    comparison = {"gte": "ge", "lte": "le"}.get(condition.operator, condition.operator)
    if condition.date_format:
        format_string = None if condition.date_format == "auto" else condition.date_format
        dates = pd.to_datetime(series, format=format_string, errors="coerce", utc=True)
        try:
            boundary = pd.to_datetime(condition.value, format="ISO8601", utc=True)
        except ValueError as error:
            raise ValueError(f"The date filter for '{condition.column}' requires an ISO date.") from error
        if pd.isna(boundary):
            raise ValueError(f"The date filter for '{condition.column}' requires an ISO date.")
        return (getattr(dates, comparison)(boundary) & dates.notna()).fillna(False)
    if condition.operator in ("eq", "ne") and (
        not pd.api.types.is_numeric_dtype(series) or pd.api.types.is_bool_dtype(series)
    ):
        labels = _labels(series)
        match = labels.eq(condition.value) if condition.operator == "eq" else labels.ne(condition.value)
        return match.fillna(False)
    values = _numeric(series)
    try:
        value = float(condition.value)
    except ValueError as error:
        raise ValueError(f"The filter for '{condition.column}' requires a number.") from error
    if not math.isfinite(value):
        raise ValueError("Filter values must be finite.")
    return (getattr(values, comparison)(value) & values.notna()).fillna(False)


@dataclass
class Evidence:
    columns: list[str]
    frame: pd.DataFrame
    summary: dict

    def page(self, offset: int) -> dict:
        page = self.frame.iloc[offset:offset + EVIDENCE_PAGE_SIZE]
        return {
            "columns": self.columns,
            "rows": [
                {"source_row": int(number) + 1, "values": [_cell(cell) for cell in cells]}
                for number, cells in zip(page.index, page.itertuples(index=False, name=None))
            ],
            "total_rows": len(self.frame),
        }

    def csv_chunks(self):
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer)
        writer.writerow(["Source data row", *[_csv_cell(column) for column in self.columns]])
        for index, cells in zip(self.frame.index, self.frame.itertuples(index=False, name=None)):
            writer.writerow([int(index) + 1, *[_csv_cell(cell) for cell in cells]])
            if buffer.tell() >= 16_384:
                yield buffer.getvalue()
                buffer.seek(0)
                buffer.truncate()
        yield buffer.getvalue()


def _cell(value) -> str | None:
    return None if pd.isna(value) else str(value)


def _csv_cell(value):
    cell = _cell(value)
    if isinstance(value, str) and (value.lstrip().startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n"))):
        return "'" + value
    return cell


def _prepare(frame: pd.DataFrame, plan: CalculationPlan) -> tuple[pd.DataFrame, pd.Series, pd.Series | None]:
    # Stable source data row numbers even after filters or null exclusion.
    frame = frame.reset_index(drop=True)
    mask = pd.Series(True, index=frame.index)
    for condition in plan.filters:
        mask &= _filter(frame, condition)
    frame = frame.loc[mask]
    metric = plan.metric
    denominator = None
    if metric.operation == "count":
        numerator = pd.Series(1.0, index=frame.index)
    elif metric.operation == "rate":
        numerator = _labels(_column(frame, metric.column)).eq(metric.value).astype("Float64")
    else:
        numerator = _numeric(_column(frame, metric.column))
        if metric.operation == "ratio":
            denominator = _numeric(_column(frame, metric.denominator_column))
    return frame, numerator, denominator


def _roll_up(frame: pd.DataFrame, numerator: pd.Series, denominator: pd.Series | None, metric: MetricDefinition) -> tuple[dict, pd.Index]:
    selected = numerator.reindex(frame.index)
    if denominator is not None:
        selected = selected.where(denominator.reindex(frame.index).notna())
    used = selected.dropna()
    top = float(used.sum())
    bottom = None
    if denominator is not None:
        bottom = float(denominator.reindex(used.index).sum())
    elif metric.operation in ("mean", "rate"):
        bottom = len(used)
    if not math.isfinite(top) or (bottom is not None and not math.isfinite(bottom)):
        raise ValueError("The aggregate is too large to calculate safely.")

    if used.empty and metric.operation != "count":
        value = None
    elif bottom is None:
        value = top
    else:
        value = top / bottom * (100 if metric_unit(metric) == "percent" else 1) if bottom != 0 else None
    if value is not None and not math.isfinite(value):
        raise ValueError("The result is too large to display.")
    return {
        "value": value, "matched_rows": len(frame), "used_rows": len(used),
        "numerator": top, "denominator": bottom,
    }, used.index


def _groups(frame: pd.DataFrame, column: str):
    labels = _labels(_column(frame, column))
    if labels.nunique(dropna=False) > MAX_GROUPS:
        raise ValueError(f"Group by a column with at most {MAX_GROUPS} values after filtering.")
    return frame.groupby(labels, dropna=False, sort=True)


def run_calculation(frame: pd.DataFrame, plan: CalculationPlan) -> dict:
    working, numerator, denominator = _prepare(frame, plan)
    total, _ = _roll_up(working, numerator, denominator, plan.metric)
    groups = []
    if plan.group_by:
        for label, rows in _groups(working, plan.group_by):
            summary, _ = _roll_up(rows, numerator, denominator, plan.metric)
            groups.append({"label": _cell(label), **summary})
        if plan.rank:
            direction = -1 if plan.rank == "highest" else 1
            groups.sort(key=lambda item: (item["value"] is None, direction * (item["value"] or 0)))
    return {
        "plan": plan.model_dump(), "formula": metric_formula(plan.metric), "unit": metric_unit(plan.metric),
        "total": total, "groups": groups,
    }


def calculation_evidence(frame: pd.DataFrame, plan: CalculationPlan, group: str | None, group_selected: bool) -> Evidence:
    working, numerator, denominator = _prepare(frame, plan)
    if plan.group_by:
        labels = _labels(_column(working, plan.group_by))
        if group_selected:
            mask = labels.isna() if group is None else labels.eq(group).fillna(False)
            working = working.loc[mask]
    elif group_selected:
        raise ValueError("This calculation has no groups.")
    summary, rows = _roll_up(working, numerator, denominator, plan.metric)
    names = [
        plan.group_by, plan.metric.column, plan.metric.denominator_column,
        *(item.column for item in plan.filters),
    ]
    columns = list(dict.fromkeys(name for name in names if name is not None))
    if not columns:
        columns = list(working.columns[:6])
    return Evidence(columns, working.loc[rows, columns], summary)


def compare_metric(
    frame: pd.DataFrame, definition: MetricDefinition, group_column: str,
    baseline: str, comparison: str, segment_column: str | None,
) -> dict:
    if baseline == comparison:
        raise ValueError("Choose two different groups.")
    if segment_column == group_column:
        raise ValueError("Choose a separate breakdown column.")
    working, numerator, denominator = _prepare(frame, CalculationPlan(metric=definition))
    group_labels = _labels(_column(working, group_column))
    groups = []
    contributions = []
    factor = 100 if metric_unit(definition) == "percent" else 1
    for label in (baseline, comparison):
        rows = working.loc[group_labels.eq(label).fillna(False)]
        if rows.empty:
            raise ValueError("One of the selected groups is missing from this dataset.")
        summary, used = _roll_up(rows, numerator, denominator, definition)
        if summary["value"] is None:
            raise ValueError(f"The saved metric has no defined value for '{label}'.")
        groups.append({"label": label, "rows": len(rows), "usable_rows": len(used), "value": summary["value"]})
        shares = {}
        if segment_column:
            divisor = summary["denominator"] if summary["denominator"] is not None else 1
            for key, segment in _groups(rows.loc[used], segment_column):
                share = float(numerator.loc[segment.index].sum()) / divisor * factor
                if not math.isfinite(share):
                    raise ValueError("The segment contribution is too large to display.")
                shares[_cell(key)] = share
        contributions.append(shares)
    before, after = groups
    delta = after["value"] - before["value"]
    if not math.isfinite(delta):
        raise ValueError("The difference is too large to display.")
    relative = delta / abs(before["value"]) * 100 if before["value"] and factor == 1 else None
    baseline_parts, comparison_parts = contributions
    segments = []
    for label in baseline_parts.keys() | comparison_parts.keys():
        first = baseline_parts.get(label, 0)
        second = comparison_parts.get(label, 0)
        change = second - first
        if not math.isfinite(change):
            raise ValueError("The segment contribution is too large to display.")
        segments.append({"label": label, "baseline": first, "comparison": second, "change": change})
    segments.sort(key=lambda item: (-abs(item["change"]), item["label"] is None, item["label"] or ""))
    return {
        "baseline": before, "comparison": after, "change": delta, "segments": segments,
        "relative_pct": relative if relative is None or math.isfinite(relative) else None,
        "formula": metric_formula(definition),
    }
