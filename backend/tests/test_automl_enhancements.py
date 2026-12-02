from unittest.mock import MagicMock

import numpy as np
import pandas as pd
import pytest
from sklearn.datasets import make_classification, make_regression

from app.services import automl, trained_models


def _classification_df(n_samples=200, n_features=5, random_state=0):
    X, y = make_classification(
        n_samples=n_samples, n_features=n_features, n_informative=3, n_redundant=0, random_state=random_state
    )
    df = pd.DataFrame(X, columns=[f"feature_{i}" for i in range(n_features)])
    df["target"] = y
    return df, "target"


def _regression_df(n_samples=200, n_features=5, random_state=0):
    X, y = make_regression(n_samples=n_samples, n_features=n_features, noise=5.0, random_state=random_state)
    df = pd.DataFrame(X, columns=[f"feature_{i}" for i in range(n_features)])
    df["target"] = y
    return df, "target"


# --- ID-like column exclusion ------------------------------------------

def test_id_like_string_column_is_excluded_from_training():
    df, target_col = _classification_df(n_samples=100)
    df["customer_id"] = [f"cust-{i}" for i in range(100)]  # unique per row, id-like name

    result, _, _, feature_names, _ = automl.train_and_compare(df, target_col)

    assert "customer_id" in result.excluded_id_columns
    assert not any("customer_id" in f for f in feature_names)


def test_unique_numeric_column_without_id_like_name_is_kept():
    # A genuinely continuous, all-unique numeric feature should NOT be
    # treated as an id just because it happens to be unique - only
    # non-numeric or id-named unique columns are excluded.
    rng = np.random.default_rng(0)
    df, target_col = _classification_df(n_samples=100)
    df["precise_measurement"] = rng.normal(size=100)  # all-unique floats, ordinary name

    result, _, _, feature_names, _ = automl.train_and_compare(df, target_col)

    assert "precise_measurement" not in result.excluded_id_columns
    assert "precise_measurement" in feature_names


def test_sequential_integer_id_column_is_excluded():
    df, target_col = _classification_df(n_samples=100)
    df["row_id"] = range(100)  # unique, id-like name, numeric

    result, _, _, _, _ = automl.train_and_compare(df, target_col)

    assert "row_id" in result.excluded_id_columns


# --- Leakage warnings -----------------------------------------------------

def test_feature_perfectly_correlated_with_target_triggers_leakage_warning():
    rng = np.random.default_rng(0)
    y = rng.integers(0, 2, size=100)
    df = pd.DataFrame({
        "leaky_feature": y.astype(float) + rng.normal(0, 0.001, size=100),  # near-perfect proxy for y
        "normal_feature": rng.normal(size=100),
        "target": y,
    })

    result, _, _, _, _ = automl.train_and_compare(df, "target")

    assert any("leaky_feature" in w for w in result.warnings)


def test_normal_features_do_not_trigger_leakage_warning():
    df, target_col = _classification_df(n_samples=200, n_features=5)
    result, _, _, _, _ = automl.train_and_compare(df, target_col)
    assert not any("correlated with the target" in w for w in result.warnings)


# --- Class imbalance --------------------------------------------------------

def test_severely_imbalanced_target_is_detected_and_flagged():
    rng = np.random.default_rng(0)
    n = 300
    # ~95/5 split
    y = np.array([0] * 285 + [1] * 15)
    rng.shuffle(y)
    df = pd.DataFrame({
        "f1": rng.normal(size=n),
        "f2": rng.normal(size=n) + y * 2,  # give the minority class a learnable signal
        "target": y,
    })

    result, fitted_model, _, _, _ = automl.train_and_compare(df, "target")

    assert result.class_imbalance is not None
    assert result.class_imbalance["detected"] is True
    assert result.class_imbalance["ratio"] >= automl.CLASS_IMBALANCE_RATIO_THRESHOLD
    assert any("imbalanced" in w for w in result.warnings)
    # the best model should have been trained with balancing applied -
    # check the actual fitted estimator's constructor argument where
    # available (LogisticRegression/RandomForest expose class_weight)
    if hasattr(fitted_model, "class_weight"):
        assert fitted_model.class_weight == "balanced"


