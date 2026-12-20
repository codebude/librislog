import logging
from typing import List

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.oidc_provisioning import (
    VALID_USER_ROLES,
    parse_allowed_email_domains,
    parse_group_role_mapping,
)

logger = logging.getLogger(__name__)


class Settings(BaseSettings):
    """Application settings loaded from .env file with pydantic-settings."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8")

    database_url: str = "sqlite:///./data/librislog.db"
    google_books_api_key: str = ""
    cors_origins: List[str] = ["http://localhost", "http://localhost:5173", "http://localhost:4173"]
    log_level: str = "INFO"
    covers_dir: str = "./data/covers"
    avatars_dir: str = "./data/avatars"
    avatar_max_upload_mb: int = 10
    avatar_max_dimension: int = 512
    avatar_quality: int = 90
    avatar_fetch_timeout_seconds: float = 10.0
    avatar_fetch_max_bytes: int = 20_000_000
    api_key_encryption_key: str
    auth_cookie_name: str = "librislog_session"
    auth_cookie_secure: bool = False
    auth_cookie_samesite: str = "lax"
    auth_cookie_domain: str = ""
    password_login_enabled: bool = True
    trusted_proxy_auth_enabled: bool = False
    trusted_proxy_auth_header: str = "X-Forwarded-User"
    trusted_proxy_auth_ips: str = ""
    trusted_proxy_auth_secret: str = ""
    trusted_proxy_auth_user_map: str = ""
    oidc_enabled: bool = False
    oidc_auto_redirect: bool = False
    oidc_provider_id: str = "oidc"
    oidc_provider_name: str = "Single Sign-On"
    oidc_client_id: str = ""
    oidc_client_secret: str = ""
    oidc_well_known_url: str = ""
    oidc_scope: str = "openid email profile"
    # Public origin (scheme, host, optional port) under which the browser reaches
    # the OIDC callback routes. Empty builds the redirect URI from the request.
    oidc_callback_base_url: str = ""
    # JIT provisioning and account linking. Both default to false so upgrading
    # an existing deployment never unexpectedly opens registration or changes
    # how accounts are linked.
    oidc_auto_create_users: bool = False
    oidc_auto_link_by_email: bool = False
    oidc_require_verified_email: bool = True
    oidc_allowed_email_domains: str = ""
    # Claim names read from the (validated) ID token, with an endpoint
    # fallback for missing attribute claims. Changing OIDC_CLAIM_SUB
    # invalidates existing OIDC links, just like changing OIDC_PROVIDER_ID does.
    oidc_claim_sub: str = "sub"
    oidc_claim_email: str = "email"
    oidc_claim_name: str = "name"
    oidc_claim_username: str = "preferred_username"
    oidc_claim_given_name: str = "given_name"
    oidc_claim_family_name: str = "family_name"
    # Group-based role mapping. Disabled by default; unmapped groups never
    # grant privileges and the mapping is validated strictly at startup.
    oidc_groups_claim: str = "groups"
    oidc_group_mapping_enabled: bool = False
    oidc_group_role_mapping: str = ""
    oidc_default_role: str = "user"
    dashboard_quote_enabled: bool = True
    dashboard_quote_url: str = (
        "https://motivational-spark-api.vercel.app/api/quotes/random"
    )
    dashboard_quote_cache_ttl: int = 86400
    max_import_file_size_mb: int = 100
    max_import_row_count: int = 10000
    import_temp_dir: str = "./data/import_temp"
    backup_temp_dir: str = "./data/backup_temp"
    data_dir: str = "./data"
    cover_candidate_timeout_seconds: int = 5
    cover_candidate_min_size_bytes: int = 1000
    cover_import_timeout_seconds: int = 15
    hardcover_app_api_token: str = ""
    thalia_cover_search_enabled: bool = False
    open_library_import_search_enabled: bool = True
    # Hardcover and Google Books need credentials to answer at all. The built-in default
    # stays true so upgrading never silently drops a source someone had configured
    # before these switches existed; without a token/key the source is skipped anyway.
    # .env.example and the docs recommend setting these to false when unused.
    hardcover_import_search_enabled: bool = True
    google_books_import_search_enabled: bool = True
    bnf_import_search_enabled: bool = True
    inventaire_import_search_enabled: bool = True
    library_of_congress_import_search_enabled: bool = True
    dnb_import_search_enabled: bool = True
    embed_enabled: bool = True
    mail_server: str = ""
    mail_port: int = 587
    mail_username: str = ""
    mail_password: str = ""
    mail_from: str = ""
    mail_from_name: str = "LibrisLog"
    mail_starttls: bool = True
    mail_ssl_tls: bool = False
    password_reset_token_max_age: int = 3600
    public_app_url: str = ""
    forwarded_allow_ips: str = "*"
    telemetry_disabled: bool = False
    telemetry_endpoint: str = "https://metrics.librislog.app/api/telemetry"
    telemetry_timeout_seconds: float = Field(default=10.0, gt=0)

    @field_validator("api_key_encryption_key")
    @classmethod
    def validate_api_key_encryption_key(cls, value: str) -> str:
        """Ensure the API key encryption key is set and not the default placeholder."""
        if not value.strip():
            raise ValueError("API_KEY_ENCRYPTION_KEY must be set")
        if value == "CHANGE_ME_TO_32PLUS_CHARS":
            raise ValueError("API_KEY_ENCRYPTION_KEY must be set to a real secret")
        return value

    @field_validator(
        "oidc_claim_sub",
        "oidc_claim_email",
        "oidc_claim_name",
        "oidc_claim_username",
        "oidc_claim_given_name",
        "oidc_claim_family_name",
        "oidc_groups_claim",
    )
    @classmethod
    def validate_oidc_claim_names(cls, value: str) -> str:
        """Every configured OIDC claim name must be a non-empty token."""
        if not value.strip():
            raise ValueError("OIDC claim mapping variables must not be empty")
        return value.strip()

    @field_validator("oidc_default_role")
    @classmethod
    def validate_oidc_default_role(cls, value: str) -> str:
        """OIDC_DEFAULT_ROLE only accepts the built-in LibrisLog roles."""
        normalized = value.strip().lower()
        if normalized not in VALID_USER_ROLES:
            raise ValueError(
                f"OIDC_DEFAULT_ROLE must be one of {sorted(VALID_USER_ROLES)}, got {value!r}"
            )
        return normalized

    @field_validator("oidc_group_role_mapping")
    @classmethod
    def validate_oidc_group_role_mapping(cls, value: str) -> str:
        """Reject malformed group-to-role pairs at startup, not at login."""
        parse_group_role_mapping(value)
        return value

    @field_validator("oidc_allowed_email_domains")
    @classmethod
    def validate_oidc_allowed_email_domains(cls, value: str) -> str:
        """Reject entries that are not bare domain names at startup."""
        parse_allowed_email_domains(value)
        return value

    @model_validator(mode="after")
    def warn_about_risky_oidc_settings(self) -> "Settings":
        """Log startup warnings for OIDC provisioning settings that widen access."""
        if self.oidc_default_role == "admin":
            logger.warning(
                "OIDC_DEFAULT_ROLE=admin: every OIDC sign-in without a group mapped to a "
                "role receives the LibrisLog admin role. Only use this with a trusted "
                "provider and consider enabling OIDC_GROUP_MAPPING_ENABLED."
            )
        if self.oidc_auto_link_by_email and not self.oidc_require_verified_email:
            logger.warning(
                "OIDC_AUTO_LINK_BY_EMAIL=true with OIDC_REQUIRE_VERIFIED_EMAIL=false: any "
                "provider account that presents the matching email address is linked to the "
                "existing LibrisLog account without proof of email ownership. Only run this "
                "when the provider guarantees email uniqueness and ownership."
            )
        return self


settings: Settings = Settings()
