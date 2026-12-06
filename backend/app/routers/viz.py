"""Visualization Agent endpoints."""

import pandas as pd
from datetime import date
import math
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, model_validator

from app.deps import get_current_user
from app.services.datasets import get_dataset_dataframe
from app.services.date_columns import DateFormat
from app.services.visualization import (
    generate_chart,
    explain_chart,
    suggest_multiple_charts_from_request,
    generate_dashboard,
)

router = APIRouter(prefix="/viz", tags=["visualization"])


class ChartRecipe(BaseModel):
    chart_type: str
    x: str | None = None
    y: str | None = None
    color: str | None = None
    agg: Literal["sum", "mean", "count", "median"] = "sum"
    title: str | None = None


class ChartFilters(BaseModel):
    category_column: str | None = None
    category_value: str = Field(default="", max_length=4000)
    date_column: str | None = None
    date_format: DateFormat | None = None
    start: date | None = None
    end: date | None = None

    @model_validator(mode="after")
    def valid_dates(self):
        if (self.start or self.end) and not self.date_column:
            raise ValueError("Choose a date column.")
        if self.start and self.end and self.start > self.end:
            raise ValueError("The start date must come before the end date.")
        return self


class GenerateRequest(ChartRecipe):
    dataset_id: str
    chart_type: str | None = None
    nl_request: str | None = None


class DashboardRequest(BaseModel):
    dataset_id: str
    filters: ChartFilters | None = None
    recipes: list[ChartRecipe] | None = Field(default=None, max_length=8)


class DrilldownRequest(BaseModel):
    dataset_id: str
    recipe: ChartRecipe
    filters: ChartFilters | None = None
    category: str | None = Field(default=None, max_length=4000)
    row: int | None = Field(default=None, ge=0)
    offset: int = Field(default=0, ge=0)


def _load_chart_frame(dataset_id: str, user_id: str, filters: ChartFilters | None = None):
    frame = get_dataset_dataframe(dataset_id, user_id).reset_index(drop=True)
    if not filters:
        return frame
    if filters.category_column:
        if filters.category_column not in frame:
            raise ValueError("The category column is missing from this version.")
        frame = frame[frame[filters.category_column].astype("string").eq(filters.category_value).fillna(False)]
    if filters.date_column and (filters.start or filters.end):
        if filters.date_column not in frame:
            raise ValueError("The date column is missing from this version.")
        dates = pd.to_datetime(frame[filters.date_column].astype("string"),
                               format=filters.date_format or "mixed", errors="coerce", utc=True)
        selected = dates.notna()
        if filters.start:
            selected &= dates.ge(pd.Timestamp(filters.start, tz="UTC"))
        if filters.end:
            selected &= dates.dt.date.le(filters.end)
        frame = frame[selected]
    return frame


def _columns_info(df: pd.DataFrame) -> list[dict]:
    info = []
    for col in df.columns:
        dtype = "numeric" if pd.api.types.is_numeric_dtype(df[col]) else "text"
        info.append({"name": col, "type": dtype})
    return info


def _build_one_chart(df: pd.DataFrame, chart_type: str, x, y, color, agg, title) -> dict:
    figure = generate_chart(df, chart_type=chart_type, x=x, y=y, color=color, agg=agg, title=title)
    insight = explain_chart(df, chart_type=chart_type, x=x, y=y, agg=agg)
    return {
        "chart_type": chart_type,
        "x": x,
        "y": y,
        "color": color,
        "agg": agg,
        "title": title,
        "figure": figure,
        "insight": insight,
    }


