"""Tests for app configuration validation and config endpoint."""

import os
from pathlib import Path

import pytest
from dotenv import dotenv_values
from fastapi.testclient import TestClient
from pydantic import TypeAdapter, ValidationError
from pydantic.fields import FieldInfo

# The dotenv file a run started in backend/ would read: the same relative path
# pydantic-settings resolves for SettingsConfigDict(env_file=".env").
_DOTENV_PATH = Path(__file__).resolve().parents[1] / ".env"


@pytest.mark.parametrize(
    "invalid_settings_kwargs",
    [
        ({"api_key_encryption_key": "   "}, "must be set"),
        ({"api_key_encryption_key": "CHANGE_ME_TO_32PLUS_CHARS"}, "real secret"),
    ],
    indirect=True,
)
def test_api_key_encryption_key_validation(invalid_settings_kwargs: tuple[dict[str, str], str]) -> None:
    """Settings should reject empty or placeholder encryption keys."""
    kwargs, expected_error = invalid_settings_kwargs
    from app.config import Settings

    with pytest.raises(ValueError, match=expected_error):
        Settings(**kwargs)  # ty: ignore[invalid-argument-type]


def test_get_config_returns_feature_flags(client: TestClient, monkeypatch) -> None:
    """GET /api/config should return current feature flag values."""
    monkeypatch.setattr("app.config.settings.embed_enabled", True)
    monkeypatch.setattr("app.config.settings.dashboard_quote_enabled", False)
    monkeypatch.setattr("app.config.settings.thalia_cover_search_enabled", True)
    monkeypatch.setattr("app.config.settings.password_login_enabled", False)
    monkeypatch.setattr("app.config.settings.trusted_proxy_auth_enabled", True)
    monkeypatch.setattr("app.config.settings.trusted_proxy_auth_ips", "127.0.0.1")
    monkeypatch.setattr("app.config.settings.trusted_proxy_auth_header", "X-Forwarded-User")

    resp = client.get("/api/config")
    assert resp.status_code == 200
    data = resp.json()
    assert data == {
        "embed_enabled": True,
        "dashboard_quote_enabled": False,
        "thalia_cover_search_enabled": True,
        "password_login_enabled": False,
        "trusted_proxy_auth_enabled": True,
        "avatar_max_upload_mb": 10,
        "avatar_max_dimension": 512,
    }
    assert "trusted_proxy_auth_header" not in data


def test_proxy_auth_flag_is_false_when_misconfigured(client: TestClient, monkeypatch) -> None:
    """An enabled but fail-closed feature must not be advertised as usable."""
    monkeypatch.setattr("app.config.settings.trusted_proxy_auth_enabled", True)
    monkeypatch.setattr("app.config.settings.trusted_proxy_auth_ips", "")

    assert client.get("/api/config").json()["trusted_proxy_auth_enabled"] is False


def test_proxy_auth_flag_is_false_with_empty_header(client: TestClient, monkeypatch) -> None:
    """An empty header name is the other fail-closed configuration."""
    monkeypatch.setattr("app.config.settings.trusted_proxy_auth_enabled", True)
    monkeypatch.setattr("app.config.settings.trusted_proxy_auth_ips", "127.0.0.1")
    monkeypatch.setattr("app.config.settings.trusted_proxy_auth_header", "")

    assert client.get("/api/config").json()["trusted_proxy_auth_enabled"] is False


# ── hermetic configuration: a test run must read no dotenv file ───────────────


def _dotenv_entries(path: Path) -> dict[str, str]:
    """Return the entries of the dotenv file at *path*, or none when absent."""
    if not path.is_file():
        return {}
    return {key: value for key, value in dotenv_values(path).items() if value is not None}


