from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator

from app.deps import get_current_user, require_editor
from app.routers.upload import change_dataset_profile, load_dataset_profile
from app.services.calculations import CalculationPlan, MetricDefinition, run_calculation
from app.services.datasets import get_dataset_dataframe

router = APIRouter(prefix="/datasets/{dataset_id}/metrics", tags=["custom metrics"])
MAX_METRICS = 25


class SaveMetric(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    definition: MetricDefinition


class EvaluateMetric(BaseModel):
    metric_id: UUID | None = None
    definition: MetricDefinition | None = None
    group_by: str | None = None

    @model_validator(mode="after")
    def verify_source(self):
        if (self.metric_id is None) == (self.definition is None):
            raise ValueError("Provide one saved metric or one new definition.")
        return self


def resolve_metric(dataset_id: str, user_id: str, metric_id: UUID) -> dict:
    _, profile = load_dataset_profile(dataset_id, user_id)
    for metric in profile.get("custom_metrics", []):
        if metric["id"] == str(metric_id):
            return metric
    raise HTTPException(404, "Custom metric not found in this dataset.")


def _calculate(frame, definition: MetricDefinition, group_by: str | None = None):
    try:
        return run_calculation(frame, CalculationPlan(metric=definition, group_by=group_by))
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@router.post("/evaluate")
def evaluate_metric(dataset_id: str, payload: EvaluateMetric, user=Depends(get_current_user)):
    definition = payload.definition
    if payload.metric_id is not None:
        saved = resolve_metric(dataset_id, user.id, payload.metric_id)
        definition = MetricDefinition.model_validate(saved["definition"])
    return _calculate(get_dataset_dataframe(dataset_id, user.id), definition, payload.group_by)


def _save(dataset_id: str, payload: SaveMetric, user_id: str, metric_id: UUID | None = None):
    name = payload.name.strip()
    if not name:
        raise HTTPException(422, "Enter a name for the metric.")
    _calculate(get_dataset_dataframe(dataset_id, user_id), payload.definition)

    def change(profile):
        current = profile.setdefault("custom_metrics", [])
        if any(item["name"].casefold() == name.casefold() and item["id"] != str(metric_id) for item in current):
            raise HTTPException(409, "This dataset already has a metric with that name.")
        saved = {"id": str(metric_id or uuid4()), "name": name, "definition": payload.definition.model_dump()}
        if metric_id is None:
            if len(current) >= MAX_METRICS:
                raise HTTPException(422, f"Save up to {MAX_METRICS} metrics per dataset.")
            current.append(saved)
        else:
            for index, item in enumerate(current):
                if item["id"] == str(metric_id):
                    current[index] = saved
                    break
            else:
                raise HTTPException(404, "Custom metric not found in this dataset.")
        return {"metrics": current}

    return change_dataset_profile(dataset_id, user_id, change)


@router.post("")
def create_metric(dataset_id: str, payload: SaveMetric, user=Depends(require_editor)):
    return _save(dataset_id, payload, user.id)


@router.put("/{metric_id}")
def replace_metric(dataset_id: str, metric_id: UUID, payload: SaveMetric, user=Depends(require_editor)):
    return _save(dataset_id, payload, user.id, metric_id)


@router.delete("/{metric_id}")
def remove_metric(dataset_id: str, metric_id: UUID, user=Depends(require_editor)):
    def change(profile):
        current = profile.get("custom_metrics", [])
        remaining = [item for item in current if item["id"] != str(metric_id)]
        if len(current) == len(remaining):
            raise HTTPException(404, "Custom metric not found in this dataset.")
        profile["custom_metrics"] = remaining
        return {"metrics": remaining}

    return change_dataset_profile(dataset_id, user.id, change)