@router.post("/generate")
async def generate(payload: GenerateRequest, user=Depends(get_current_user)):
    """Always returns {"charts": [...]} - a single manually-built chart is a
    1-item list; a natural-language request can return up to 3 charts if the
    request genuinely calls for multiple angles on the data."""
    df = await run_in_threadpool(_load_chart_frame, payload.dataset_id, user.id)

    # ---------- Natural language path: can produce multiple charts ----------
    if payload.nl_request and not payload.chart_type:
        try:
            suggestions = await run_in_threadpool(
                suggest_multiple_charts_from_request, _columns_info(df), payload.nl_request
            )
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Could not interpret your request: {e}")

        if not suggestions:
            raise HTTPException(status_code=500, detail="Could not come up with a chart for that request")

        charts = []
        for s in suggestions:
            try:
                chart = await run_in_threadpool(
                    _build_one_chart,
                    df,
                    s.get("chart_type"),
                    s.get("x"),
                    s.get("y"),
                    None,
                    s.get("agg", "sum"),
                    s.get("title"),
                )
                chart["reasoning"] = s.get("reasoning")
                charts.append(chart)
            except Exception:
                continue

        if not charts:
            raise HTTPException(status_code=500, detail="Could not build any of the suggested charts")

        return {"charts": charts, "interpreted": True}

    # ---------- Manual path: exactly one chart ----------
    if not payload.chart_type:
        raise HTTPException(status_code=400, detail="chart_type or nl_request is required")

    try:
        chart = await run_in_threadpool(
            _build_one_chart, df, payload.chart_type, payload.x, payload.y, payload.color, payload.agg, payload.title
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Chart generation failed: {e}")

    return {"charts": [chart], "interpreted": False}


@router.post("/dashboard")
async def dashboard(payload: DashboardRequest, user=Depends(get_current_user)):
    def build():
        df = _load_chart_frame(payload.dataset_id, user.id, payload.filters)
        if df.empty:
            return {"charts": [], "row_count": 0, "skipped": []}
        if payload.recipes is None:
            return {"charts": generate_dashboard(df), "row_count": len(df), "skipped": []}
        charts, skipped = [], []
        for recipe in payload.recipes:
            missing = [column for column in (recipe.x, recipe.y, recipe.color) if column and column not in df]
            try:
                if missing:
                    raise ValueError("Missing columns: " + ", ".join(missing))
                charts.append(_build_one_chart(df, **recipe.model_dump()))
            except (ValueError, TypeError) as error:
                skipped.append(f"{recipe.title or recipe.chart_type}: {error}")
        return {"charts": charts, "row_count": len(df), "skipped": skipped}
    try:
        return await run_in_threadpool(build)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@router.post("/drilldown")
def drilldown(payload: DrilldownRequest, user=Depends(get_current_user)):
    try:
        frame = _load_chart_frame(payload.dataset_id, user.id, payload.filters)
        recipe = payload.recipe
        aggregate = None
        metric = None
        if recipe.chart_type in ("bar", "pie") and recipe.x in frame and payload.category is not None and payload.row is None:
            frame = frame[frame[recipe.x].astype("string").eq(payload.category).fillna(False)]
            if recipe.y:
                if recipe.y not in frame:
                    raise ValueError("The chart metric is missing from this version.")
                frame = frame[frame[recipe.y].notna()]
                metric = "sum" if recipe.chart_type == "pie" else recipe.agg
                value = float(frame[recipe.y].agg(metric))
                aggregate = value if math.isfinite(value) else None
            else:
                metric, aggregate = "count", len(frame)
        elif recipe.chart_type in ("line", "area", "scatter") and payload.row is not None and payload.category is None:
            frame = frame[frame.index == payload.row]
        else:
            raise ValueError("Select a chart point that has supporting rows.")
        if frame.empty:
            return {"columns": [], "rows": [], "total": 0, "aggregate": aggregate, "metric": metric}
        page = frame.iloc[payload.offset:payload.offset + 20, :24].astype("string").fillna("")
        return {
            "columns": ["Source row", *page.columns.tolist()],
            "rows": [[str(index + 1), *(cell[:240] for cell in values)]
                     for index, values in zip(page.index, page.itertuples(index=False, name=None))],
            "total": len(frame), "aggregate": aggregate, "metric": metric,
        }
    except (ValueError, TypeError) as error:
        raise HTTPException(422, str(error)) from error