def _canonical_field_value(info: FieldInfo, value: object) -> str:
    """Return *value* in a shape where a dotenv string and a loaded value can match.

    Needed because a raw file entry and what the singleton holds are different Python
    types: ``str(True)`` is ``"True"`` where the file says ``true``, and a list-valued
    field is JSON text in the file and a real list in memory. A plain
    ``str(current) == raw`` therefore never reports a leaked boolean, which is exactly
    the ``OIDC_AUTO_LINK_BY_EMAIL`` and ``OIDC_REQUIRE_VERIFIED_EMAIL`` class of
    setting that caused the failures this guard exists for. Values the field's own
    type cannot parse are compared textually instead, so the helper can never be the
    reason a leak goes unseen.
    """
    annotation = info.annotation
    if annotation is None:
        # An unannotated field cannot be coerced, so text is the only comparison.
        return str(value)
    try:
        typed = TypeAdapter(annotation).validate_python(value)
    except (ValidationError, ValueError):
        return str(value)
    if isinstance(typed, bool):
        return "true" if typed else "false"
    return str(typed)


def test_settings_still_declares_the_dotenv_file_for_production() -> None:
    """The production default must stay, even though the test process disables it.

    ``tests/conftest.py`` forces ``_env_file=None`` on every ``Settings`` built in a
    test run, so nothing else in this file would notice if ``app/config.py`` stopped
    declaring ``env_file=".env"``: the suite would stay green while deployments
    silently lost their ability to configure the application from a file. This
    assertion reads the class declaration, which is the thing a real run depends on.
    """
    from app.config import Settings

    assert Settings.model_config.get("env_file") == ".env"


def test_settings_never_reads_a_dotenv_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A ``.env`` in the working directory must not reach ``Settings`` in a test run.

    Why this exists: ``Settings`` declares ``env_file=".env"``, resolved against
    the working directory, so a pytest run in ``backend/`` used to pick up the
    developer's live OIDC provider config, ``LOG_LEVEL`` and mail settings from
    the gitignored file. Eight OIDC tests then failed on every developer machine
    while CI stayed green, because the file's values outrank the defaults that
    ``tests/conftest.py`` establishes. The pin lives in that conftest; this test
    is the tripwire for whoever removes it again.

    The values below exist in no environment variable, so if a dotenv file is
    read at all they are the only possible source of what the instance holds.
    """
    from app.config import Settings

    monkeypatch.chdir(tmp_path)
    (tmp_path / ".env").write_text(
        "OIDC_WELL_KNOWN_URL=https://dotenv-file-only.invalid/.well-known/openid-configuration\n"
        "OIDC_CLIENT_ID=dotenv-file-only-client-id\n"
        "LOG_LEVEL=CRITICAL\n",
        encoding="utf-8",
    )
    for key in ("OIDC_WELL_KNOWN_URL", "OIDC_CLIENT_ID", "LOG_LEVEL"):
        monkeypatch.delenv(key, raising=False)

    fresh = Settings()

    assert fresh.oidc_well_known_url != "https://dotenv-file-only.invalid/.well-known/openid-configuration"
    assert fresh.oidc_client_id != "dotenv-file-only-client-id"
    assert fresh.log_level != "CRITICAL"


def test_developer_dotenv_values_do_not_reach_the_settings_singleton() -> None:
    """Nothing that exists only in a developer ``.env`` may be visible on ``settings``.

    Complements the tripwire above, which proves the mechanism with a file of its
    own: this one checks the singleton the application modules actually use,
    against the real ``backend/.env`` when a developer has one. A value counts as
    leaked when the singleton holds it, the field default is something else, and no
    environment variable could have supplied it (a variable is a legitimate input,
    and the security-relevant families are deleted from the environment by
    ``tests/conftest.py``, so the policy flags that matter are compared here rather
    than skipped). Only field names are reported, never values, because a developer's
    file holds secrets.
    """
    from app.config import Settings, settings

    fields = Settings.model_fields
    environ_keys = {key.lower() for key in os.environ}
    leaked: list[str] = []
    for key, raw in _dotenv_entries(_DOTENV_PATH).items():
        field = key.lower()
        info = fields.get(field)
        if info is None or info.is_required() or field in environ_keys:
            # A required field has no default to compare against, and an
            # environment variable is a legitimate test input that outranks the
            # file anyway.
            continue
        current = getattr(settings, field)
        loaded = _canonical_field_value(info, raw)
        default = info.get_default(call_default_factory=True)
        if loaded == _canonical_field_value(info, current) and loaded != _canonical_field_value(info, default):
            leaked.append(key)

    assert leaked == [], f"backend/.env reached app.config.settings through: {leaked}"
