"""Compare a metric across two named groups in a tabular dataset."""

from __future__ import annotations

import math
from typing import Literal

import pandas as pd

MAX_SELECTABLE_VALUES = 100
MAX_SEGMENTS = 30
MetricKind = Literal["count", "sum", "mean", "rate"]


def _column(df: pd.DataFrame, name: str) -> pd.Series:
    if name not in df.columns:
        raise ValueError(f"Column '{name}' is not in this dataset.")
    return df[name]


def _labels(series: pd.Series) -> pd.Series:
    labels = series.astype("string")
    return labels.mask(labels.str.strip().eq(""))


def column_values(df: pd.DataFrame, column: str) -> list[dict]:
    counts = _labels(_column(df, column)).value_counts()
    if len(counts) > MAX_SELECTABLE_VALUES:
        raise ValueError(f"Choose a column with at most {MAX_SELECTABLE_VALUES} distinct values.")
    return [
        {"value": str(label), "rows": int(counts[label])}
        for label in sorted(counts.index, key=lambda label: (label.casefold(), label))
    ]


def compare_groups(
    df: pd.DataFrame,
    *,
    group_column: str,
    baseline: str,
    comparison: str,
    kind: MetricKind,
    metric_column: str | None = None,
    match_value: str | None = None,
    segment_column: str | None = None,
) -> dict:
    if baseline == comparison:
        raise ValueError("Choose two different groups.")
    if metric_column == group_column:
        raise ValueError("Choose a metric column different from the group column.")
    if segment_column and segment_column in (group_column, metric_column):
        raise ValueError("Choose a breakdown column different from the group and metric columns.")

    labels = _labels(_column(df, group_column))
    selected = labels.isin([baseline, comparison])
    selected_labels = labels[selected].reset_index(drop=True)
    rows = df.loc[selected].reset_index(drop=True)
    if baseline not in set(selected_labels) or comparison not in set(selected_labels):
        raise ValueError("One of the selected groups is missing from this dataset.")

    if kind == "count":
        values = pd.Series(1, index=rows.index)
    else:
        if metric_column is None:
            raise ValueError("Choose a metric column.")
        metric = _column(rows, metric_column)
        if kind == "rate":
            if match_value is None:
                raise ValueError("Choose the value to count in the rate.")
            values = _labels(metric).eq(match_value).astype("Float64")
        else:
            if not pd.api.types.is_numeric_dtype(metric) or pd.api.types.is_bool_dtype(metric):
                raise ValueError("Sum and average require a numeric metric column.")
            values = metric.replace([math.inf, -math.inf], float("nan"))

    breakdown = _labels(_column(rows, segment_column)) if segment_column else None
    if breakdown is not None and breakdown.nunique(dropna=True) > MAX_SEGMENTS:
        raise ValueError(f"Choose a breakdown column with at most {MAX_SEGMENTS} distinct values in these groups.")

    groups = []
    components = []
    for label in (baseline, comparison):
        mask = selected_labels.eq(label)
        usable = values[mask].dropna()
        if usable.empty:
            raise ValueError(f"Group '{label}' has no usable values for this metric.")
        # A segment's subtotal uses the same denominator as its whole group.
        # This accounts for changes in both the segment metric and the row mix.
        denominator = len(usable) if kind in ("mean", "rate") else 1
        scale = 100 if kind == "rate" else 1
        numeric = usable.astype(float)
        total = float(numeric.sum()) / denominator * scale
        if not math.isfinite(total):
            raise ValueError("The values are too large to aggregate safely.")
        groups.append({"label": label, "rows": int(mask.sum()), "usable_rows": len(usable), "value": total})
        parts = {}
        if breakdown is not None:
            subtotals = numeric.groupby(breakdown.loc[numeric.index], dropna=False).sum()
            parts = {
                None if pd.isna(segment) else str(segment): float(subtotal) / denominator * scale
                for segment, subtotal in subtotals.items()
            }
        components.append(parts)

    before, after = groups
    delta = after["value"] - before["value"]
    if not math.isfinite(delta):
        raise ValueError("The difference is too large to display.")
    relative = delta / abs(before["value"]) * 100 if before["value"] and kind != "rate" else None
    if relative is not None and not math.isfinite(relative):
        relative = None

    base_parts, comparison_parts = components
    segments = []
    for segment in base_parts.keys() | comparison_parts.keys():
        base_value = base_parts.get(segment, 0.0)
        comparison_value = comparison_parts.get(segment, 0.0)
        impact = comparison_value - base_value
        if not all(map(math.isfinite, (base_value, comparison_value, impact))):
            raise ValueError("A segment's contribution is too large to display.")
        segments.append({
            "label": segment, "baseline": base_value, "comparison": comparison_value, "change": impact,
        })
    segments.sort(key=lambda item: (-abs(item["change"]), item["label"] is None, item["label"] or ""))

    return {
        "baseline": before, "comparison": after, "change": delta, "relative_pct": relative,
        "segments": segments,
    }
