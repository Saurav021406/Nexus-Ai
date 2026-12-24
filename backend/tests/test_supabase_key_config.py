import pytest
from supabase import create_client

from app.config import Settings


def test_publishable_key_takes_precedence_over_legacy_anon_key():
    settings = Settings(
        supabase_url="https://example.supabase.co",
        supabase_publishable_key="sb_publishable_test",
        supabase_anon_key="legacy-test-key",
        supabase_service_role_key="service-test-key",
    )

    assert settings.supabase_public_key == "sb_publishable_test"


def test_legacy_anon_key_remains_a_fallback():
    settings = Settings(
        supabase_url="https://example.supabase.co",
        supabase_anon_key="legacy-test-key",
        supabase_service_role_key="service-test-key",
    )

    assert settings.supabase_public_key == "legacy-test-key"


@pytest.mark.parametrize("key", ["sb_publishable_test", "sb_secret_test", "legacy.jwt.test"])
def test_pinned_sdk_accepts_current_and_legacy_api_keys(key):
    client = create_client("https://example.supabase.co", key)

    assert client.options.headers["apiKey"] == key