def test_balanced_target_is_not_flagged():
    df, target_col = _classification_df(n_samples=200)  # make_classification defaults to balanced classes
    result, _, _, _, _ = automl.train_and_compare(df, target_col)
    assert result.class_imbalance is None


# --- Non-numeric classification target + prediction decoding ---------------

def _string_label_df(n_samples=200):
    X, y = make_classification(n_samples=n_samples, n_features=4, n_informative=3, n_redundant=0, random_state=0)
    df = pd.DataFrame(X, columns=[f"f{i}" for i in range(4)])
    df["target"] = np.where(y == 1, "yes", "no")
    return df


def test_string_classification_target_is_encoded_and_decoded_correctly():
    df = _string_label_df()
    result, fitted_model, X_test, feature_names, transformer = automl.train_and_compare(df, "target")

    assert transformer.target_encoder is not None
    raw_preds = fitted_model.predict(X_test)
    decoded = transformer.decode_target(raw_preds)
    assert set(decoded) <= {"yes", "no"}


# --- Prediction endpoint (service-level, real train -> register -> predict) --

def test_predict_with_model_returns_real_predictions_for_new_rows():
    df, target_col = _classification_df(n_samples=200, n_features=4)
    result, fitted_model, X_test, feature_names, transformer = automl.train_and_compare(df, target_col)

    model_id = automl.register_model(
        fitted_model, transformer, feature_names, result.problem_type, target_col, user_id="u1", dataset_id="d1"
    )

    new_rows = df.drop(columns=[target_col]).head(3).to_dict(orient="records")
    response = automl.predict_with_model(model_id, "u1", new_rows)

    assert len(response["predictions"]) == 3
    assert response["model_id"] == model_id
    assert "probabilities" in response  # classification + predict_proba available


def test_predict_with_regression_model_has_no_probabilities():
    X, y = make_regression(n_samples=200, n_features=4, noise=5.0, random_state=0)
    df = pd.DataFrame(X, columns=[f"f{i}" for i in range(4)])
    df["target"] = y

    result, fitted_model, X_test, feature_names, transformer = automl.train_and_compare(df, "target")
    model_id = automl.register_model(
        fitted_model, transformer, feature_names, result.problem_type, "target", user_id="u1", dataset_id="d1"
    )

    new_rows = df.drop(columns=["target"]).head(2).to_dict(orient="records")
    response = automl.predict_with_model(model_id, "u1", new_rows)

    assert len(response["predictions"]) == 2
    assert "probabilities" not in response


def test_vercel_model_survives_cold_start_and_rejects_tampering(monkeypatch):
    df, target_col = _regression_df(n_samples=40, n_features=3)
    result, model, _, names, transformer = automl.train_and_compare(df, target_col)
    monkeypatch.setattr(automl.settings, "vercel", True)
    monkeypatch.setattr(automl.settings, "nexus_model_storage_secret", "private-test-signing-secret-32-characters")
    private_storage = MagicMock()
    monkeypatch.setattr(trained_models, "supabase_admin", private_storage)
    bucket = private_storage.storage.from_.return_value
    model_id = automl.register_model(model, transformer, names, result.problem_type, target_col, "owner", "dataset")
    path, signed_model, _ = bucket.upload.call_args.args
    assert path == f"owner/trained-models/{model_id}"
    rows = df.drop(columns=[target_col]).head(2).to_dict(orient="records")
    warm = automl.predict_with_model(model_id, "owner", rows)
    automl._model_registry.pop(model_id)
    bucket.download.return_value = signed_model
    assert automl.predict_with_model(model_id, "owner", rows) == warm
    automl._model_registry.pop(model_id)
    assert trained_models.load_trained_model(model_id, "different-owner") is None
    bucket.download.return_value = signed_model[:-1] + bytes([signed_model[-1] ^ 1])
    assert trained_models.load_trained_model(model_id, "owner") is None


