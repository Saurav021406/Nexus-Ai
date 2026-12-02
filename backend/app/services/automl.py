"""AutoML Engine (Phase 5 of the roadmap).

This replaces agents/ml_engineer.py's Phase-4-era placeholder - which
explicitly only ever REASONED about "is this dataset ready for modeling"
via an LLM, and never trained anything (see that file's own docstring:
"Do NOT implement the complete Phase 5 AutoML engine here"). This module
is that engine: genuine model training, cross-validation, and SHAP
explainability, using actual scikit-learn/XGBoost/LightGBM/CatBoost code - not an
LLM guessing at plausible-sounding numbers.

    dataset + target column
        -> detect_problem_type()      (classification vs regression - rule-based, free)
        -> _build_feature_matrix()    (impute/scale/encode + free ID-column and
                                        leakage/imbalance diagnostics, no LLM call)
        -> train_and_compare()        (multiple real models, k-fold CV, held-out test metrics)
        -> compute_shap_importance()  (real SHAP values on the winning model)
        -> explain_results()          (Business Analyst LLM layer - plain English,
                                        grounded ONLY in the exact numbers above,
                                        same "never invent a number" discipline as
                                        every other specialist in this codebase)
        -> register_model() / predict_with_model()
                                       (persist the winning model + its exact
                                        preprocessing so it can actually be
                                        used on new rows later, not just
                                        reported on once and discarded)

Clustering and forecasting are deliberately NOT duplicated here:
forecasting already has its own real, working implementation (see
services powering /forecast - agents/ml_engineer.py's docstring already
points at this), and clustering has a much smaller, distinct shape
(no target column, no train/test split) that doesn't fit the
train-compare-explain pipeline below. See cluster_dataset() at the bottom
for a minimal, separate clustering path.
"""

from __future__ import annotations

import re
import threading
import time
import uuid
import warnings
from dataclasses import dataclass, field
from typing import Any

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LinearRegression, LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    f1_score,
    mean_absolute_error,
    precision_score,
    r2_score,
    recall_score,
    root_mean_squared_error,
)
from sklearn.model_selection import KFold, StratifiedKFold, cross_val_score, train_test_split
from sklearn.neighbors import KNeighborsClassifier, KNeighborsRegressor
from sklearn.preprocessing import LabelEncoder, OneHotEncoder, StandardScaler
from sklearn.svm import SVC, SVR
from sklearn.tree import DecisionTreeClassifier, DecisionTreeRegressor

from app.config import settings
from app.services.consensus import get_consensus_json
from app.services.trained_models import load_trained_model, save_trained_model

try:
    from catboost import CatBoostClassifier, CatBoostRegressor
    _HAS_CATBOOST = True
except (ImportError, OSError):
    _HAS_CATBOOST = False

# XGBoost/LightGBM are optional at import time so a missing/broken native
# build degrades to "fewer candidate models" rather than crashing AutoML
# entirely - scikit-learn's own models are always enough to produce a result.
try:
    from xgboost import XGBClassifier, XGBRegressor
    _HAS_XGBOOST = True
except ImportError:
    _HAS_XGBOOST = False

try:
    from lightgbm import LGBMClassifier, LGBMRegressor
    _HAS_LIGHTGBM = True
except ImportError:
    _HAS_LIGHTGBM = False

try:
    import shap
    _HAS_SHAP = True
except ImportError:
    _HAS_SHAP = False

try:
    import optuna
    optuna.logging.set_verbosity(optuna.logging.WARNING)  # its default per-trial logging is far too noisy for a server process
    _HAS_OPTUNA = True
except ImportError:
    _HAS_OPTUNA = False

# A numeric column with this few distinct values is almost always encoding
# categories (e.g. star ratings 1-5, a 0/1 flag) rather than a continuous
# quantity - classification fits it far better than regression.
MAX_NUMERIC_CLASSES_FOR_CLASSIFICATION = 15
DEFAULT_TEST_SIZE = 0.2
DEFAULT_CV_FOLDS = 5
RANDOM_STATE = 42
TOP_N_SHAP_FEATURES = 10

# A column where every value is unique is almost certainly an identifier
# (customer_id, transaction UUID, row number) rather than a real signal -
# including it as a feature either adds pure noise (a fresh dummy per row)
# or, worse, lets a model "memorize" via a leaked ordering. Only auto-
# excluded when non-numeric OR the name itself looks like an id, so a
# genuinely continuous numeric measurement that happens to be all-unique
# (e.g. a precise sensor reading) is not mistakenly dropped.
ID_LIKE_NAME_PATTERN = re.compile(r"(^id$|_id$|^uuid$|_uuid$|^guid$)", re.IGNORECASE)

# A feature this correlated with the target is far more likely to be a
# leak (derived from or a proxy for the target itself) than a genuinely
# strong, legitimate predictor - flagged as a warning, not auto-excluded,
# since the user's judgment about their own data matters here.
LEAKAGE_CORRELATION_THRESHOLD = 0.95

# Ratio of majority-to-minority class count above which a classification
# target is considered imbalanced enough to warrant class_weight="balanced"
# and a warning - below this, plain accuracy is a fair metric on its own.
CLASS_IMBALANCE_RATIO_THRESHOLD = 3.0

# Trained models are kept in memory only (same single-process trade-off
# already made for services/cache.py - see that file's docstring) so a
# server restart clears them and retraining is needed. TTL keeps memory
# bounded if predict() is never called to clean things up itself.
MODEL_REGISTRY_TTL_SECONDS = 3600

# Hyperparameter tuning (opt-in - see train_and_compare's tune_hyperparameters
# param): kept deliberately small (few trials, fewer CV folds than the
# final comparison) since this runs inside a single synchronous HTTP
# request - a large search would make AutoML runs take minutes instead of
# seconds. This is a speed/quality trade-off the caller opts into, not a
# forced default.
DEFAULT_TUNING_TRIALS = 15
TUNING_CV_FOLDS = 3

# Overfitting: the model fits the training data far better than it
# generalizes to the held-out test set - a large train/test gap is the
# classic signature. Underfitting: the model can't even fit the training
# data well - a low training score on its own (regardless of the gap)
# means the model is too weak or the signal too complex for it, not that
# it's "generalizing well by not overfitting."
OVERFIT_GAP_THRESHOLD = 0.15
UNDERFIT_SCORE_THRESHOLD_CLASSIFICATION = 0.55  # accuracy - meaningfully better than a coin flip on binary
UNDERFIT_SCORE_THRESHOLD_REGRESSION = 0.3  # R^2 - meaningfully better than predicting the mean


