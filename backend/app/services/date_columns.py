"""Validate a user-selected date format without modifying the source file."""

from typing import Literal

import pandas as pd

DateFormat = Literal["%Y-%m-%d", "%d/%m/%Y", "%m/%d/%Y", "%Y/%m/%d", "%d-%m-%Y", "%m-%d-%Y"]


def parse_text_dates(series: pd.Series, date_format: DateFormat) -> pd.Series:
    return pd.to_datetime(series.astype("string").str.strip(), format=date_format, errors="coerce")


def inspect_date_column(df: pd.DataFrame, column: str, date_format: DateFormat) -> dict:
    if column not in df.columns:
        raise ValueError("This column is not in the dataset.")
    source = df[column]
    if pd.api.types.is_numeric_dtype(source) or pd.api.types.is_datetime64_any_dtype(source):
        raise ValueError("Choose a column containing dates stored as text.")

    text = source.astype("string").str.strip()
    dates = parse_text_dates(source, date_format).dropna()
    return {
        "column": column,
        "format": date_format,
        "nonblank_rows": int(text.fillna("").ne("").sum()),
        "parsed_rows": len(dates),
        "distinct_dates": int(dates.nunique()),
        "first_date": dates.min().date().isoformat() if not dates.empty else None,
        "last_date": dates.max().date().isoformat() if not dates.empty else None,
    }