def test_predict_with_wrong_user_id_is_rejected():
    df, target_col = _classification_df(n_samples=200)
    result, fitted_model, X_test, feature_names, transformer = automl.train_and_compare(df, target_col)
    model_id = automl.register_model(
        fitted_model, transformer, feature_names, result.problem_type, target_col, user_id="owner", dataset_id="d1"
    )

    new_rows = df.drop(columns=[target_col]).head(1).to_dict(orient="records")
    with pytest.raises(ValueError):
        automl.predict_with_model(model_id, "someone-else", new_rows)


def test_predict_with_unknown_model_id_is_rejected():
    with pytest.raises(ValueError):
        automl.predict_with_model("does-not-exist", "u1", [{"f0": 1.0}])


def test_predict_with_no_rows_is_rejected():
    df, target_col = _classification_df(n_samples=200)
    result, fitted_model, X_test, feature_names, transformer = automl.train_and_compare(df, target_col)
    model_id = automl.register_model(
        fitted_model, transformer, feature_names, result.problem_type, target_col, user_id="u1", dataset_id="d1"
    )
    with pytest.raises(ValueError):
        automl.predict_with_model(model_id, "u1", [])


def test_predict_handles_a_row_missing_some_feature_columns():
    # A new row missing a column entirely should still work - the
    # transformer reindexes to the trained feature set and imputes the
    # missing value, rather than crashing.
    df, target_col = _classification_df(n_samples=200, n_features=4)
    result, fitted_model, X_test, feature_names, transformer = automl.train_and_compare(df, target_col)
    model_id = automl.register_model(
        fitted_model, transformer, feature_names, result.problem_type, target_col, user_id="u1", dataset_id="d1"
    )

    partial_row = {feature_names[0]: 0.5}  # only the first feature provided
    response = automl.predict_with_model(model_id, "u1", [partial_row])
    assert len(response["predictions"]) == 1


# --- Per-prediction SHAP explanation --------------------------------------

def test_explain_single_prediction_returns_signed_impacts_for_tree_model():
    df, target_col = _classification_df(n_samples=200, n_features=5)
    result, fitted_model, X_test, feature_names, _ = automl.train_and_compare(df, target_col)

    explanation, reason = automl.explain_single_prediction(fitted_model, X_test[0], feature_names, None)

    assert reason is None
    assert len(explanation) > 0
    assert all(f["feature"] in feature_names for f in explanation)
    # unlike compute_shap_importance, sign is preserved - at least one
    # value should plausibly be negative across a handful of features
    # (not a hard guarantee, but exercises the un-abs'd code path)
    assert all(isinstance(f["impact"], float) for f in explanation)


def test_explain_single_prediction_for_linear_model_needs_background_sample():
    df, target_col = _regression_df(n_samples=200)
    result, _, X_test, feature_names, _ = automl.train_and_compare(df, target_col)

    # Retrieve/fit the actual Linear Regression model specifically -
    # train_and_compare only returns the BEST model, and the best one for
    # this synthetic data might be a tree model, so fit a fresh one here
    # to exercise the LinearExplainer code path deterministically.
    from sklearn.linear_model import LinearRegression

    X, y, _, _, _, _, _ = automl._build_feature_matrix(df, target_col, "regression")
    linear_model = LinearRegression().fit(X[:150], y[:150])

    # Without a background sample, LinearExplainer can't run
    explanation, reason = automl.explain_single_prediction(linear_model, X[150], feature_names, None)
    assert explanation == []
    assert reason is not None

    # With one, it works
    explanation, reason = automl.explain_single_prediction(linear_model, X[150], feature_names, X[:100])
    assert reason is None
    assert len(explanation) > 0