@dataclass
class ModelResult:
    name: str
    cv_score_mean: float
    cv_score_std: float
    cv_metric: str
    test_metrics: dict[str, float]
    train_score: float | None = None
    fit_diagnosis: str | None = None  # "overfitting" | "underfitting" | "good_fit" | None (on failure)
    tuned_params: dict[str, Any] | None = None  # None = default hyperparameters were used, not tuned


@dataclass
class FeatureTransformer:
    """Everything needed to turn a NEW raw row into the exact same feature
    space the model was trained on - fitted once during training, then
    reused unchanged at prediction time. Keeping this as a plain object
    (rather than a black-box sklearn Pipeline) means the fitted pieces are
    individually inspectable and the feature name order is guaranteed to
    match what SHAP reports."""

    numeric_cols: list[str]
    categorical_cols: list[str]
    excluded_columns: list[str]
    numeric_imputer: Any | None
    scaler: Any | None
    categorical_imputer: Any | None
    encoder: Any | None
    target_encoder: Any | None  # LabelEncoder, only set for a non-numeric classification target

    def transform(self, df: pd.DataFrame) -> np.ndarray:
        working = df.drop(columns=[c for c in self.excluded_columns if c in df.columns], errors="ignore")
        pieces = []

        if self.numeric_cols:
            numeric_part = working.reindex(columns=self.numeric_cols)
            numeric_imputed = self.numeric_imputer.transform(numeric_part)
            pieces.append(self.scaler.transform(numeric_imputed))

        if self.categorical_cols:
            cat_part = working.reindex(columns=self.categorical_cols).astype(str)
            cat_imputed = self.categorical_imputer.transform(cat_part)
            pieces.append(self.encoder.transform(cat_imputed))

        if not pieces:
            raise ValueError("No usable feature columns found in the input to predict on.")

        return np.hstack(pieces)

    def decode_target(self, encoded_predictions: np.ndarray) -> list:
        if self.target_encoder is not None:
            return self.target_encoder.inverse_transform(encoded_predictions).tolist()
        return list(encoded_predictions)


@dataclass
class AutoMLResult:
    problem_type: str  # "classification" | "regression"
    target_column: str
    feature_columns: list[str]
    n_rows_used: int
    n_rows_dropped: int  # rows dropped for missing target
    models: list[ModelResult]
    best_model_name: str
    primary_metric: str
    shap_importances: list[dict[str, Any]] = field(default_factory=list)
    shap_unavailable_reason: str | None = None
    warnings: list[str] = field(default_factory=list)
    excluded_id_columns: list[str] = field(default_factory=list)
    class_imbalance: dict[str, Any] | None = None
    model_id: str | None = None


def detect_problem_type(target: pd.Series) -> str:
    """Rule-based, free, instant - no LLM call, same "no token cost for
    something code can determine exactly" philosophy as Domain Gate and
    Evidence Gate elsewhere in this codebase.

    - Non-numeric (object/category/bool) target -> classification, always.
    - Numeric target with few distinct values -> classification (it's
      almost certainly encoding categories, e.g. a 1-5 rating or a 0/1 flag).
    - Numeric target with many distinct values -> regression.
    """
    non_null = target.dropna()
    if non_null.empty:
        raise ValueError("Target column has no non-null values to learn from.")

    if not pd.api.types.is_numeric_dtype(non_null):
        return "classification"

    if non_null.nunique() <= MAX_NUMERIC_CLASSES_FOR_CLASSIFICATION:
        return "classification"

    return "regression"


def _detect_id_like_columns(X_raw: pd.DataFrame) -> list[str]:
    """Free, instant, no LLM call - same philosophy as Domain Gate/Evidence
    Gate elsewhere in this codebase. A column is treated as an identifier
    (and excluded from features) only when it's unique per row AND either
    non-numeric or its name looks like an id - a purely-numeric, all-
    unique column with an ordinary name (e.g. a precise price or sensor
    reading) is left alone, since uniqueness alone isn't enough evidence."""
    n = len(X_raw)
    if n == 0:
        return []

    excluded = []
    for col in X_raw.columns:
        if X_raw[col].nunique(dropna=True) != n:
            continue
        is_numeric = pd.api.types.is_numeric_dtype(X_raw[col])
        looks_like_id = bool(ID_LIKE_NAME_PATTERN.search(str(col)))
        if not is_numeric or looks_like_id:
            excluded.append(col)
    return excluded


def _detect_leakage_warnings(numeric_cols: list[str], X_raw: pd.DataFrame, y_numeric: pd.Series) -> list[str]:
    """Free, instant correlation check between each numeric feature and
    the (numeric-encoded) target - flagged as a warning rather than
    auto-excluded, since a very strong legitimate predictor looks
    identical to a leak from a pure-correlation standpoint and the
    user's own judgment about their data matters here."""
    warnings_found = []
    for col in numeric_cols:
        try:
            corr = X_raw[col].corr(y_numeric)
        except Exception:
            continue
        if corr is not None and abs(corr) >= LEAKAGE_CORRELATION_THRESHOLD:
            warnings_found.append(
                f"'{col}' is {abs(corr):.2f} correlated with the target - this may be a data leak "
                "(a feature derived from or that duplicates the target) rather than a genuine predictor. "
                "Worth double-checking before trusting this model."
            )
    return warnings_found


