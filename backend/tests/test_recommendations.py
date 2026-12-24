import pandas as pd
import pytest

from app.services.recommendations import recommend_products


def test_recommends_unseen_products_from_similar_customers():
    interactions = pd.DataFrame(
        [
            {"customer": "c1", "product": "A"},
            {"customer": "c1", "product": "already-owned"},
            {"customer": "c2", "product": "A"},
            {"customer": "c2", "product": "B"},
            {"customer": "c3", "product": "A"},
            {"customer": "c3", "product": "C"},
            {"customer": "c4", "product": "A"},
            {"customer": "c4", "product": "C"},
        ]
    )

    result = recommend_products(
        interactions,
        user_column="customer",
        user_value="c1",
        item_column="product",
    )

    assert [item["item"] for item in result["recommendations"]] == ["C", "B"]
    assert result["recommendations"][0]["similar_customer_count"] == 2
    assert "already-owned" not in [item["item"] for item in result["recommendations"]]


def test_recommendations_validate_rating_and_user_value():
    interactions = pd.DataFrame(
        [{"customer": "c1", "product": "A", "rating": 5}]
    )

    with pytest.raises(ValueError, match="No interactions"):
        recommend_products(
            interactions,
            user_column="customer",
            user_value="unknown",
            item_column="product",
            rating_column="rating",
        )

    with pytest.raises(ValueError, match="valid rating column"):
        recommend_products(
            interactions,
            user_column="customer",
            user_value="c1",
            item_column="product",
            rating_column="missing",
        )
