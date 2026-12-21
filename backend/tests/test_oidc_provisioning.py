"""Tests for OIDC JIT provisioning, claim mapping, and group role mapping (issue #147)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from pytest import MonkeyPatch
from sqlmodel import Session, SQLModel, create_engine, select

from app.auth import get_password_hash, verify_password
from app.config import Settings, settings
from app.models import OidcLink, User, UserRole, UserSettings
from app.oidc_provisioning import (
    derive_user_names,
    email_domain_allowed,
    normalize_groups,
    parse_allowed_email_domains,
    parse_group_role_mapping,
    resolve_group_role,
)
from app.routers.oidc import _sync_role_from_groups


class FakeOidcClient:
    """Minimal stand-in for the authlib client used by the OIDC router."""

    def __init__(
        self,
        token: dict[str, Any],
        endpoint_claims: dict[str, Any] | None = None,
        *,
        endpoint_fails: bool = False,
    ) -> None:
        self._token = token
        self._endpoint_claims = endpoint_claims
        self._endpoint_fails = endpoint_fails
        self.userinfo_calls = 0

    async def authorize_access_token(self, _request: Any) -> dict[str, Any]:
        return self._token

    async def userinfo(self, **_kwargs: Any) -> dict[str, Any]:
        self.userinfo_calls += 1
        if self._endpoint_fails:
            raise RuntimeError("userinfo endpoint down")
        return self._endpoint_claims or {}


def _enable_oidc(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr("app.routers.oidc.oidc_is_enabled", lambda: True)
    monkeypatch.setattr(settings, "oidc_provider_id", "test-oidc")
    monkeypatch.setattr(settings, "oidc_provider_name", "Test SSO")


def _install_client(monkeypatch: MonkeyPatch, fake: FakeOidcClient) -> None:
    monkeypatch.setattr("app.routers.oidc.get_oidc_client", lambda: fake)


def _callback(client: TestClient) -> Any:
    return client.get("/api/oidc/callback?code=abc", follow_redirects=False)


def _is_login_error(response: Any, *needles: str) -> bool:
    if response.status_code != 302 or not response.headers["location"].startswith("/login?oidc_error="):
        return False
    location = response.headers["location"]
    return all(needle in location for needle in needles)


# ── Pure helper unit tests ─────────────────────────────────────────────────────


def test_parse_group_role_mapping_valid() -> None:
    assert parse_group_role_mapping("admins:admin,users:user") == {
        "admins": "admin",
        "users": "user",
    }
    assert parse_group_role_mapping("  LibrAdmins : ADMIN ") == {"LibrAdmins": "admin"}
    assert parse_group_role_mapping("") == {}
    # Hierarchical group names may contain colons; the role is after the last one.
    assert parse_group_role_mapping("app:admins:admin,app:users:user") == {
        "app:admins": "admin",
        "app:users": "user",
    }


@pytest.mark.parametrize(
    "raw",
    [
        "admins:superuser",
        "admins",
        ":admin",
        "a:admin,:admin",
        "a:ADMIN,user:",
        # Duplicate group names are rejected, conflicting or not.
        "admins:admin,admins:user",
        "admins:admin,admins:admin",
    ],
)
def test_parse_group_role_mapping_rejects_malformed(raw: str) -> None:
    with pytest.raises(ValueError):
        parse_group_role_mapping(raw)


def test_parse_group_role_mapping_error_wording() -> None:
    with pytest.raises(ValueError, match="must use group:role format"):
        parse_group_role_mapping("admins")


def test_parse_allowed_email_domains_and_matching() -> None:
    allowed = parse_allowed_email_domains("Example.com, sub.example.com")
    assert allowed == frozenset({"example.com", "sub.example.com"})
    assert email_domain_allowed("user@example.com", allowed)
    assert email_domain_allowed("User@EXAMPLE.com", allowed)
    # Exact match after the last @, never suffix matching.
    assert not email_domain_allowed("user@evil-example.com", allowed)
    assert not email_domain_allowed("user@notexample.com", allowed)
    assert email_domain_allowed("anything@gone@not.example", allowed) is False
    # An empty allow-list means no restriction.
    assert email_domain_allowed("user@anywhere.test", frozenset())


@pytest.mark.parametrize("raw", ["a b.com", "a@b.com", "not @allowed"])
def test_parse_allowed_email_domains_rejects_malformed(raw: str) -> None:
    with pytest.raises(ValueError):
        parse_allowed_email_domains(raw)


def test_normalize_groups_only_accepts_string_lists() -> None:
    assert normalize_groups(["admins", 5, "", "  spaced  ", None]) == ["admins", "spaced"]
    assert normalize_groups("admins") == []
    assert normalize_groups({"groups": "admins"}) == []
    assert normalize_groups(None) == []
    assert normalize_groups(42) == []


def test_resolve_group_role_precedence() -> None:
    mapping = {"g-admin": "admin", "g-user": "user"}
    assert resolve_group_role(["g-admin", "g-user"], mapping, "user") == "admin"
    assert resolve_group_role(["g-user", "other"], mapping, "admin") == "user"
    assert resolve_group_role(["other"], mapping, "user") == "user"
    assert resolve_group_role([], mapping, "admin") == "admin"
    # Unmapped groups never grant privileges on their own.
    assert resolve_group_role(["g-admin-lookalike"], mapping, "user") == "user"


def test_derive_user_names_sources() -> None:
    claims = {
        "given_name": "Ada",
        "family_name": "Lovelace",
        "name": "Ada Lovelace",
        "preferred_username": "ada",
    }
    kwargs: dict[str, Any] = {
        "name_claim": "name",
        "given_claim": "given_name",
        "family_claim": "family_name",
        "username_claim": "preferred_username",
    }
    assert derive_user_names(claims, email="a@example.com", **kwargs) == ("Ada", "Lovelace")
    # Family name only: the family name becomes the first name, not a duplicate.
    assert derive_user_names({"family_name": "Lovelace"}, email=None, **kwargs) == ("Lovelace", "")
    assert derive_user_names({"name": "Madonna"}, email=None, **kwargs) == ("Madonna", "")
    assert derive_user_names({"name": "  A   B  C "}, email=None, **kwargs) == ("A", "B C")
    assert derive_user_names({"preferred_username": "ada" * 40}, email=None, **kwargs)[0] == ("ada" * 40)[:100]
    assert derive_user_names({"preferred_username": "ada"}, email="x@example.com", **kwargs) == ("ada", "")
    assert derive_user_names({}, email="x@example.com", **kwargs) == ("x", "")
    assert derive_user_names({}, email=None, **kwargs) == ("User", "")
    # Non-string claim values are ignored, never crash.
    assert derive_user_names({"name": 7, "given_name": ["x"]}, email=None, **kwargs) == ("User", "")


# ── Settings validation (fail fast at startup) ─────────────────────────────────


@pytest.mark.parametrize(
    "kwargs",
    [
        {"oidc_default_role": "root"},
        {"oidc_default_role": ""},
        {"oidc_group_role_mapping": "admins:superuser"},
        {"oidc_group_role_mapping": "brokenpair"},
        {"oidc_group_role_mapping": "admins:admin,admins:user"},
        {"oidc_claim_sub": "  "},
        {"oidc_groups_claim": ""},
        {"oidc_allowed_email_domains": "not @allowed"},
    ],
)
def test_settings_reject_invalid_oidc_provisioning_values(kwargs: dict[str, str]) -> None:
    with pytest.raises(ValueError):
        Settings(_env_file=None, **kwargs)  # ty: ignore[invalid-argument-type]


def test_settings_accept_valid_oidc_provisioning_values() -> None:
    loaded = Settings(
        _env_file=None,
        oidc_default_role="Admin",
        oidc_group_role_mapping="admins:admin,users:user,app:admins:admin",
        oidc_allowed_email_domains="example.com",
        oidc_claim_email="http://schemas.example/email",
    )
    assert loaded.oidc_default_role == "admin"


def test_settings_warn_on_risky_oidc_defaults(caplog: pytest.LogCaptureFixture) -> None:
    """Privilege-widening combinations get a startup warning, not a hard failure."""
    import logging

    # Alembic's fileConfig call inside backup-restore disables existing app.*
    # loggers for the rest of the process; re-enable ours for this assertion
    # without hiding a real disabling (restored in finally).
    config_logger = logging.getLogger("app.config")
    was_disabled = config_logger.disabled
    config_logger.disabled = False
    try:
        with caplog.at_level(logging.WARNING, logger="app.config"):
            Settings(_env_file=None, oidc_default_role="admin")
        assert any("OIDC_DEFAULT_ROLE=admin" in record.getMessage() for record in caplog.records)

        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="app.config"):
            Settings(_env_file=None, oidc_auto_link_by_email=True, oidc_require_verified_email=False)
        assert any(
            "OIDC_REQUIRE_VERIFIED_EMAIL=false" in record.getMessage() for record in caplog.records
        )

        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="app.config"):
            Settings(_env_file=None)
        assert not any(
            "OIDC_DEFAULT_ROLE=admin" in record.getMessage() for record in caplog.records
        )
        assert not any(
            "OIDC_REQUIRE_VERIFIED_EMAIL=false" in record.getMessage() for record in caplog.records
        )
    finally:
        config_logger.disabled = was_disabled


def test_jit_flags_default_off() -> None:
    """Fail-closed defaults: upgrading an existing deployment changes nothing."""
    defaults = Settings(_env_file=None)
    assert defaults.oidc_auto_create_users is False
    assert defaults.oidc_auto_link_by_email is False
    assert defaults.oidc_require_verified_email is True
    assert defaults.oidc_group_mapping_enabled is False
    assert defaults.oidc_group_role_mapping == ""
    assert defaults.oidc_default_role == "user"
    assert defaults.oidc_allowed_email_domains == ""
    assert defaults.oidc_claim_sub == "sub"
    assert defaults.oidc_claim_email == "email"
    assert defaults.oidc_claim_name == "name"
    assert defaults.oidc_claim_username == "preferred_username"
    assert defaults.oidc_claim_given_name == "given_name"
    assert defaults.oidc_claim_family_name == "family_name"
    assert defaults.oidc_groups_claim == "groups"


# ── Callback: JIT user creation ────────────────────────────────────────────────


def test_callback_creates_user_when_auto_create_enabled(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {
            "userinfo": {
                "sub": "new-sub",
                "email": "New@Example.com",
                "email_verified": True,
                "given_name": "New",
                "family_name": "Person",
            }
        }
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert response.status_code == 302
    assert response.headers["location"] == "/auth/oidc/callback"
    user = session.exec(select(User).where(User.email == "new@example.com")).first()
    assert user is not None
    assert user.firstname == "New"
    assert user.lastname == "Person"
    assert user.role == UserRole.user
    assert user.id is not None
    assert session.exec(select(UserSettings).where(UserSettings.user_id == user.id)).first() is not None
    link = session.exec(select(OidcLink).where(OidcLink.user_id == user.id)).first()
    assert link is not None
    assert link.provider_id == "test-oidc"
    assert link.oidc_sub == "new-sub"
    assert link.oidc_email == "new@example.com"


def test_callback_rejects_unlinked_when_jit_defaults_off(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    fake = FakeOidcClient({"userinfo": {"sub": "unknown-sub", "email": "who@example.com", "email_verified": True}})
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert _is_login_error(response, "not+linked")
    assert session.exec(select(User).where(User.email == "who@example.com")).first() is None


def test_callback_auto_create_refuses_existing_email_when_link_disabled(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {"userinfo": {"sub": "dupe-sub", "email": "Test@Example.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert _is_login_error(response, "already+belongs")


def test_callback_jit_user_has_no_local_password(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {"userinfo": {"sub": "pw-sub", "email": "pw@example.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    user = session.exec(select(User).where(User.email == "pw@example.com")).first()
    assert user is not None
    # The empty hash is the SSO-only marker: nothing can be verified against it.
    assert user.hashed_password == ""
    for guess in ("pw", "pw@example.com", "password", ""):
        assert not verify_password(guess, user.hashed_password)


def test_verify_password_rejects_empty_hash_without_raising() -> None:
    """An account without a local password declines every password, cleanly."""
    assert verify_password("pw", "") is False
    assert verify_password("", "") is False


def test_sso_only_account_cannot_log_in_with_a_password(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    """Password login stays closed for a provisioned account until one is set."""
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {"userinfo": {"sub": "login-sub", "email": "sso-only@example.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    for guess in ("", "sso-only@example.com", "anything"):
        response = client.post(
            "/api/auth/login",
            json={"email": "sso-only@example.com", "password": guess},
        )
        assert response.status_code == 401

    # An administrator (or the owner through the profile form) setting a real
    # password is what opens the door again.
    user = session.exec(select(User).where(User.email == "sso-only@example.com")).first()
    assert user is not None
    user.hashed_password = get_password_hash("Str0ngPassw0rd!")
    session.add(user)
    session.commit()

    response = client.post(
        "/api/auth/login",
        json={"email": "sso-only@example.com", "password": "Str0ngPassw0rd!"},
    )
    assert response.status_code == 200


def test_callback_auto_create_requires_email_when_enabled(
    client: TestClient, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient({"userinfo": {"sub": "no-email-sub"}})
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert _is_login_error(response, "did+not+provide+an+email")


def test_callback_rejects_missing_or_invalid_sub(
    client: TestClient, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    for claims in ({}, {"sub": "   "}, {"sub": 42}):
        fake = FakeOidcClient({"userinfo": claims})
        _install_client(monkeypatch, fake)
        response = _callback(client)
        assert _is_login_error(response, "missing+subject"), claims


# ── Callback: email auto-link ──────────────────────────────────────────────────


def _make_plain_user(create_user_with_key: Any, email: str) -> User:
    user, _key = create_user_with_key(email=email, role=UserRole.user)
    return user


def test_callback_auto_links_by_verified_email(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_link_by_email", True)
    user = _make_plain_user(create_user_with_key, "match@example.com")
    fake = FakeOidcClient(
        {"userinfo": {"sub": "link-sub", "email": "Match@Example.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert response.headers["location"] == "/auth/oidc/callback"
    session.refresh(user)
    link = session.exec(select(OidcLink).where(OidcLink.user_id == user.id)).first()
    assert link is not None
    assert link.oidc_sub == "link-sub"
    assert len(session.exec(select(User).where(User.email == "match@example.com")).all()) == 1


@pytest.mark.parametrize("verified", [False, "true", "True", 1, None])
def test_callback_auto_link_requires_strict_verified_email(
    client: TestClient,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
    verified: Any,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_link_by_email", True)
    _make_plain_user(create_user_with_key, "unverified@example.com")
    claims: dict[str, Any] = {"sub": "u-sub", "email": "unverified@example.com"}
    if verified is not None:
        claims["email_verified"] = verified
    fake = FakeOidcClient({"userinfo": claims})
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert _is_login_error(response, "not+verified")


def test_callback_auto_link_allowed_when_verified_requirement_off(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_link_by_email", True)
    monkeypatch.setattr(settings, "oidc_require_verified_email", False)
    user = _make_plain_user(create_user_with_key, "plainmail@example.com")
    fake = FakeOidcClient({"userinfo": {"sub": "plain-sub", "email": "plainmail@example.com"}})
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert response.headers["location"] == "/auth/oidc/callback"
    assert session.exec(select(OidcLink).where(OidcLink.user_id == user.id)).first() is not None


def test_callback_auto_link_refused_when_target_already_linked(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_link_by_email", True)
    user = _make_plain_user(create_user_with_key, "taken-link@example.com")
    assert user.id is not None
    session.add(OidcLink(user_id=user.id, provider_id="test-oidc", oidc_sub="original-sub"))
    session.commit()
    fake = FakeOidcClient(
        {"userinfo": {"sub": "attacker-sub", "email": "taken-link@example.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert _is_login_error(response, "already+linked+to+a+different")
    link = session.exec(select(OidcLink).where(OidcLink.user_id == user.id)).first()
    assert link is not None
    assert link.oidc_sub == "original-sub"


def test_callback_existing_identity_wins_over_email_match(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    """A known (provider_id, sub) link is used even when the email matches someone else."""
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_link_by_email", True)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    owner = _make_plain_user(create_user_with_key, "owner@example.com")
    other = _make_plain_user(create_user_with_key, "other@example.com")
    assert owner.id is not None and other.id is not None
    session.add(OidcLink(user_id=owner.id, provider_id="test-oidc", oidc_sub="stable-sub"))
    session.commit()
    fake = FakeOidcClient(
        {"userinfo": {"sub": "stable-sub", "email": "other@example.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert response.headers["location"] == "/auth/oidc/callback"
    assert session.exec(select(OidcLink).where(OidcLink.user_id == other.id)).first() is None
    assert session.exec(select(User).where(User.email == "other@example.com")).all() != []


# ── Callback: email domain restriction ─────────────────────────────────────────


@pytest.mark.parametrize("email", ["new@evil-example.com", "new@other.org"])
def test_callback_domain_not_allowed_rejects_create(
    client: TestClient,
    session: Session,
    monkeypatch: MonkeyPatch,
    email: str,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    monkeypatch.setattr(settings, "oidc_allowed_email_domains", "example.com")
    fake = FakeOidcClient({"userinfo": {"sub": "dom-sub", "email": email, "email_verified": True}})
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert _is_login_error(response, "domain+is+not+allowed")
    assert session.exec(select(User).where(User.email == email)).first() is None


def test_callback_domain_allowed_matches_case_insensitively(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    monkeypatch.setattr(settings, "oidc_allowed_email_domains", "Example.com, OTHER.example")
    fake = FakeOidcClient(
        {"userinfo": {"sub": "dom-ok", "email": "New@EXAMPLE.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert response.headers["location"] == "/auth/oidc/callback"
    assert session.exec(select(User).where(User.email == "new@example.com")).first() is not None


def test_callback_domain_not_allowed_rejects_auto_link(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_link_by_email", True)
    monkeypatch.setattr(settings, "oidc_allowed_email_domains", "good.example")
    user = _make_plain_user(create_user_with_key, "person@evil-good.example")
    fake = FakeOidcClient(
        {"userinfo": {"sub": "dom-link", "email": "person@evil-good.example", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert _is_login_error(response, "domain+is+not+allowed")
    assert session.exec(select(OidcLink).where(OidcLink.user_id == user.id)).first() is None


# ── Callback: group role mapping ───────────────────────────────────────────────


def _enable_group_mapping(monkeypatch: MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "oidc_group_mapping_enabled", True)
    monkeypatch.setattr(settings, "oidc_group_role_mapping", "libris-admins:admin,libris-users:user")


@pytest.mark.parametrize(
    ("groups", "expected_role"),
    [
        (["libris-admins"], "admin"),
        (["libris-users", "unmapped"], "user"),
        (["no-mapping-here"], "user"),
    ],
)
def test_callback_group_mapping_on_create(
    client: TestClient,
    session: Session,
    monkeypatch: MonkeyPatch,
    groups: list[str],
    expected_role: str,
) -> None:
    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {
            "userinfo": {
                "sub": f"grp-{expected_role}-{len(groups)}",
                "email": f"grp-{abs(hash(tuple(groups)))}@example.com",
                "email_verified": True,
                "groups": groups,
            }
        }
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    emails = [user.email for user in session.exec(select(User)).all()]
    new_user = [user for user in session.exec(select(User)).all() if user.email.startswith("grp-")]
    assert new_user, emails
    assert new_user[0].role == UserRole(expected_role)


def test_callback_malformed_group_claim_grants_no_privileges(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {
            "userinfo": {
                "sub": "malformed-groups",
                "email": "malformed@example.com",
                "email_verified": True,
                "groups": "libris-admins",  # a string, not a list
            }
        }
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    user = session.exec(select(User).where(User.email == "malformed@example.com")).first()
    assert user is not None
    assert user.role == UserRole.user


def test_callback_group_mapping_syncs_role_on_login(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)
    # The fixture user is an admin and the second admin, so demoting this
    # promoted user is safe.
    user = _make_plain_user(create_user_with_key, "promote@example.com")
    assert user.id is not None
    session.add(OidcLink(user_id=user.id, provider_id="test-oidc", oidc_sub="sync-sub"))
    session.commit()
    fake = FakeOidcClient({"userinfo": {"sub": "sync-sub", "groups": ["libris-admins"]}})
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    session.refresh(user)
    assert user.role == UserRole.admin

    # Losing the group demotes again (the fixture admin still exists).
    fake._token = {"userinfo": {"sub": "sync-sub", "groups": []}}
    assert _callback(client).status_code == 302
    session.refresh(user)
    assert user.role == UserRole.user


def test_callback_group_mapping_never_demotes_last_admin(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)
    me = client.get("/api/auth/me").json()
    session.add(OidcLink(user_id=me["id"], provider_id="test-oidc", oidc_sub="solo-admin"))
    session.commit()
    fake = FakeOidcClient({"userinfo": {"sub": "solo-admin", "groups": []}})
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    admin = session.exec(select(User).where(User.email == "test@example.com")).first()
    assert admin is not None
    assert admin.role == UserRole.admin


# ── Callback: custom claim names and userinfo endpoint fallback ────────────────


def test_callback_custom_claim_names(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    monkeypatch.setattr(settings, "oidc_claim_sub", "sso_user_id")
    monkeypatch.setattr(settings, "oidc_claim_email", "http://schemas.example/mail")
    monkeypatch.setattr(settings, "oidc_claim_given_name", "first")
    monkeypatch.setattr(settings, "oidc_claim_family_name", "last")
    fake = FakeOidcClient(
        {
            "userinfo": {
                "sso_user_id": "custom-1",
                "http://schemas.example/mail": "custom@example.com",
                "email_verified": True,
                "first": "Custom",
                "last": "Claim",
            }
        }
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    user = session.exec(select(User).where(User.email == "custom@example.com")).first()
    assert user is not None
    assert (user.firstname, user.lastname) == ("Custom", "Claim")
    link = session.exec(select(OidcLink).where(OidcLink.user_id == user.id)).first()
    assert link is not None
    assert link.oidc_sub == "custom-1"


def test_callback_custom_sub_claim_ignores_standard_sub(
    client: TestClient, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    monkeypatch.setattr(settings, "oidc_claim_sub", "sso_user_id")
    fake = FakeOidcClient({"userinfo": {"sub": "standard-but-unused", "email": "x@example.com"}})
    _install_client(monkeypatch, fake)

    assert _is_login_error(_callback(client), "missing+subject")


def test_callback_falls_back_to_userinfo_endpoint(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    """Attribute claims absent from the ID token are fetched from the endpoint."""
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {"access_token": "atk", "userinfo": {"sub": "fallback-1"}},
        endpoint_claims={"email": "fallback@example.com", "email_verified": True, "name": "Fall Back"},
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    user = session.exec(select(User).where(User.email == "fallback@example.com")).first()
    assert user is not None
    assert (user.firstname, user.lastname) == ("Fall", "Back")


def test_callback_endpoint_never_overrides_id_token_claims(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {
            "access_token": "atk",
            "userinfo": {"sub": "override-1", "email": "real@example.com", "email_verified": True},
        },
        endpoint_claims={"email": "attacker@example.com"},
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    assert session.exec(select(User).where(User.email == "real@example.com")).first() is not None
    assert session.exec(select(User).where(User.email == "attacker@example.com")).first() is None


def test_callback_userinfo_endpoint_failure_does_not_break_login(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_link_by_email", True)
    user = _make_plain_user(create_user_with_key, "resilient@example.com")
    # access_token present and name claims missing, so the failing userinfo
    # endpoint call is really exercised on this path.
    fake = FakeOidcClient(
        {
            "access_token": "atk",
            "userinfo": {"sub": "res-sub", "email": "resilient@example.com", "email_verified": True},
        },
        endpoint_fails=True,
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert response.headers["location"] == "/auth/oidc/callback"
    assert session.exec(select(OidcLink).where(OidcLink.user_id == user.id)).first() is not None
    # The failure branch really ran: the endpoint was attempted exactly once.
    assert fake.userinfo_calls == 1


def test_callback_fallback_email_not_verified_still_rejected(
    client: TestClient,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_link_by_email", True)
    _make_plain_user(create_user_with_key, "falsified@example.com")
    fake = FakeOidcClient(
        {"access_token": "atk", "userinfo": {"sub": "fv-sub"}},
        endpoint_claims={"email": "falsified@example.com", "email_verified": "true"},
    )
    _install_client(monkeypatch, fake)

    assert _is_login_error(_callback(client), "not+verified")


# ── Concurrency safety: link conflicts and last-admin protection ───────────────


def _seed_link(session: Session, user_id: int, sub: str, provider: str = "test-oidc") -> None:
    session.add(OidcLink(user_id=user_id, provider_id=provider, oidc_sub=sub))
    session.commit()


def test_callback_jit_create_rolls_back_on_link_sub_conflict(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    """A colliding OidcLink.oidc_sub at commit time leaves no orphan rows."""
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    other, _key = create_user_with_key(email="other-provider-owner@example.com")
    assert other.id is not None
    # Same sub under a different provider: invisible to our provider-keyed
    # lookup but still colliding with the globally unique oidc_sub column.
    _seed_link(session, other.id, "clash-sub", provider="other-provider")
    users_before = len(session.exec(select(User)).all())
    settings_before = len(session.exec(select(UserSettings)).all())
    fake = FakeOidcClient(
        {"userinfo": {"sub": "clash-sub", "email": "phantom@example.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert _is_login_error(response, "already+belongs")
    assert response.status_code == 302
    # Single transaction: no orphan User, no orphan UserSettings, no link.
    assert session.exec(select(User).where(User.email == "phantom@example.com")).first() is None
    assert len(session.exec(select(User)).all()) == users_before
    assert len(session.exec(select(UserSettings)).all()) == settings_before
    assert len(session.exec(select(OidcLink)).all()) == 1


def test_callback_auto_link_conflict_returns_friendly_redirect(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_link_by_email", True)
    target = _make_plain_user(create_user_with_key, "conflict@example.com")
    other, _key = create_user_with_key(email="other-holder@example.com")
    assert other.id is not None
    _seed_link(session, other.id, "clash-sub2", provider="other-provider")
    fake = FakeOidcClient(
        {"userinfo": {"sub": "clash-sub2", "email": "conflict@example.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    response = _callback(client)

    assert response.status_code == 302
    assert "already+linked" in response.headers["location"]
    assert target.id is not None
    assert session.exec(select(OidcLink).where(OidcLink.user_id == target.id)).first() is None


def test_link_callback_integrity_error_rolls_back_cleanly(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    """A colliding link during oidc_link_callback rolls back without a 500."""
    _enable_oidc(monkeypatch)
    other, _key = create_user_with_key(email="link-holder@example.com")
    assert other.id is not None
    _seed_link(session, other.id, "link-clash", provider="other-provider")
    links_before = len(session.exec(select(OidcLink)).all())
    me = client.get("/api/auth/me").json()

    start = client.post("/api/oidc/link")
    assert start.status_code == 200
    fake = FakeOidcClient({"userinfo": {"sub": "link-clash", "email": "whoever@example.com"}})
    _install_client(monkeypatch, fake)

    callback = client.get("/api/oidc/link-callback?code=abc", follow_redirects=False)

    assert callback.status_code == 302
    location = callback.headers["location"]
    assert location.startswith("/auth/oidc/link-callback?error=")
    assert "just+linked" in location
    # Clean rollback: no partial link row for the current user, seed untouched.
    assert session.exec(select(OidcLink).where(OidcLink.user_id == me["id"])).first() is None
    assert len(session.exec(select(OidcLink)).all()) == links_before


def test_group_mapping_concurrent_demotion_keeps_one_admin(
    tmp_path: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    """Two threads demote the only two admins at once; one always stays admin.

    Runs against a real file-based SQLite database in WAL mode with a shared
    barrier, so both demotions race for real instead of only looking
    sequential. The atomic conditional UPDATE guarantees at least one admin
    survives no matter which thread wins the race.
    """
    import threading

    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)

    engine = create_engine(
        f"sqlite:///{tmp_path / 'role-race.db'}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    with engine.connect() as conn:
        conn.exec_driver_sql("PRAGMA journal_mode=WAL")
        conn.commit()
    SQLModel.metadata.create_all(engine)

    with Session(engine) as setup:
        for name in ("race-a", "race-b"):
            setup.add(
                User(
                    firstname=name,
                    lastname="Race",
                    email=f"{name}@race.example",
                    role=UserRole.admin,
                    hashed_password="not-used",
                )
            )
        setup.commit()

    barrier = threading.Barrier(2)
    errors: list[BaseException] = []

    def demote(email: str) -> None:
        try:
            with Session(engine) as thread_session:
                user = thread_session.exec(select(User).where(User.email == email)).one()
                barrier.wait(timeout=30)
                _sync_role_from_groups(thread_session, user, {"sub": f"sub-{email}", "groups": []})
        except BaseException as exc:  # noqa: BLE001 - re-raised in the main thread
            errors.append(exc)

    threads = [
        threading.Thread(target=demote, args=(f"race-{suffix}@race.example",))
        for suffix in ("a", "b")
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)
        assert not thread.is_alive()
    assert errors == []

    with Session(engine) as check:
        remaining_admins = check.exec(select(User).where(User.role == UserRole.admin)).all()
        assert len(remaining_admins) >= 1
    engine.dispose()


def test_group_mapping_two_admins_never_leaves_zero_admins(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    """Sequential demotions of two admins still leave one admin standing."""
    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)
    # Remove the fixture admin so exactly two admins exist for this test.
    fixture_admin = session.exec(select(User).where(User.email == "test@example.com")).first()
    assert fixture_admin is not None
    fixture_admin.role = UserRole.user
    session.add(fixture_admin)
    session.commit()
    admin_a = _make_plain_user(create_user_with_key, "admin-a@example.com")
    admin_b = _make_plain_user(create_user_with_key, "admin-b@example.com")
    for admin in (admin_a, admin_b):
        assert admin.id is not None
        admin.role = UserRole.admin
        session.add(admin)
    session.commit()
    _seed_link(session, admin_a.id, "admin-a-sub")
    _seed_link(session, admin_b.id, "admin-b-sub")

    # Both lose the admin group; the first demotion runs, the second hits the
    # last-admin guard that now sees the other demotion already committed.
    _install_client(monkeypatch, FakeOidcClient({"userinfo": {"sub": "admin-a-sub", "groups": []}}))
    assert _callback(client).status_code == 302
    _install_client(monkeypatch, FakeOidcClient({"userinfo": {"sub": "admin-b-sub", "groups": []}}))
    assert _callback(client).status_code == 302

    session.refresh(admin_a)
    session.refresh(admin_b)
    assert admin_a.role == UserRole.user
    assert admin_b.role == UserRole.admin
    remaining = session.exec(select(User).where(User.role == UserRole.admin)).all()
    assert len(remaining) >= 1


# ── Role sync only with a present groups claim ─────────────────────────────────


def _seed_linked_admin(session: Session, create_user_with_key: Any, email: str, sub: str) -> User:
    admin, _key = create_user_with_key(email=email, role=UserRole.admin)
    assert admin.id is not None
    _seed_link(session, admin.id, sub)
    return admin


def test_group_mapping_absent_claim_skips_sync_when_userinfo_fails(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    """A transient userinfo failure must not demote an existing admin."""
    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)
    admin = _seed_linked_admin(session, create_user_with_key, "keep-admin@example.com", "keep-sub")
    fake = FakeOidcClient(
        {"access_token": "atk", "userinfo": {"sub": "keep-sub"}},
        endpoint_fails=True,
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    session.refresh(admin)
    assert admin.role == UserRole.admin


def test_group_mapping_absent_claim_skips_sync_when_provider_omits_claim(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    """No groups claim in the ID token or the userinfo response: role untouched."""
    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)
    admin = _seed_linked_admin(session, create_user_with_key, "silent-admin@example.com", "silent-sub")
    fake = FakeOidcClient(
        {"access_token": "atk", "userinfo": {"sub": "silent-sub"}},
        endpoint_claims={},
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    session.refresh(admin)
    assert admin.role == UserRole.admin


def test_group_mapping_empty_list_syncs_down_with_other_admin(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    """An explicitly present empty groups list DOES sync the role down."""
    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)
    admin = _seed_linked_admin(session, create_user_with_key, "demote-me@example.com", "demote-sub")
    fake = FakeOidcClient({"userinfo": {"sub": "demote-sub", "groups": []}})
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    session.refresh(admin)
    # The fixture admin (test@example.com) still exists, so this is safe.
    assert admin.role == UserRole.user


def test_group_mapping_groups_arrive_via_userinfo_fallback(
    client: TestClient,
    session: Session,
    create_user_with_key: Any,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    _enable_group_mapping(monkeypatch)
    user = _make_plain_user(create_user_with_key, "fallback-role@example.com")
    assert user.id is not None
    _seed_link(session, user.id, "fb-role-sub")
    fake = FakeOidcClient(
        {"access_token": "atk", "userinfo": {"sub": "fb-role-sub"}},
        endpoint_claims={"groups": ["libris-admins"]},
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    session.refresh(user)
    assert user.role == UserRole.admin


def test_callback_sub_only_in_userinfo_is_rejected(
    client: TestClient, monkeypatch: MonkeyPatch
) -> None:
    """The identity claim is never taken from the userinfo endpoint."""
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {"access_token": "atk", "userinfo": {"email": "sneaky@example.com"}},
        endpoint_claims={"sub": "endpoint-sub", "email": "sneaky@example.com", "email_verified": True},
    )
    _install_client(monkeypatch, fake)

    assert _is_login_error(_callback(client), "missing+subject")


def test_callback_default_role_admin_on_create(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    monkeypatch.setattr(settings, "oidc_default_role", "admin")
    fake = FakeOidcClient(
        {"userinfo": {"sub": "admin-default-sub", "email": "admin-default@example.com", "email_verified": True}}
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    user = session.exec(select(User).where(User.email == "admin-default@example.com")).first()
    assert user is not None
    assert user.role == UserRole.admin


def test_callback_jit_family_name_only_user(
    client: TestClient, session: Session, monkeypatch: MonkeyPatch
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_auto_create_users", True)
    fake = FakeOidcClient(
        {
            "userinfo": {
                "sub": "family-only-sub",
                "email": "family-only@example.com",
                "email_verified": True,
                "family_name": " Lovelace ",
            }
        }
    )
    _install_client(monkeypatch, fake)

    assert _callback(client).status_code == 302

    user = session.exec(select(User).where(User.email == "family-only@example.com")).first()
    assert user is not None
    assert (user.firstname, user.lastname) == ("Lovelace", "")


# ── Link flow uses the configured claim names ──────────────────────────────────


def test_link_callback_stores_mapped_claims(
    client: TestClient,
    session: Session,
    monkeypatch: MonkeyPatch,
) -> None:
    _enable_oidc(monkeypatch)
    monkeypatch.setattr(settings, "oidc_claim_email", "custom_mail")
    monkeypatch.setattr(settings, "oidc_claim_name", "custom_name")
    start = client.post("/api/oidc/link")
    assert start.status_code == 200
    fake = FakeOidcClient(
        {"userinfo": {"sub": "map-sub", "custom_mail": "Mapped@Example.com", "custom_name": "Mapped Name"}}
    )
    _install_client(monkeypatch, fake)

    callback = client.get("/api/oidc/link-callback?code=abc", follow_redirects=False)

    assert callback.status_code == 302
    assert callback.headers["location"] == "/auth/oidc/link-callback?status=success"
    me = client.get("/api/auth/me").json()
    link = session.exec(select(OidcLink).where(OidcLink.user_id == me["id"])).first()
    assert link is not None
    assert link.oidc_email == "mapped@example.com"
    assert link.oidc_name == "Mapped Name"