def _build_feature_matrix(
    df: pd.DataFrame, target_column: str, problem_type: str
) -> tuple[np.ndarray, pd.Series, list[str], FeatureTransformer, list[str], list[str], dict[str, Any] | None]:
    """Drops rows with a missing target (can't learn from an unlabeled
    example), excludes ID-like columns, imputes missing feature values
    (median for numeric, most frequent for categorical), one-hot encodes
    categorical features, and scales numeric features - a plain,
    transparent pipeline rather than a black-box sklearn Pipeline object,
    so the feature names line up exactly with what SHAP reports later and
    the fitted pieces can be reused as-is for prediction on new rows.

    Returns (X, y, feature_names, transformer, excluded_id_columns,
    leakage_warnings, class_imbalance)."""
    working = df.dropna(subset=[target_column]).copy()
    y = working[target_column]
    X_raw = working.drop(columns=[target_column])

    excluded_id_columns = _detect_id_like_columns(X_raw)
    X_raw = X_raw.drop(columns=excluded_id_columns)

    numeric_cols = [c for c in X_raw.columns if pd.api.types.is_numeric_dtype(X_raw[c])]
    categorical_cols = [c for c in X_raw.columns if c not in numeric_cols]

    # Leakage check needs a numeric target - label-encode a non-numeric
    # classification target purely for this correlation check (not used
    # for training itself).
    y_numeric = y if pd.api.types.is_numeric_dtype(y) else pd.Series(LabelEncoder().fit_transform(y), index=y.index)
    leakage_warnings = _detect_leakage_warnings(numeric_cols, X_raw, y_numeric)

    class_imbalance = None
    target_encoder = None
    if problem_type == "classification":
        if not pd.api.types.is_numeric_dtype(y):
            target_encoder = LabelEncoder()
            y = pd.Series(target_encoder.fit_transform(y), index=y.index)
        counts = y.value_counts()
        if len(counts) >= 2:
            ratio = counts.max() / counts.min()
            if ratio >= CLASS_IMBALANCE_RATIO_THRESHOLD:
                class_imbalance = {
                    "detected": True,
                    "ratio": round(float(ratio), 2),
                    "class_counts": {str(k): int(v) for k, v in counts.items()},
                }

    pieces = []
    feature_names: list[str] = []
    numeric_imputer = scaler = categorical_imputer = encoder = None

    if numeric_cols:
        numeric_imputer = SimpleImputer(strategy="median")
        numeric_imputed = numeric_imputer.fit_transform(X_raw[numeric_cols])
        scaler = StandardScaler()
        pieces.append(scaler.fit_transform(numeric_imputed))
        feature_names.extend(numeric_cols)

    if categorical_cols:
        categorical_imputer = SimpleImputer(strategy="most_frequent")
        cat_imputed = categorical_imputer.fit_transform(X_raw[categorical_cols].astype(str))
        encoder = OneHotEncoder(handle_unknown="ignore", sparse_output=False, max_categories=20)
        pieces.append(encoder.fit_transform(cat_imputed))
        feature_names.extend(encoder.get_feature_names_out(categorical_cols).tolist())

    if not pieces:
        raise ValueError("No usable feature columns remain after removing the target and any ID-like columns.")

    X = np.hstack(pieces)
    transformer = FeatureTransformer(
        numeric_cols=numeric_cols,
        categorical_cols=categorical_cols,
        excluded_columns=excluded_id_columns + [target_column],
        numeric_imputer=numeric_imputer,
        scaler=scaler,
        categorical_imputer=categorical_imputer,
        encoder=encoder,
        target_encoder=target_encoder,
    )
    return X, y, feature_names, transformer, excluded_id_columns, leakage_warnings, class_imbalance


def _candidate_model_names(problem_type: str) -> list[str]:
    if problem_type == "classification":
        names = [
            "Logistic Regression",
            "Decision Tree",
            "Random Forest",
            "Support Vector Machine",
            "K-Nearest Neighbors",
        ]
    else:
        names = [
            "Linear Regression",
            "Decision Tree",
            "Random Forest",
            "Support Vector Machine",
            "K-Nearest Neighbors",
        ]
    if _HAS_CATBOOST:
        names.append("CatBoost")
    if _HAS_XGBOOST:
        names.append("XGBoost")
    if _HAS_LIGHTGBM:
        names.append("LightGBM")
    return names


def _build_model(
    name: str,
    problem_type: str,
    y_train: pd.Series | None = None,
    imbalanced: bool = False,
    extra_params: dict[str, Any] | None = None,
) -> Any:
    """Constructs one model instance by name. Shared by _candidate_models()
    (default hyperparameters) and _tune_hyperparameters() (Optuna-searched
    ones) so class_weight/scale_pos_weight imbalance handling only lives
    in one place - extra_params always wins over the defaults below via
    dict.update(), never the reverse, so a tuned value is never silently
    discarded."""
    extra_params = extra_params or {}
    class_weight = "balanced" if imbalanced else None

    if problem_type == "classification":
        if name == "Logistic Regression":
            params = {"max_iter": 1000, "random_state": RANDOM_STATE, "class_weight": class_weight}
            params.update(extra_params)
            return LogisticRegression(**params)
        if name == "Random Forest":
            params = {"n_estimators": 200, "random_state": RANDOM_STATE, "class_weight": class_weight}
            params.update(extra_params)
            return RandomForestClassifier(**params)
        if name == "Decision Tree":
            params = {"random_state": RANDOM_STATE, "class_weight": class_weight}
            params.update(extra_params)
            return DecisionTreeClassifier(**params)
        if name == "Support Vector Machine":
            params = {
                "C": 1.0,
                "kernel": "rbf",
                "probability": True,
                "random_state": RANDOM_STATE,
                "class_weight": class_weight,
            }
            params.update(extra_params)
            return SVC(**params)
        if name == "K-Nearest Neighbors":
            return KNeighborsClassifier(**extra_params)
        if name == "CatBoost":
            if not _HAS_CATBOOST:
                raise ValueError("CatBoost is not installed in this environment.")
            params: dict[str, Any] = {
                "iterations": 200,
                "random_seed": RANDOM_STATE,
                "verbose": False,
                "allow_writing_files": False,
            }
            if imbalanced:
                params["auto_class_weights"] = "Balanced"
            params.update(extra_params)
            return CatBoostClassifier(**params)
        if name == "XGBoost":
            # XGBoost has no class_weight param - scale_pos_weight is its
            # equivalent, but only applies to strictly BINARY classification.
            # Multiclass imbalance is still flagged in the result's warnings,
            # just not auto-corrected for this particular model.
            params: dict[str, Any] = {"n_estimators": 200, "eval_metric": "logloss", "random_state": RANDOM_STATE, "verbosity": 0}
            if imbalanced and y_train is not None and y_train.nunique() == 2:
                counts = y_train.value_counts()
                params["scale_pos_weight"] = float(counts.max() / counts.min())
            params.update(extra_params)
            return XGBClassifier(**params)
        if name == "LightGBM":
            params = {"n_estimators": 200, "random_state": RANDOM_STATE, "verbose": -1, "class_weight": class_weight}
            params.update(extra_params)
            return LGBMClassifier(**params)
    else:
        if name == "Linear Regression":
            return LinearRegression(**extra_params)
        if name == "Random Forest":
            params = {"n_estimators": 200, "random_state": RANDOM_STATE}
            params.update(extra_params)
            return RandomForestRegressor(**params)
        if name == "Decision Tree":
            params = {"random_state": RANDOM_STATE}
            params.update(extra_params)
            return DecisionTreeRegressor(**params)
        if name == "Support Vector Machine":
            return SVR(**extra_params)
        if name == "K-Nearest Neighbors":
            return KNeighborsRegressor(**extra_params)
        if name == "CatBoost":
            if not _HAS_CATBOOST:
                raise ValueError("CatBoost is not installed in this environment.")
            params: dict[str, Any] = {
                "iterations": 200,
                "random_seed": RANDOM_STATE,
                "verbose": False,
                "allow_writing_files": False,
            }
            params.update(extra_params)
            return CatBoostRegressor(**params)
        if name == "XGBoost":
            params = {"n_estimators": 200, "random_state": RANDOM_STATE, "verbosity": 0}
            params.update(extra_params)
            return XGBRegressor(**params)
        if name == "LightGBM":
            params = {"n_estimators": 200, "random_state": RANDOM_STATE, "verbose": -1}
            params.update(extra_params)
            return LGBMRegressor(**params)

    raise ValueError(f"Unknown model '{name}' for problem_type '{problem_type}'")


