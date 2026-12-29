"""Shared pytest fixtures for all tests."""

import os
import tempfile
import uuid
from collections.abc import Generator
from functools import wraps
from pathlib import Path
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
# surrounding shell (see _hermetic_environment). Two fields are deliberately not
# what app/config.py declares, TELEMETRY_DISABLED and DATABASE_URL, because their
# declared defaults are the wrong thing for a test run; both are forced below.
#
# The encryption key is required and no assertion depends on which value it holds,
# so it keeps a setdefault and a CI job may keep providing it.
os.environ.setdefault("API_KEY_ENCRYPTION_KEY", "test-api-key-encryption-secret")
# Telemetry must never fire during the test suite (no network, no dev-DB writes).
# Forced rather than defaulted: the declared default is false, which is the wrong
# way round for tests.
os.environ["TELEMETRY_DISABLED"] = "true"
# The database URL is forced for the same reason, and against a worse default: the
# one app/config.py declares is ``sqlite:///./data/librislog.db``, the developer's own
# library. Deleting the variable the way the policy settings above are deleted would
# leave exactly that in place, so this one is assigned. It has to reach the database
# because the suite reaches it: ``app.database`` builds its module-level engine from
# the singleton at import time, so anything that uses that engine writes wherever the
# variable pointed, which is how ``tests/test_database.py::test_create_db_and_tables``
# creates the whole schema and why the lifespan orphan sweep in ``app.main`` ran
# against the developer's library for every ``tests/test_covers.py`` fixture (it
# overrides ``require_user`` but not ``get_session``, so nothing redirects it).
# ``tests/test_config.py::test_database_url_never_resolves_to_the_developer_library``
# is the tripwire.
#
# The file lives in the system temp directory rather than the repository, and its
# name carries both this process' id (two suites can be running one checkout at a
# time) and a random suffix. An id alone is not enough, because the operating system
# hands ids out again: a run that opened a leftover file from an earlier one would
# test against that earlier run's schema, and nothing would say so, because the
# schema here arrives through ``SQLModel.metadata.create_all``, which adds missing
# tables and never changes an existing column. The session fixture at the bottom of
# this module also deletes the file when a run ends, so the temp directory does not
# fill up with libraries.
_PYTEST_DATABASE_PATH: Path = (
    Path(tempfile.gettempdir())
    / f"librislog-pytest-{os.getpid()}-{uuid.uuid4().hex[:12]}.db"
)
os.environ["DATABASE_URL"] = f"sqlite:///{_PYTEST_DATABASE_PATH}"

#: A SQLite database is three files as soon as WAL mode is on, and all three are
#: throwaways.
_DATABASE_FILE_SUFFIXES: tuple[str, ...] = ("", "-wal", "-shm")


def _remove_pytest_database() -> None:
    """Delete this run's throwaway database and its WAL siblings, if they exist.

    A leftover in the system temp directory that cannot be deleted is not worth
    failing a finished test run over, so an ``OSError`` here is simply left alone.
    """
    for suffix in _DATABASE_FILE_SUFFIXES:
        try:
            Path(f"{_PYTEST_DATABASE_PATH}{suffix}").unlink(missing_ok=True)
        except OSError:
            pass


# Before the run rather than only after it: this run must never be the one that
# inherits a database file, and the random suffix is only a probability that it
# will not.
_remove_pytest_database()

#: Environment variables that must fall back to the declared default in a test run.
#: ``ALEMBIC_DATABASE_URL`` is the override channel ``backend/alembic/env.py`` honours
#: ahead of ``settings.database_url``: every alembic run in the suite pins its own
#: scratch database, so inheriting a shell's value would quietly redirect them.
_HERMETIC_ENV_KEYS: tuple[str, ...] = ("LOG_LEVEL", "PUBLIC_APP_URL", "ALEMBIC_DATABASE_URL")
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

    ``API_KEY_ENCRYPTION_KEY``, ``TELEMETRY_DISABLED`` and ``DATABASE_URL`` are
    deliberately outside this list: the first has no declared default to fall back
    to, the second must be forced on rather than defaulted off, and the third must be
    forced at all because its declared default is the developer's own library, so
    deleting the variable is the one thing that cannot make a test run safe.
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


@pytest.fixture(autouse=True, scope="session")
def _remove_pytest_database_at_session_end() -> Generator[None, None, None]:
    """Take this run's throwaway database out of the temp directory when it ends.

    Why this exists: the forced ``DATABASE_URL`` above is a real file in the system
    temp directory, and until now nothing removed it, so every run of this suite
    left a library behind, and a machine that runs the suite the way this repository
    does accumulates them. Removing the file at session end is also what keeps the
    hazard that the random suffix in the name closes from ever mattering: an
    uncleaned file cannot be inherited by a later run if it is not there.

    A run that is killed outright (``SIGKILL``, a closed terminal) still leaves its
    file, because no in-process teardown gets to run. That one file is harmless,
    since the name it has is never used again, which is the point of the suffix.
    """
    yield
    _remove_pytest_database()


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
