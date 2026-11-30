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
