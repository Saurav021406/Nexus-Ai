"""Inspect, preview, and apply specific data quality fixes on a copy."""

from dataclasses import dataclass
import hashlib
import json
import math

import pandas as pd
from pydantic import BaseModel, Field, model_validator

SAMPLE_SIZE = 8
BOOLEAN_LABELS = {"yes": "Yes", "y": "Yes", "no": "No", "n": "No"}


class RangeRule(BaseModel):
    column: str
    minimum: float | None = Field(default=None, allow_inf_nan=False)
    maximum: float | None = Field(default=None, allow_inf_nan=False)

    @model_validator(mode="after")
    def verify_bounds(self):
        if self.minimum is None and self.maximum is None:
            raise ValueError("Set a minimum or maximum.")
        if self.minimum is not None and self.maximum is not None and self.minimum > self.maximum:
            raise ValueError("Minimum cannot exceed maximum.")
        return self


@dataclass
class Finding:
    id: str
    title: str
    action: str
    rows: pd.Index
    column: str | None = None
    replacements: pd.Series | None = None

    def preview(self, frame: pd.DataFrame, rows: pd.Index | None = None) -> dict:
        affected = self.rows if rows is None else rows
        samples = []
        for row in affected[:SAMPLE_SIZE]:
            if self.column is None:
                cells = frame.loc[row].iloc[:4]
                before = ", ".join(f"{key}: {_display(value)}" for key, value in cells.items())
                after = None
            else:
                before = _display(frame.at[row, self.column])
                after = _display(self.replacements.at[row]) if self.replacements is not None else None
            samples.append({"source_row": int(row) + 1, "before": before, "after": after})
        return {
            "id": self.id, "title": self.title, "action": self.action, "column": self.column,
            "affected_rows": len(affected), "samples": samples,
        }


def _display(value) -> str | None:
    return None if pd.isna(value) else str(value)[:500]


def _label_variants(series: pd.Series) -> pd.Series:
    counts = series.dropna().loc[lambda values: values.str.strip().ne("")].value_counts()
    if counts.empty or len(counts) > 80:
        return pd.Series(dtype="string")
    normalized = {value: " ".join(value.split()).casefold() for value in counts.index}
    key_set = set(normalized.values())
    replacements = {}
    if key_set <= BOOLEAN_LABELS.keys() and key_set & {"yes", "no"}:
        replacements = {value: BOOLEAN_LABELS[label] for value, label in normalized.items()}
    else:
        preferred = {}
        for value in sorted(counts.index, key=lambda text: (-counts[text], text != text.strip(), text)):
            preferred.setdefault(normalized[value], " ".join(value.split()))
        replacements = {value: preferred[label] for value, label in normalized.items()}
    changed_values = {before: after for before, after in replacements.items() if before != after}
    return series[series.isin(changed_values)].map(changed_values)


def inspect(frame: pd.DataFrame, rule: RangeRule | None = None) -> list[Finding]:
    findings = []
    duplicates = frame.index[frame.duplicated(keep="first")]
    if len(duplicates):
        findings.append(Finding("duplicates", "Exact duplicate rows", "Remove repeats and keep the first copy", duplicates))
    for column in frame.columns:
        series = frame[column]
        if pd.api.types.is_numeric_dtype(series) and not pd.api.types.is_bool_dtype(series):
            nonfinite = frame.index[series.isin([math.inf, -math.inf])]
            if len(nonfinite):
                findings.append(Finding(
                    f"infinite:{column}", "Infinite numeric values", "Set infinite values to missing", nonfinite, column,
                ))
        elif pd.api.types.is_string_dtype(series.dtype):
            variants = _label_variants(series.astype("string"))
            if not variants.empty:
                findings.append(Finding(
                    f"labels:{column}", "Inconsistent labels", "Replace variants with the displayed label",
                    variants.index, column, variants,
                ))
    if rule is not None:
        if rule.column not in frame.columns or not pd.api.types.is_numeric_dtype(frame[rule.column]) or pd.api.types.is_bool_dtype(frame[rule.column]):
            raise ValueError("Choose a numeric column for the allowed range.")
        series = frame[rule.column]
        outside = pd.Series(False, index=frame.index)
        if rule.minimum is not None:
            outside |= series.lt(rule.minimum)
        if rule.maximum is not None:
            outside |= series.gt(rule.maximum)
        rows = frame.index[outside.fillna(False) & ~series.isin([math.inf, -math.inf])]
        if len(rows):
            findings.append(Finding(
                f"range:{rule.column}", "Outside the allowed range", "Set out-of-range values to missing", rows, rule.column,
            ))
    return findings


def review(frame: pd.DataFrame, selected: list[str], rule: RangeRule | None):
    frame = frame.reset_index(drop=True)
    available = {finding.id: finding for finding in inspect(frame, rule)}
    if not selected or not set(selected).issubset(available):
        raise ValueError("Select findings from the current scan.")
    choices = [available[key] for key in dict.fromkeys(selected)]
    removed = available["duplicates"].rows if "duplicates" in selected else pd.Index([], dtype=int)
    cleaned = frame.drop(index=removed).copy()
    if cleaned.empty:
        raise ValueError("These fixes would leave an empty dataset.")
    previews = []
    digest = hashlib.sha256()
    for finding in choices:
        if finding.column is None:
            affected = finding.rows
            source = frame.loc[affected]
        else:
            affected = finding.rows.difference(removed, sort=False)
            source = frame.loc[affected, finding.column]
            if finding.replacements is None:
                series = cleaned[finding.column]
                if pd.api.types.is_integer_dtype(series):
                    dtype = "UInt64" if pd.api.types.is_unsigned_integer_dtype(series) else "Int64"
                    cleaned[finding.column] = series.astype(dtype)
                cleaned.loc[affected, finding.column] = pd.NA
            else:
                cleaned.loc[affected, finding.column] = finding.replacements.loc[affected]
                digest.update(pd.util.hash_pandas_object(finding.replacements.loc[affected]).to_numpy().tobytes())
        digest.update(pd.util.hash_pandas_object(source).to_numpy().tobytes())
        previews.append(finding.preview(frame, affected))
    digest.update(json.dumps({"selected": selected, "rule": rule.model_dump() if rule else None,
                              "rows": len(frame), "columns": list(frame.columns)}, default=str).encode())
    report = {
        "steps_applied": previews,
        "before": {"row_count": len(frame), "missing_values": int(frame.isna().sum().sum()),
                   "duplicate_rows": int(frame.duplicated().sum())},
        "after": {"row_count": len(cleaned), "missing_values": int(cleaned.isna().sum().sum()),
                  "duplicate_rows": int(cleaned.duplicated().sum())},
    }
    return cleaned, report, digest.hexdigest()
