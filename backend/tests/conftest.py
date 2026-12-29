"""Shared pytest fixtures for all tests."""

import os
from collections.abc import Generator
from functools import wraps
from typing import Any

import pydantic_settings
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine
from sqlmodel.pool import StaticPool

# ── Hermetic configuration ────────────────────────────────────────────────────
# A test run must see exactly the configuration the application would use with
# nothing of the developer's in the way: the defaults declared in app/config.py
# plus the few variables set here. Two channels can break that, and both are
# closed below: the dotenv file (see _settings_ignore_dotenv_files) and the
# surrounding shell (see _hermetic_environment).
#
# The encryption key is required and no assertion depends on which value it holds,
# so it keeps a setdefault and a CI job may keep providing it.
os.environ.setdefault("API_KEY_ENCRYPTION_KEY", "test-api-key-encryption-secret")
# Telemetry must never fire during the test suite (no network, no dev-DB writes).
# Forced rather than defaulted: the declared default is false, which is the wrong
# way round for tests.
os.environ["TELEMETRY_DISABLED"] = "true"

#: Environment variables that must fall back to the declared default in a test run.
_HERMETIC_ENV_KEYS: tuple[str, ...] = ("LOG_LEVEL", "PUBLIC_APP_URL")
#: Same, matched by prefix: sign-in and account-linking policy, and cookie scope.
_HERMETIC_ENV_PREFIXES: tuple[str, ...] = ("OIDC_", "AUTH_COOKIE_")


def _hermetic_environment() -> None:
    """Delete every environment variable that could override a declared default.

    ``os.environ.setdefault`` was not enough: an exported variable outranks it, so a
    developer shell or a CI job that happened to export ``OIDC_AUTO_LINK_BY_EMAIL``,
    ``OIDC_REQUIRE_VERIFIED_EMAIL``, ``OIDC_DEFAULT_ROLE``, ``AUTH_COOKIE_NAME`` or
    ``LOG_LEVEL`` flipped ``app.config.settings`` through the same failure class that
    ``backend/.env`` had been causing, with tests such as
    ``tests/test_oidc_provisioning.py::test_settings_defaults_are_safe`` failing on
    that one machine and passing everywhere else. Deleting is enough, because
    ``Settings`` then uses the default it declares, which is what the tests assert
    against: a test that needs a different value builds its own ``Settings`` or
    monkeypatches the singleton.

    No allowlist for legitimate CI injection is needed today: nothing in the
    repository supplies these keys through the environment (checked: no ``setenv``
    call anywhere in ``backend/tests``, and the only writes to these variables are
    the ones in this module), and every OIDC variant the suite exercises arrives as
    an explicit ``Settings`` argument. If a CI job ever has to inject one, the fix
    is a test-only prefix such as ``LIBRISLOG_TEST_OIDC_...`` mapped onto the field,
    not relaxing this.

    ``API_KEY_ENCRYPTION_KEY`` and ``TELEMETRY_DISABLED`` are deliberately outside
    this list: the first has no declared default to fall back to, the second must be
    forced on rather than defaulted off.
    """
    for name in [
        key
        for key in os.environ
        if key in _HERMETIC_ENV_KEYS or key.startswith(_HERMETIC_ENV_PREFIXES)
    ]:
        del os.environ[name]


_hermetic_environment()


def _without_dotenv(init: Any) -> Any:
    """Wrap a ``BaseSettings.__init__`` so that it defaults to reading no dotenv file.

    Returned as ``Any``: re-declaring pydantic-settings' twenty-odd private
    parameters to satisfy a type checker would only drift from upstream, and what
    happens here is a runtime patch, not a redefinition.
    """

    @wraps(init)
    def _init(self: Any, *args: Any, **kwargs: Any) -> None:
        if not args and "_env_file" not in kwargs:
            kwargs["_env_file"] = None
        init(self, *args, **kwargs)

    return _init