def _candidate_models(problem_type: str, y_train: pd.Series | None = None, imbalanced: bool = False) -> dict[str, Any]:
    return {
        name: _build_model(name, problem_type, y_train, imbalanced)
        for name in _candidate_model_names(problem_type)
    }


def _suggest_hyperparams(trial: Any, name: str, max_neighbors: int = 25) -> dict[str, Any]:
    """Small, sensible search space per model type - not exhaustive, just
    enough to meaningfully beat the fixed defaults without turning a
    15-trial search into an all-day sweep. Linear Regression has nothing
    worth tuning (no regularization strength, no depth, no learning
    rate), so it's deliberately absent - _tune_hyperparameters() returns
    {} for it immediately without ever calling this."""
    if name == "Logistic Regression":
        return {"C": trial.suggest_float("C", 1e-3, 1e2, log=True)}
    if name == "Random Forest":
        return {
            "n_estimators": trial.suggest_int("n_estimators", 50, 300),
            "max_depth": trial.suggest_int("max_depth", 3, 20),
            "min_samples_split": trial.suggest_int("min_samples_split", 2, 10),
        }
    if name == "XGBoost":
        return {
            "n_estimators": trial.suggest_int("n_estimators", 50, 300),
            "max_depth": trial.suggest_int("max_depth", 2, 10),
            "learning_rate": trial.suggest_float("learning_rate", 0.01, 0.3, log=True),
        }
    if name == "LightGBM":
        return {
            "n_estimators": trial.suggest_int("n_estimators", 50, 300),
            "max_depth": trial.suggest_int("max_depth", 2, 10),
            "learning_rate": trial.suggest_float("learning_rate", 0.01, 0.3, log=True),
            "num_leaves": trial.suggest_int("num_leaves", 15, 100),
        }
    if name == "Decision Tree":
        return {
            "max_depth": trial.suggest_int("max_depth", 2, 20),
            "min_samples_split": trial.suggest_int("min_samples_split", 2, 10),
        }
    if name == "Support Vector Machine":
        return {
            "C": trial.suggest_float("C", 1e-3, 1e2, log=True),
            "gamma": trial.suggest_categorical("gamma", ["scale", "auto"]),
        }
    if name == "K-Nearest Neighbors":
        return {
            "n_neighbors": trial.suggest_int("n_neighbors", 1, max_neighbors),
            "weights": trial.suggest_categorical("weights", ["uniform", "distance"]),
            "p": trial.suggest_int("p", 1, 2),
        }
    if name == "CatBoost":
        return {
            "iterations": trial.suggest_int("iterations", 100, 300),
            "depth": trial.suggest_int("depth", 3, 10),
            "learning_rate": trial.suggest_float("learning_rate", 0.02, 0.3, log=True),
        }
    return {}


