from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    supabase_url: str
    supabase_publishable_key: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str
    cors_origins: str = "http://localhost:5173"
    openai_api_key: str = ""
    openrouter_api_key: str = ""
    nvidia_api_key: str = ""
    nvidia_text_model: str = ""
    nvidia_openrouter_model: str = ""
    groq_api_key: str = ""
    windmill_base_url: str = ""
    windmill_token: str = ""
    windmill_workspace: str = ""
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from_email: str = ""
    resend_api_key: str = ""
    resend_from_email: str = ""
    vercel: bool = False
    cron_secret: str = ""
    nexus_model_storage_secret: str = ""
    nexus_admin_user_ids: str = ""
    nexus_require_admin_mfa: bool = False
    nexus_default_role: Literal["analyst", "viewer"] = "analyst"
    nexus_database_sources: str = ""
    nexus_image_vision_model: str = ""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8")

    @property
    def supabase_public_key(self) -> str:
        return self.supabase_publishable_key or self.supabase_anon_key

    @property
    def smtp_configured(self) -> bool:
        return all(
            (
                self.smtp_host,
                self.smtp_username,
                self.smtp_password,
                self.smtp_from_email,
            )
        )

    @property
    def resend_configured(self) -> bool:
        return bool(self.resend_api_key and self.resend_from_email)

    @property
    def alert_email_configured(self) -> bool:
        return self.resend_configured or self.smtp_configured

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


settings = Settings()
