import pandas as pd
import pytest

from app.services.group_comparison import column_values, compare_groups


def test_group_options_include_counts_and_skip_blank_values():
    data = pd.DataFrame({"Run": ["B", "A", "A", None, " "]})
    assert column_values(data, "Run") == [
        {"value": "A", "rows": 2},
        {"value": "B", "rows": 1},
    ]


@pytest.mark.parametrize(("kind", "baseline", "comparison"), [("sum", 40, 180), ("mean", 20, 60)])
def test_group_impact_matches_overall_change_across_different_sample_sizes(kind, baseline, comparison):
    data = pd.DataFrame({
        "Version": ["v1", "v1", "v2", "v2", "v2", "irrelevant"],
        "Segment": ["Old", None, "New", "New", None, "Old"],
        "Score": [10, 30, 20, 100, 60, 9999],
    })
    result = compare_groups(
        data, group_column="Version", baseline="v1", comparison="v2", kind=kind,
        metric_column="Score", segment_column="Segment",
    )
    assert result["baseline"]["value"] == baseline
    assert result["comparison"]["value"] == comparison
    assert result["change"] == pytest.approx(comparison - baseline)
    assert sum(item["change"] for item in result["segments"]) == pytest.approx(result["change"])
    assert {item["label"] for item in result["segments"]} == {"Old", "New", None}


def test_rate_ignores_missing_responses_and_returns_change_in_percentage_points():
    data = pd.DataFrame({
        "Run": [1, 1, 1, 2, 2, 2, 2],
        "Hours limit OK?": ["Yes", "No", None, "Yes", "Yes", "No", ""],
        "Class": ["A", "B", "B", "A", "B", "A", "B"],
    })
    result = compare_groups(
        data, group_column="Run", baseline="1", comparison="2", kind="rate",
        metric_column="Hours limit OK?", match_value="Yes", segment_column="Class",
    )
    assert result["baseline"]["value"] == 50
    assert result["baseline"]["usable_rows"] == 2
    assert result["comparison"]["value"] == pytest.approx(100 * 2 / 3)
    assert result["comparison"]["usable_rows"] == 3
    assert result["change"] == pytest.approx(100 * 2 / 3 - 50)
    assert result["relative_pct"] is None
    assert sum(item["change"] for item in result["segments"]) == pytest.approx(result["change"])


def test_count_includes_each_row_and_keeps_offsets_when_the_net_change_is_zero():
    data = pd.DataFrame({"Version": ["v1", "v1", "v2", "v2"], "Segment": ["A", "A", "A", "B"]})
    result = compare_groups(
        data, group_column="Version", baseline="v1", comparison="v2", kind="count", segment_column="Segment",
    )
    assert result["change"] == 0
    assert [item["change"] for item in result["segments"]] == [-1, 1]


def test_comparison_rejects_identical_or_missing_groups():
    data = pd.DataFrame({"Version": ["v1", "v2"]})
    with pytest.raises(ValueError, match="different groups"):
        compare_groups(data, group_column="Version", baseline="v1", comparison="v1", kind="count")
    with pytest.raises(ValueError, match="missing"):
        compare_groups(data, group_column="Version", baseline="v1", comparison="v3", kind="count")