def test_predict_with_explain_true_includes_per_row_explanations():
    df, target_col = _classification_df(n_samples=200, n_features=5)
    result, fitted_model, X_test, feature_names, transformer = automl.train_and_compare(df, target_col)
    model_id = automl.register_model(
        fitted_model,
        transformer,
        feature_names,
        result.problem_type,
        target_col,
        user_id="u1",
        dataset_id="d1",
        background_sample=X_test[:50],
    )

    new_rows = df.drop(columns=[target_col]).head(2).to_dict(orient="records")
    response = automl.predict_with_model(model_id, "u1", new_rows, explain=True)

    assert "explanations" in response
    assert len(response["explanations"]) == 2
    assert response["explanations"][0]["explanation"]


def test_predict_with_explain_false_by_default_has_no_explanations_key():
    df, target_col = _classification_df(n_samples=200, n_features=4)
    result, fitted_model, X_test, feature_names, transformer = automl.train_and_compare(df, target_col)
    model_id = automl.register_model(
        fitted_model, transformer, feature_names, result.problem_type, target_col, user_id="u1", dataset_id="d1"
    )

    new_rows = df.drop(columns=[target_col]).head(1).to_dict(orient="records")
    response = automl.predict_with_model(model_id, "u1", new_rows)  # explain defaults to False

    assert "explanations" not in response


# --- Anomaly detection -------------------------------------------------

def test_detect_anomalies_finds_obviously_injected_outliers():
    rng = np.random.default_rng(0)
    normal_points = rng.normal(loc=0, scale=1, size=(190, 3))
    # 10 points WAY outside the normal cluster - should be unmistakable
    outliers = rng.normal(loc=50, scale=1, size=(10, 3))
    data = np.vstack([normal_points, outliers])
    df = pd.DataFrame(data, columns=["a", "b", "c"])

    result = automl.detect_anomalies(df, contamination=0.05)

    assert result["n_rows_analyzed"] == 200
    assert result["n_anomalies"] > 0
    # every one of the 10 obvious outlier row indices (190-199) should be
    # flagged - this is a real correctness check, not just "did it run"
    anomaly_indices = {a["row_index"] for a in result["anomalies"]}
    injected_outlier_indices = set(range(190, 200))
    assert injected_outlier_indices.issubset(anomaly_indices)


def test_detect_anomalies_are_sorted_most_anomalous_first():
    rng = np.random.default_rng(0)
    normal_points = rng.normal(loc=0, scale=1, size=(190, 3))
    outliers = rng.normal(loc=50, scale=1, size=(10, 3))
    data = np.vstack([normal_points, outliers])
    df = pd.DataFrame(data, columns=["a", "b", "c"])

    result = automl.detect_anomalies(df, contamination=0.1)
    scores = [a["anomaly_score"] for a in result["anomalies"]]
    assert scores == sorted(scores)  # ascending = most negative (most anomalous) first


def test_detect_anomalies_respects_feature_columns_selection():
    rng = np.random.default_rng(0)
    df = pd.DataFrame({
        "a": rng.normal(size=50),
        "b": rng.normal(size=50),
        "c": rng.normal(size=50),
    })
    result = automl.detect_anomalies(df, feature_columns=["a", "b"])
    assert result["feature_columns"] == ["a", "b"]


def test_detect_anomalies_raises_with_too_few_rows():
    df = pd.DataFrame({"a": range(5)})
    with pytest.raises(ValueError):
        automl.detect_anomalies(df)


def test_detect_anomalies_raises_with_no_numeric_columns():
    df = pd.DataFrame({"a": ["x"] * 50, "b": ["y"] * 50})
    with pytest.raises(ValueError):
        automl.detect_anomalies(df)


def test_detect_anomalies_rejects_invalid_contamination():
    df = pd.DataFrame({"a": range(50), "b": range(50)})
    with pytest.raises(ValueError):
        automl.detect_anomalies(df, contamination=0.6)
    with pytest.raises(ValueError):
        automl.detect_anomalies(df, contamination=0)
