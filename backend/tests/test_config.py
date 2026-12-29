"""Tests for app configuration validation and config endpoint."""

import os
import subprocess
import sys
import tempfile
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

# ── Alembic database URL resolution ──────────────────────────────────────────
#
# backend/alembic/env.py must be able to reach a scratch database without going
# through the application's own configuration. Without such a way in, a probe that
# believes it targeted a scratch file migrates whatever ``settings.database_url``
# names, which outside pytest is the developer's own library (``backend/.env``), and
# in WAL mode the main file's mtime does not even move. These probes run alembic in
# a subprocess and never let it near a database: every URL below uses a scheme that
# exists in no dialect registry, so alembic fails while resolving the dialect. That
# failure both names the channel env.py chose and makes a write impossible.

BACKEND_DIR = Path(__file__).resolve().parents[1]
ALEMBIC_INI = str(BACKEND_DIR / "alembic.ini")
ALEMBIC_PROBE_TIMEOUT_SECONDS = 300


def _probe_url(channel: str) -> str:
    """An unresolvable database URL that names the channel it stands for.

    The scheme is what the assertions read: SQLAlchemy reports an unknown dialect
    as ``sqlalchemy.dialects:<scheme>``, so the stderr of a failed run says exactly
    which of the three channels env.py resolved.
    """
    return f"probe{channel}://librislog-alembic-probe/db"


def _alembic_probe(x_url: str | None, env_override: str | None) -> tuple[int, str]:
    """Run ``alembic upgrade head --sql`` off a probe URL and report the outcome.

    ``DATABASE_URL`` is always set for the subprocess so the app-settings channel is
    a probe URL too: an assertion that reads which dialect alembic tried to load then
    also proves the two channels it did not use. ``ALEMBIC_DATABASE_URL`` is removed
    first, so a developer's shell cannot decide the result.
    """
    environ = dict(os.environ)
    environ["DATABASE_URL"] = _probe_url("appsettings")
    environ.pop("ALEMBIC_DATABASE_URL", None)
    if env_override is not None:
        environ["ALEMBIC_DATABASE_URL"] = env_override

    argv = [sys.executable, "-m", "alembic", "-c", ALEMBIC_INI]
    if x_url is not None:
        argv += ["-x", f"url={x_url}"]
    argv += ["upgrade", "head", "--sql"]

    finished = subprocess.run(
        argv,
        cwd=BACKEND_DIR,
        env=environ,
        capture_output=True,
        text=True,
        timeout=ALEMBIC_PROBE_TIMEOUT_SECONDS,
    )
    return finished.returncode, finished.stderr


def _assert_resolved_channel(stderr: str, chosen: str, rejected: list[str]) -> None:
    """The run must have tried exactly one channel's URL, and never connected."""
    assert "NoSuchModuleError" in stderr, (
        "the probe was expected to fail while resolving a dialect, which is what "
        f"keeps it off any database; stderr ended with: {stderr[-400:]}"
    )
    assert f"sqlalchemy.dialects:{chosen}" in stderr, (
        f"expected alembic to resolve the {chosen!r} channel; stderr: {stderr[-400:]}"
    )
    for other in rejected:
        assert other not in stderr, f"alembic mentioned {other!r}, which it must not have read"


def test_alembic_prefers_the_url_x_argument_over_every_other_channel() -> None:
    """``-x url=`` outranks both the environment override and app settings.

    Why this exists: the argument is the one channel that is scoped to a single
    invocation, so it is the one a person reaches for when pointing alembic at a
    scratch file. If it lost to ``settings.database_url`` the run would silently
    continue against the database the application is configured with.
    """
    returncode, stderr = _alembic_probe(
        _probe_url("xargument"), _probe_url("environment")
    )

    assert returncode != 0
    _assert_resolved_channel(stderr, "probexargument", ["probeenvironment", "probeappsettings"])


def test_alembic_prefers_the_url_environment_override_over_app_settings() -> None:
    """``ALEMBIC_DATABASE_URL`` outranks ``settings.database_url``.

    The environment channel exists for a run that must not disturb ``DATABASE_URL``
    itself, which the application also reads: it lets the app keep its configured
    database while alembic is sent somewhere else.
    """
    returncode, stderr = _alembic_probe(None, _probe_url("environment"))

    assert returncode != 0
    _assert_resolved_channel(stderr, "probeenvironment", ["probexargument", "probeappsettings"])


def test_alembic_falls_back_to_app_settings_when_no_override_is_given() -> None:
    """Normal operation must keep using ``settings.database_url`` and nothing else.

    ``backend/entrypoint.sh`` runs a plain ``alembic upgrade head`` and
    ``app.services.backup_restore`` drives alembic in-process from a ``Config`` built
    in code: neither passes ``-x`` nor sets ``ALEMBIC_DATABASE_URL``, so both must
    land here. This is the assertion that catches an override channel that shadows
    the application's own database.
    """
    returncode, stderr = _alembic_probe(None, None)

    assert returncode != 0
    _assert_resolved_channel(stderr, "probeappsettings", ["probexargument", "probeenvironment"])


def test_alembic_url_override_is_not_inherited_during_a_test_run() -> None:
    """The alembic override must not leak in from the shell that started pytest.

    Every alembic run in the suite pins its own scratch database, so an ambient
    ``ALEMBIC_DATABASE_URL`` would silently redirect those runs. Deleting it is
    enough here, because no test needs a value from outside: the two probes above
    supply theirs through a subprocess environment.
    """
    assert "ALEMBIC_DATABASE_URL" not in os.environ


def test_database_url_never_resolves_to_the_developer_library() -> None:
    """``settings.database_url`` in a test run must be a throwaway, never the default.

    Why this exists: the field's declared default is ``sqlite:///./data/librislog.db``,
    the developer's own library, and more than one test reaches it without going
    through a fixture, ``tests/test_database.py::test_create_db_and_tables`` most
    directly, because ``app.database`` builds its engine from the singleton at import
    time. Deleting ``DATABASE_URL`` from the environment, the way the hermetic
    settings are handled, therefore fixes nothing: it leaves that default in place.
    ``tests/conftest.py`` forces the variable to a file in the system temp directory
    instead, and this is the tripwire for whoever turns that into a deletion.
    """
    from app.config import Settings, settings

    declared_default = Settings.model_fields["database_url"].get_default(
        call_default_factory=True
    )
    assert isinstance(declared_default, str)
    assert settings.database_url != declared_default, (
        f"settings.database_url is the declared default {declared_default!r}, which is "
        "the developer's database: tests/conftest.py must force DATABASE_URL"
    )
    assert os.environ.get("DATABASE_URL") == settings.database_url, (
        "the forced value must arrive through the environment, since that is the "
        "channel both app.config and alembic/env.py read"
    )

    prefix = "sqlite:///"
    assert settings.database_url.startswith(prefix)
    forced_path = settings.database_url.removeprefix(prefix)
    assert forced_path.startswith(str(Path(tempfile.gettempdir()))), (
        f"{forced_path!r} is not inside the system temp directory"
    )
    assert Path(forced_path).name.startswith("librislog-pytest-"), forced_path