def _settings_ignore_dotenv_files() -> None:
    """Make every Settings built in this process read no dotenv file.

    ``app.config.Settings`` declares ``SettingsConfigDict(env_file=".env")``, and
    pydantic-settings resolves that path against the working directory. A pytest
    run started in ``backend/`` therefore folded the developer's gitignored
    ``backend/.env`` (live OIDC provider config, ``PUBLIC_APP_URL``, ``LOG_LEVEL``)
    into the ``app.config.settings`` singleton, overriding the defaults this
    module establishes. That is what the eight long-standing failures in
    ``tests/test_oidc.py`` and ``tests/test_oidc_provisioning.py`` came from, and
    ``tests/test_config.py::test_settings_never_reads_a_dotenv_file`` keeps the
    property pinned.

    ``_env_file=None`` is pydantic-settings' documented opt-out, applied to
    ``BaseSettings.__init__`` so it also covers the singleton that ``app.config``
    builds at import time. This runs at conftest import, which is the earliest
    point that can reach it: pytest loads this file before any test module, and
    the import below is the first thing in the session that pulls in
    ``app.config``. Application code is untouched, a real run still reads a
    ``.env``; only this test process ignores it. Callers that name a file
    themselves keep their choice, see the dotenv-parsing assertions in
    ``tests/test_oidc_provisioning.py``.
    """
    base = pydantic_settings.BaseSettings
    base.__init__ = _without_dotenv(base.__init__)


_settings_ignore_dotenv_files()

from app.auth import encrypt_api_key, generate_api_key, get_api_key_prefix, get_password_hash, hash_api_key
from app.models import ApiKey, User, UserRole, UserSettings
from app.main import app
from app.database import get_session


@pytest.fixture(autouse=True)
def isolate_avatar_dir(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep avatar files out of the developer's real data directory."""
    monkeypatch.setattr("app.config.settings.avatars_dir", str(tmp_path / "avatars"))


@pytest.fixture(name="session")
def session_fixture() -> Generator[Session, None, None]:
    """Provide an in-memory SQLite session, isolated per test."""
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        yield session
    SQLModel.metadata.drop_all(engine)
    engine.dispose()


@pytest.fixture(name="client")
def client_fixture(session: Session) -> Generator[TestClient, None, None]:
    """Provide a TestClient with the test session injected."""
    key_plain = generate_api_key()

    user = User(
        firstname="Test",
        lastname="User",
        email="test@example.com",
        role=UserRole.admin,
        hashed_password=get_password_hash("test-password"),
    )
    session.add(user)
    session.commit()
    session.refresh(user)
    assert user.id is not None

    session.add(UserSettings(user_id=user.id, language="en"))
    session.add(
        ApiKey(
            user_id=user.id,
            key_prefix=get_api_key_prefix(key_plain),
            key_hash=hash_api_key(key_plain),
            key_encrypted=encrypt_api_key(key_plain),
            description="Test key",
        )
    )
    session.commit()

    def override_get_session() -> Generator[Session, None, None]:
        yield session

    app.dependency_overrides[get_session] = override_get_session
    # Use a real loopback address so middleware that inspects request.client
    # can be configured with ordinary IP allow lists.
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        client.headers.update({"X-API-Key": key_plain})
        yield client
    app.dependency_overrides.clear()


@pytest.fixture(name="create_user_with_key")
def create_user_with_key_fixture(session: Session):
    """Return a factory that creates a user + API key and returns ``(user, key_plain)``."""
    def _create(
        *,
        firstname: str = "User",
        lastname: str = "Example",
        email: str,
        role: UserRole = UserRole.user,
        password: str = "secret123",
    ) -> tuple[User, str]:
        key_plain = generate_api_key()
        user = User(
            firstname=firstname,
            lastname=lastname,
            email=email,
            role=role,
            hashed_password=get_password_hash(password),
        )
        session.add(user)
        session.commit()
        session.refresh(user)
        assert user.id is not None

        session.add(UserSettings(user_id=user.id, language="en"))
        session.add(
            ApiKey(
                user_id=user.id,
                key_prefix=get_api_key_prefix(key_plain),
                key_hash=hash_api_key(key_plain),
                key_encrypted=encrypt_api_key(key_plain),
                description="Primary app key",
            )
        )
        session.commit()
        return user, key_plain

    return _create


@pytest.fixture(name="invalid_settings_kwargs")
def invalid_settings_kwargs_fixture(request: Any) -> tuple[dict[str, str], str]:
    """Parametrized fixture providing ``(kwargs, expected_error_substring)`` for Settings validation."""
    return request.param