def _tune_hyperparameters(
    name: str,
    problem_type: str,
    X_train: np.ndarray,
    y_train: pd.Series,
    cv_metric: str,
    splitter: Any,
    n_trials: int = DEFAULT_TUNING_TRIALS,
) -> dict[str, Any]:
    """Small, fast Optuna search scored by the SAME cross-validation
    metric the final comparison reports, so a tuned model's number is
    genuinely optimized for what gets shown - not a different objective
    computed some other way. Returns {} immediately (no Optuna call at
    all) for model types with nothing meaningful to search, or if optuna
    isn't installed - tuning is a bonus on top of a working default, not
    a hard requirement for AutoML to function."""
    tunable_models = {
        "Logistic Regression",
        "Random Forest",
        "XGBoost",
        "LightGBM",
        "Decision Tree",
        "Support Vector Machine",
        "K-Nearest Neighbors",
        "CatBoost",
    }
    if not _HAS_OPTUNA or name not in tunable_models:
        return {}

    def objective(trial: Any) -> float:
        params = _suggest_hyperparams(trial, name, max_neighbors=max(1, min(25, len(X_train) // 2)))
        model = _build_model(name, problem_type, y_train, imbalanced=False, extra_params=params)
        scores = cross_val_score(model, X_train, y_train, cv=splitter, scoring=cv_metric)
        return float(scores.mean())

    study = optuna.create_study(direction="maximize", sampler=optuna.samplers.TPESampler(seed=RANDOM_STATE))
    study.optimize(objective, n_trials=n_trials, show_progress_bar=False)
    return study.best_params


def _diagnose_fit(train_score: float, test_score: float, problem_type: str) -> str:
    """A low training score means the model is too weak to even fit what
    it was trained on - underfitting, regardless of how small the train/
    test gap is (checked FIRST, since a weak model's gap is often small
    too, which could otherwise look like "good fit" by gap alone). A
    large train/test gap on top of a training score that's actually fine
    is the classic overfitting signature - memorizing training data
    without generalizing."""
    underfit_threshold = (
        UNDERFIT_SCORE_THRESHOLD_CLASSIFICATION if problem_type == "classification" else UNDERFIT_SCORE_THRESHOLD_REGRESSION
    )
    if train_score < underfit_threshold:
        return "underfitting"
    if (train_score - test_score) > OVERFIT_GAP_THRESHOLD:
        return "overfitting"
    return "good_fit"


def _classification_metrics(y_true, y_pred) -> dict[str, float]:
    average = "binary" if len(set(y_true)) == 2 else "macro"
    return {
        "accuracy": round(float(accuracy_score(y_true, y_pred)), 4),
        "precision": round(float(precision_score(y_true, y_pred, average=average, zero_division=0)), 4),
        "recall": round(float(recall_score(y_true, y_pred, average=average, zero_division=0)), 4),
        "f1": round(float(f1_score(y_true, y_pred, average=average, zero_division=0)), 4),
    }


def _regression_metrics(y_true, y_pred) -> dict[str, float]:
    return {
        "r2": round(float(r2_score(y_true, y_pred)), 4),
        "rmse": round(float(root_mean_squared_error(y_true, y_pred)), 4),
        "mae": round(float(mean_absolute_error(y_true, y_pred)), 4),
    }


def train_and_compare(
    df: pd.DataFrame,
    target_column: str,
    problem_type: str | None = None,
    cv_folds: int = DEFAULT_CV_FOLDS,
    test_size: float = DEFAULT_TEST_SIZE,
    tune_hyperparameters: bool = False,
) -> tuple[AutoMLResult, Any, np.ndarray, list[str], FeatureTransformer]:
    """Trains every candidate model for the detected/given problem type,
    cross-validates each on the training split, evaluates all of them on
    a held-out test split, and picks the best by the primary metric
    (accuracy for classification, R^2 for regression).

    tune_hyperparameters=True runs a small Optuna search per model first
    (see _tune_hyperparameters) - opt-in and off by default, since it
    trades meaningfully more time for a (hopefully) better result, and
    this all runs inside a single synchronous HTTP request.

    Returns (result, best_fitted_model, X_test, feature_names,
    transformer) - the fitted model and X_test let compute_shap_importance()
    explain the winner without retraining, and the transformer lets
    register_model()/predict_with_model() apply the exact same
    preprocessing to brand new rows later.
    """
    if target_column not in df.columns:
        raise ValueError(f"Target column '{target_column}' is not in this dataset.")

    n_before = len(df)
    resolved_problem_type = problem_type or detect_problem_type(df[target_column])
    if resolved_problem_type not in ("classification", "regression"):
        raise ValueError(f"Unsupported problem_type '{resolved_problem_type}' - use 'classification' or 'regression'.")

    X, y, feature_names, transformer, excluded_id_columns, leakage_warnings, class_imbalance = _build_feature_matrix(
        df, target_column, resolved_problem_type
    )
    n_after = len(y)

    if n_after < 20:
        raise ValueError(
            f"Only {n_after} usable rows after dropping missing targets - too few to train and "
            "evaluate a model reliably (need at least 20)."
        )

    stratify = y if resolved_problem_type == "classification" else None
    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=test_size, random_state=RANDOM_STATE, stratify=stratify
    )

    is_imbalanced = class_imbalance is not None
    cv_metric = "accuracy" if resolved_problem_type == "classification" else "r2"
    splitter = (
        StratifiedKFold(n_splits=min(cv_folds, y_train.value_counts().min()), shuffle=True, random_state=RANDOM_STATE)
        if resolved_problem_type == "classification"
        else KFold(n_splits=cv_folds, shuffle=True, random_state=RANDOM_STATE)
    )
    tuning_splitter = (
        StratifiedKFold(n_splits=min(TUNING_CV_FOLDS, y_train.value_counts().min()), shuffle=True, random_state=RANDOM_STATE)
        if resolved_problem_type == "classification"
        else KFold(n_splits=TUNING_CV_FOLDS, shuffle=True, random_state=RANDOM_STATE)
    )

    model_results: list[ModelResult] = []
    fitted_models: dict[str, Any] = {}

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # sklearn/xgboost convergence & deprecation noise, not actionable here
        for name in _candidate_model_names(resolved_problem_type):
            try:
                tuned_params = (
                    _tune_hyperparameters(name, resolved_problem_type, X_train, y_train, cv_metric, tuning_splitter)
                    if tune_hyperparameters
                    else {}
                )
                model = _build_model(name, resolved_problem_type, y_train, is_imbalanced, extra_params=tuned_params)

                cv_scores = cross_val_score(model, X_train, y_train, cv=splitter, scoring=cv_metric)
                model.fit(X_train, y_train)
                y_pred_test = model.predict(X_test)
                y_pred_train = model.predict(X_train)

                test_metrics = (
                    _classification_metrics(y_test, y_pred_test)
                    if resolved_problem_type == "classification"
                    else _regression_metrics(y_test, y_pred_test)
                )
                train_score = (
                    accuracy_score(y_train, y_pred_train)
                    if resolved_problem_type == "classification"
                    else r2_score(y_train, y_pred_train)
                )
                test_score = test_metrics["accuracy"] if resolved_problem_type == "classification" else test_metrics["r2"]
                fit_diagnosis = _diagnose_fit(float(train_score), float(test_score), resolved_problem_type)

                model_results.append(
                    ModelResult(
                        name=name,
                        cv_score_mean=round(float(cv_scores.mean()), 4),
                        cv_score_std=round(float(cv_scores.std()), 4),
                        cv_metric=cv_metric,
                        test_metrics=test_metrics,
                        train_score=round(float(train_score), 4),
                        fit_diagnosis=fit_diagnosis,
                        tuned_params=tuned_params or None,
                    )
                )
                fitted_models[name] = model
            except Exception as e:
                # One model failing (e.g. a solver convergence edge case)
                # shouldn't take down the whole comparison - just exclude
                # it and keep going with whatever did train successfully.
                model_results.append(
                    ModelResult(name=name, cv_score_mean=float("nan"), cv_score_std=float("nan"), cv_metric=cv_metric, test_metrics={"error": str(e)})
                )

    successful = [m for m in model_results if not np.isnan(m.cv_score_mean)]
    if not successful:
        raise RuntimeError("Every candidate model failed to train on this dataset.")

    best = max(successful, key=lambda m: m.cv_score_mean)

    result_warnings = list(leakage_warnings)
    if excluded_id_columns:
        result_warnings.append(
            f"Excluded {len(excluded_id_columns)} likely ID column(s) from training: {', '.join(excluded_id_columns)}."
        )
    if is_imbalanced:
        result_warnings.append(
            f"The target is imbalanced (largest class is {class_imbalance['ratio']}x the smallest) - "
            "models that support class balancing were configured to compensate, but accuracy alone can "
            "still be misleading here; check precision/recall per class."
        )
    if best.fit_diagnosis == "overfitting":
        best_test_score = best.test_metrics["accuracy"] if resolved_problem_type == "classification" else best.test_metrics["r2"]
        result_warnings.append(
            f"{best.name} (the best model) shows signs of overfitting - it scores {best.train_score} on "
            f"training data but only {best_test_score} on the held-out test set. Consider simplifying the "
            "model, gathering more data, or reviewing features for leakage."
        )
    elif best.fit_diagnosis == "underfitting":
        result_warnings.append(
            f"{best.name} (the best model) shows signs of underfitting - it scores only {best.train_score} "
            "even on the data it was trained on. The features available may not be enough to predict this "
            "target well, or a more expressive model / more feature engineering may help."
        )

    result = AutoMLResult(
        problem_type=resolved_problem_type,
        target_column=target_column,
        feature_columns=feature_names,
        n_rows_used=n_after,
        n_rows_dropped=n_before - n_after,
        models=model_results,
        best_model_name=best.name,
        primary_metric=cv_metric,
        warnings=result_warnings,
        excluded_id_columns=excluded_id_columns,
        class_imbalance=class_imbalance,
    )

    return result, fitted_models[best.name], X_test, feature_names, transformer


def compute_shap_importance(model: Any, X_test: np.ndarray, feature_names: list[str], max_features: int = TOP_N_SHAP_FEATURES) -> tuple[list[dict[str, Any]], str | None]:
    """Real SHAP values on the actual winning model - not a proxy like
    sklearn's built-in .feature_importances_, which only exists for
    tree models and doesn't account for feature interactions the way
    SHAP does. Falls back gracefully (empty list + a reason string,
    never an exception) if SHAP isn't installed or the model type isn't
    one SHAP's fast explainers support - explainability is a bonus on
    top of a working result, not a hard requirement for one."""
    if not _HAS_SHAP:
        return [], "SHAP is not installed in this environment."

    try:
        sample = X_test if len(X_test) <= 200 else X_test[np.random.default_rng(RANDOM_STATE).choice(len(X_test), 200, replace=False)]

        model_type = type(model).__name__
        if any(name in model_type for name in ("RandomForest", "DecisionTree", "XGB", "LGBM", "CatBoost")):
            explainer = shap.TreeExplainer(model)
            shap_values = explainer.shap_values(sample)
        elif isinstance(model, (LogisticRegression, LinearRegression)):
            explainer = shap.LinearExplainer(model, sample)
            shap_values = explainer.shap_values(sample)
        else:
            return [], f"SHAP global feature importance is not supported for {model_type}."

        # SHAP's return shape varies by version and problem type:
        # - list of arrays (one per class, older SHAP / some multiclass cases)
        # - 3D ndarray (n_samples, n_features, n_classes) - newer SHAP's
        #   TreeExplainer output for classifiers
        # - 2D ndarray (n_samples, n_features) - regression, or binary
        #   classification already reduced to one class
        # All three are normalized down to one (n_features,) importance
        # vector by averaging absolute magnitude across classes, then
        # across samples.
        if isinstance(shap_values, list):
            abs_values = np.mean([np.abs(v) for v in shap_values], axis=0)
        elif shap_values.ndim == 3:
            abs_values = np.abs(shap_values).mean(axis=2)
        else:
            abs_values = np.abs(shap_values)

        mean_abs_importance = abs_values.mean(axis=0)
        ranked = sorted(zip(feature_names, mean_abs_importance), key=lambda pair: pair[1], reverse=True)

        return (
            [{"feature": name, "importance": round(float(value), 6)} for name, value in ranked[:max_features]],
            None,
        )
    except Exception as e:
        return [], f"SHAP computation failed for this model type: {e}"


_model_registry_lock = threading.Lock()
# model_id -> {model, transformer, feature_names, problem_type, target_column,
#              user_id, dataset_id, expires_at}
_model_registry: dict[str, dict[str, Any]] = {}


def _evict_expired_models_locked() -> None:
    """Caller must already hold _model_registry_lock. Same TTL-eviction
    pattern as services/cache.py, so a predict() that's never called still
    doesn't leak memory forever."""
    now = time.time()
    expired = [model_id for model_id, entry in _model_registry.items() if entry["expires_at"] < now]
    for model_id in expired:
        del _model_registry[model_id]


def explain_single_prediction(
    model: Any,
    X_row: np.ndarray,
    feature_names: list[str],
    background_sample: np.ndarray | None,
    max_features: int = TOP_N_SHAP_FEATURES,
) -> tuple[list[dict[str, Any]], str | None]:
    """Real, per-instance SHAP values for ONE specific prediction - not
    global importance ("age matters most overall") but this exact row's
    breakdown ("age pushed THIS prediction up by 0.12, income pushed it
    down by 0.05"). SIGN is kept here (unlike compute_shap_importance's
    abs()), since "why did the model predict this" genuinely depends on
    direction, not just magnitude. Falls back gracefully (empty list +
    reason), same philosophy as compute_shap_importance."""
    if not _HAS_SHAP:
        return [], "SHAP is not installed in this environment."

    try:
        model_type = type(model).__name__
        row_2d = X_row.reshape(1, -1)

        if any(name in model_type for name in ("RandomForest", "DecisionTree", "XGB", "LGBM", "CatBoost")):
            explainer = shap.TreeExplainer(model)
            shap_values = explainer.shap_values(row_2d)
        elif isinstance(model, (LogisticRegression, LinearRegression)):
            if background_sample is None or len(background_sample) == 0:
                return [], "No background data available to explain this linear model's prediction."
            explainer = shap.LinearExplainer(model, background_sample)
            shap_values = explainer.shap_values(row_2d)
        else:
            return [], f"SHAP prediction explanations are not supported for {model_type}."

        # Same shape variation as compute_shap_importance (list / 3D / 2D)
        # - for multi-class, explain the class the model actually predicted
        # (highest probability), since that's the prediction being shown.
        class_index = 0
        if hasattr(model, "predict_proba"):
            probs = model.predict_proba(row_2d)[0]
            class_index = int(np.argmax(probs))

        if isinstance(shap_values, list):
            row_values = shap_values[class_index][0]
        elif shap_values.ndim == 3:
            row_values = shap_values[0, :, class_index]
        else:
            row_values = shap_values[0]

        ranked = sorted(zip(feature_names, row_values), key=lambda pair: abs(pair[1]), reverse=True)
        return (
            [{"feature": name, "impact": round(float(value), 6)} for name, value in ranked[:max_features]],
            None,
        )
    except Exception as e:
        return [], f"SHAP computation failed for this prediction: {e}"


def register_model(
    model: Any,
    transformer: FeatureTransformer,
    feature_names: list[str],
    problem_type: str,
    target_column: str,
    user_id: str,
    dataset_id: str,
    background_sample: np.ndarray | None = None,
    ttl_seconds: int = MODEL_REGISTRY_TTL_SECONDS,
) -> str:
    """Persists a freshly-trained model + its exact preprocessing so
    predict_with_model() can use it later on new rows, without retraining.
    Keep the memory cache for repeated requests. On Vercel, also save a signed
    copy in private storage so predictions can run on a different instance.

    background_sample (a small slice of the held-out test set, already
    transformed) is stored purely so explain_single_prediction() can use
    shap.LinearExplainer() for non-tree models later - TreeExplainer
    doesn't need it, but LinearExplainer does, and re-deriving it from the
    original dataframe at predict time would mean keeping that around too.
    """
    model_id = str(uuid.uuid4())
    entry = {
        "model": model,
        "transformer": transformer,
        "feature_names": feature_names,
        "problem_type": problem_type,
        "target_column": target_column,
        "user_id": user_id,
        "dataset_id": dataset_id,
        "background_sample": background_sample,
        "expires_at": time.time() + ttl_seconds,
    }
    if settings.vercel:
        save_trained_model(model_id, entry)
    with _model_registry_lock:
        _evict_expired_models_locked()
        _model_registry[model_id] = entry
    return model_id


def _get_owned_model(model_id: str, user_id: str) -> dict[str, Any] | None:
    """Returns the registry entry only if it exists, hasn't expired, AND
    belongs to this user - None in every other case (expired, unknown id,
    or someone else's model), so a caller can turn None into a clean 404
    without ever revealing whether a model_id exists for a different user."""
    with _model_registry_lock:
        _evict_expired_models_locked()
        entry = _model_registry.get(model_id)
        if entry is not None:
            return entry if entry["user_id"] == user_id else None
    if not settings.vercel:
        return None
    entry = load_trained_model(model_id, user_id)
    if entry is not None:
        with _model_registry_lock:
            _model_registry[model_id] = entry
    return entry


def predict_with_model(model_id: str, user_id: str, rows: list[dict], explain: bool = False) -> dict:
    """Applies the EXACT preprocessing fitted during training (same
    imputer medians, same scaler mean/std, same one-hot categories) to
    brand new rows, then predicts with the model that was actually chosen
    as best - this is what makes AutoML a usable model rather than a
    one-time report.

    explain=True adds a per-row "explanations" list (real, signed SHAP
    values for that specific row) alongside the predictions - off by
    default since it's extra computation not every caller needs (e.g. a
    large batch CSV prediction may want raw speed over per-row detail).
    """
    entry = _get_owned_model(model_id, user_id)
    if entry is None:
        raise ValueError(
            "This trained model wasn't found - it may have expired "
            f"(trained models are kept for {MODEL_REGISTRY_TTL_SECONDS // 60} minutes) "
            "or belongs to a different session. Re-run AutoML to train a new one."
        )

    if not rows:
        raise ValueError("At least one row is required to predict on.")

    input_df = pd.DataFrame(rows)
    transformer: FeatureTransformer = entry["transformer"]
    model = entry["model"]
    feature_names = entry["feature_names"]

    X = transformer.transform(input_df)
    raw_predictions = model.predict(X)
    predictions = transformer.decode_target(raw_predictions)

    response: dict[str, Any] = {"predictions": predictions, "model_id": model_id, "n_rows": len(rows)}

    if entry["problem_type"] == "classification" and hasattr(model, "predict_proba"):
        probabilities = model.predict_proba(X)
        classes = (
            transformer.target_encoder.classes_.tolist()
            if transformer.target_encoder is not None
            else [str(c) for c in model.classes_]
        )
        response["probabilities"] = [dict(zip(classes, row.tolist())) for row in probabilities]

    if explain:
        background_sample = entry.get("background_sample")
        explanations = []
        for i in range(len(rows)):
            row_explanation, reason = explain_single_prediction(model, X[i], feature_names, background_sample)
            explanations.append({"explanation": row_explanation, "unavailable_reason": reason})
        response["explanations"] = explanations

    return response


def explain_results(result: AutoMLResult) -> dict:
    """The 'Business Analyst layer' the roadmap explicitly calls for:
    plain-English insights, not '93% accuracy' - grounded ONLY in the
    exact numbers already computed above (same never-invent-a-number
    discipline every other specialist in this codebase follows), never
    re-estimating or guessing at a metric."""
    best = next(m for m in result.models if m.name == result.best_model_name)
    models_summary = "\n".join(
        f"- {m.name}: cross-validated {m.cv_metric} = {m.cv_score_mean} (+/- {m.cv_score_std}), "
        f"test set metrics = {m.test_metrics}"
        for m in result.models
        if not np.isnan(m.cv_score_mean)
    )
    shap_summary = (
        "Top features by SHAP importance: "
        + ", ".join(f"{f['feature']} ({f['importance']})" for f in result.shap_importances)
        if result.shap_importances
        else "SHAP feature importance was not available for this model."
    )
    warnings_block = (
        "\n\nDATA QUALITY NOTES (mention these plainly if relevant, don't ignore them):\n"
        + "\n".join(f"- {w}" for w in result.warnings)
        if result.warnings
        else ""
    )

    prompt = f"""You are a Business Analyst translating machine learning results for a
non-technical stakeholder. Use ONLY the exact numbers given below - never invent, round
differently, or estimate a number that isn't present here.

Problem type: {result.problem_type}
Target column: {result.target_column}
Rows used for training/evaluation: {result.n_rows_used} (dropped {result.n_rows_dropped} rows with a missing target)
Best model: {result.best_model_name}

MODEL COMPARISON:
{models_summary}

{shap_summary}
{warnings_block}

Write plain-English business insight, NOT a technical accuracy readout. For example,
instead of "93% accuracy", say something like "the model correctly identifies about 9
out of every 10 cases" - translate metrics into concrete, real-world terms tied to what
the target column actually represents. Explain what the top features mean for decision-
making, not just that they're "important".

Respond ONLY in this exact JSON format, no extra text:
{{
  "summary": "one paragraph translating the best model's performance into plain business terms using only exact numbers above",
  "key_metrics": ["plain-English restatement of a metric 1", "metric 2", "metric 3"],
  "recommendation": "one concrete next step (e.g. collect more of X, investigate Y feature further, deploy for Z use case)"
}}"""

    return get_consensus_json(prompt, temperature=1, max_tokens=2048)


def cluster_dataset(
    df: pd.DataFrame,
    feature_columns: list[str] | None = None,
    max_k: int = 8,
    algorithm: str = "kmeans",
    eps: float = 0.5,
    min_samples: int = 5,
) -> dict:
    """Cluster numeric rows with KMeans, DBSCAN, or agglomerative clustering.

    KMeans and agglomerative clustering choose k by silhouette score.
    DBSCAN uses eps/min_samples and reports noise separately; its score is
    computed only over non-noise rows when at least two clusters remain.
    """
    from sklearn.cluster import AgglomerativeClustering, DBSCAN, KMeans
    from sklearn.metrics import silhouette_score

    if algorithm not in {"kmeans", "dbscan", "hierarchical"}:
        raise ValueError("Unsupported clustering algorithm. Use kmeans, dbscan, or hierarchical.")
    if max_k < 2:
        raise ValueError("max_k must be at least 2.")
    if algorithm == "dbscan":
        if not np.isfinite(eps) or eps <= 0:
            raise ValueError("DBSCAN eps must be a positive number.")
        if min_samples < 1:
            raise ValueError("DBSCAN min_samples must be at least 1.")

    if feature_columns:
        missing_columns = [column for column in feature_columns if column not in df.columns]
        if missing_columns:
            raise ValueError(f"Unknown feature column(s): {', '.join(missing_columns)}.")
        non_numeric_columns = [
            column for column in feature_columns
            if not pd.api.types.is_numeric_dtype(df[column])
        ]
        if non_numeric_columns:
            raise ValueError(f"Clustering features must be numeric: {', '.join(non_numeric_columns)}.")
        numeric_df = df[feature_columns]
    else:
        numeric_df = df.select_dtypes(include="number")
    numeric_df = numeric_df.dropna()
    if numeric_df.shape[1] < 2:
        raise ValueError("Need at least 2 numeric columns with no missing values to cluster on.")
    if len(numeric_df) < 20:
        raise ValueError(f"Only {len(numeric_df)} usable rows - too few to cluster reliably (need at least 20).")

    X = StandardScaler().fit_transform(numeric_df)

    noise_count = 0
    silhouette: float | None = None
    if algorithm == "dbscan":
        labels = DBSCAN(eps=eps, min_samples=min_samples).fit_predict(X)
        noise_mask = labels == -1
        noise_count = int(noise_mask.sum())
        scored_labels = labels[~noise_mask]
        scored_rows = X[~noise_mask]
        unique_labels = np.unique(scored_labels)
        if 2 <= len(unique_labels) < len(scored_labels):
            silhouette = float(silhouette_score(scored_rows, scored_labels))
    else:
        best_score = -1.0
        best_labels: np.ndarray | None = None
        for k in range(2, min(max_k, len(numeric_df) - 1) + 1):
            if algorithm == "kmeans":
                candidate_labels = KMeans(n_clusters=k, random_state=RANDOM_STATE, n_init=10).fit_predict(X)
            else:
                candidate_labels = AgglomerativeClustering(n_clusters=k, linkage="ward").fit_predict(X)
            unique_labels = np.unique(candidate_labels)
            if not 2 <= len(unique_labels) < len(candidate_labels):
                continue
            try:
                candidate_score = float(silhouette_score(X, candidate_labels))
            except ValueError:
                continue
            if candidate_score > best_score:
                best_score = candidate_score
                best_labels = candidate_labels
        if best_labels is None:
            raise ValueError("Could not identify two distinct clusters in the selected features.")
        labels = best_labels
        silhouette = best_score

    cluster_sizes = pd.Series(labels).value_counts().sort_index()
    cluster_profiles = numeric_df.assign(_cluster=labels).groupby("_cluster").mean().round(3)

    return {
        "algorithm": algorithm,
        "n_clusters": len(set(labels) - {-1}),
        "noise_count": noise_count,
        "silhouette_score": round(silhouette, 4) if silhouette is not None else None,
        "cluster_sizes": cluster_sizes.to_dict(),
        "cluster_profiles": cluster_profiles.to_dict(orient="index"),
        "feature_columns": list(numeric_df.columns),
    }


MAX_ANOMALIES_RETURNED = 100


def detect_anomalies(df: pd.DataFrame, feature_columns: list[str] | None = None, contamination: float = 0.05) -> dict:
    """Flags unusual/outlier rows using IsolationForest - a natural sibling
    to cluster_dataset() above: same shape (no target column, no train/
    test split), but instead of grouping similar rows together, this finds
    the rows that DON'T fit any group well.

    contamination is IsolationForest's own parameter for the expected
    proportion of anomalies (default 5%) - a prior the algorithm uses to
    decide where to draw the line, not a hard guarantee on the count
    returned.
    """
    from sklearn.ensemble import IsolationForest

    numeric_df = df[feature_columns] if feature_columns else df.select_dtypes(include="number")
    numeric_df = numeric_df.dropna()
    if numeric_df.shape[1] < 1:
        raise ValueError("Need at least 1 numeric column with no missing values to detect anomalies on.")
    if len(numeric_df) < 20:
        raise ValueError(f"Only {len(numeric_df)} usable rows - too few to detect anomalies reliably (need at least 20).")
    if not 0 < contamination < 0.5:
        raise ValueError("contamination must be between 0 and 0.5.")

    X = StandardScaler().fit_transform(numeric_df)

    model = IsolationForest(contamination=contamination, random_state=RANDOM_STATE, n_estimators=200)
    labels = model.fit_predict(X)  # -1 = anomaly, 1 = normal
    scores = model.decision_function(X)  # lower (more negative) = more anomalous

    anomaly_mask = labels == -1

    anomalies = []
    for idx, score in zip(numeric_df.index[anomaly_mask], scores[anomaly_mask]):
        anomalies.append(
            {
                "row_index": int(idx),
                "anomaly_score": round(float(score), 4),
                "values": {k: round(float(v), 4) for k, v in numeric_df.loc[idx].to_dict().items()},
            }
        )
    anomalies.sort(key=lambda a: a["anomaly_score"])  # most anomalous (most negative) first

    n_anomalies = int(anomaly_mask.sum())
    return {
        "n_rows_analyzed": len(numeric_df),
        "n_anomalies": n_anomalies,
        "anomaly_rate": round(n_anomalies / len(numeric_df), 4),
        "feature_columns": list(numeric_df.columns),
        "anomalies": anomalies[:MAX_ANOMALIES_RETURNED],
        "anomalies_truncated": n_anomalies > MAX_ANOMALIES_RETURNED,
    }
