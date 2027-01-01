"""Single sign-on flow tests that run the real authlib client against a fake issuer.

Why this file exists: every other OIDC test in this suite replaces
``app.routers.oidc.get_oidc_client`` with a hand written fake, so no authlib code
runs during a test run at all. That is exactly the blind spot that makes an authlib
or FastAPI upgrade able to break single sign-on silently. These tests keep the real
``StarletteOAuth2App``, the real discovery fetch, the real token exchange, the real
JWKS fetch and the real signature and claim validation, and replace only the
network: ``StarletteOAuth2App.client_cls`` (authlib/integrations/starlette_client/
apps.py:92) is monkeypatched with a subclass of the real ``AsyncOAuth2Client`` that
injects ``transport=httpx.MockTransport(handler)``, which is the one channel both
``_get_session`` (base_client/sync_app.py:285) and ``_get_oauth_client``
(base_client/sync_app.py:329) build their HTTP client through. ``transport`` is a
legal client kwarg because it is listed in ``HTTPX_CLIENT_KWARGS``
(integrations/httpx_client/utils.py:23). No application code is edited to get there,
no dependency is added, and nothing reaches the network.

Anti-vacuity construction, which is the point of the file's shape: a fake issuer
that always refused would pass every negative test here. So the happy path and all
seven refusal cases get their ID token from one single factory, ``_id_token``, which
builds the token authlib accepts and takes the nonce authlib generated for that very
run as its only required argument. Each negative test overrides exactly one of the
keys listed in ``_TOKEN_KEYS`` and nothing else, so that key is by construction the
only difference between a token that passes and the token under test, and the
refusal can only come from it. Each negative test then asserts the app's real
failure shape (the redirect to ``/login?oidc_error=...``) and that neither a new
user nor an ``OidcLink`` row appeared.

Everything below is fixture data: the issuer host name uses the reserved ``.invalid``
TLD, and the client id, client secret, subject and email are made up.
"""

import base64
import json
import time
from collections.abc import Callable, Iterator
from typing import Any
from urllib.parse import parse_qsl, urlparse

import httpx
import pytest
from authlib.integrations.httpx_client import AsyncOAuth2Client
from authlib.integrations.starlette_client import StarletteOAuth2App
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from fastapi.testclient import TestClient
from pytest import MonkeyPatch
from sqlmodel import Session, func, select

import app.oidc as oidc_module
import app.routers.oidc as oidc_router
from app.config import settings
from app.models import OidcLink, User

# ── Fixture data for the fake issuer ──────────────────────────────────────────

ISSUER = "https://sso.test.invalid"
WELL_KNOWN_URL = f"{ISSUER}/.well-known/openid-configuration"
CLIENT_ID = "librislog-fixture-client"
CLIENT_SECRET = "librislog-fixture-client-secret"
PROVIDER_ID = "fixture-oidc"
FIXTURE_SUB = "fixture-subject-42"
FIXTURE_EMAIL = "sso-user@example.com"

DISCOVERY_PATH = "/.well-known/openid-configuration"
TOKEN_PATH = "/token"
JWKS_PATH = "/jwks"
USERINFO_PATH = "/userinfo"

#: The three keys this module generates at import time. Only ``KEY_PRIMARY`` is
#: published by the fake issuer at first, ``KEY_ROTATED`` stands for a provider
#: that rotated its signing key, and ``KEY_UNTRUSTED`` signs a token nobody
#: published a key for, which is how the wrong signature case is built.
KEY_PRIMARY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
KEY_ROTATED = rsa.generate_private_key(public_exponent=65537, key_size=2048)
KEY_UNTRUSTED = rsa.generate_private_key(public_exponent=65537, key_size=2048)
KID_PRIMARY = "fixture-key-a"
KID_ROTATED = "fixture-key-b"


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _public_jwk(key: rsa.RSAPrivateKey, kid: str) -> dict[str, str]:
    numbers = key.public_key().public_numbers()
    return {
        "kty": "RSA",
        "use": "sig",
        "alg": "RS256",
        "kid": kid,
        "n": _b64url(numbers.n.to_bytes((numbers.n.bit_length() + 7) // 8, "big")),
        "e": _b64url(numbers.e.to_bytes((numbers.e.bit_length() + 7) // 8, "big")),
    }


JWKS_PRIMARY: dict[str, Any] = {"keys": [_public_jwk(KEY_PRIMARY, KID_PRIMARY)]}
JWKS_ROTATED: dict[str, Any] = {
    "keys": [_public_jwk(KEY_PRIMARY, KID_PRIMARY), _public_jwk(KEY_ROTATED, KID_ROTATED)]
}

#: The claims of the token authlib accepts. ``iat`` and ``exp`` are filled in per
#: call so a test run never trips over a stale ``exp``.
_CLAIM_DEFAULTS: dict[str, Any] = {
    "iss": ISSUER,
    "aud": CLIENT_ID,
    "sub": FIXTURE_SUB,
    "iat": None,
    "exp": None,
    "email": FIXTURE_EMAIL,
    "email_verified": True,
    "name": "Fixture User",
    "given_name": "Fixture",
    "family_name": "User",
}

#: Every key ``_id_token`` accepts. An override outside this set is a typo in a
#: test, and it raises instead of quietly becoming an extra claim.
_TOKEN_KEYS = frozenset(_CLAIM_DEFAULTS) | {"nonce", "signing_key", "kid"}

TOKEN_LIFETIME_SECONDS = 3600

#: The userinfo document the fake issuer serves by default. Its ``sub`` has to
#: match the ID token or authlib refuses the whole response
#: (base_client/sync_openid.py:113), so the happy path needs a matching one.
DEFAULT_USERINFO: dict[str, Any] = {
    "sub": FIXTURE_SUB,
    "email": FIXTURE_EMAIL,
    "email_verified": True,
    "name": "Fixture User",
    "given_name": "Fixture",
    "family_name": "User",
    "preferred_username": "fixtureuser",
}


def _sign_rs256(claims: dict[str, Any], key: rsa.RSAPrivateKey, kid: str) -> str:
    """Sign *claims* the way an OpenID provider does: RS256 over the JWS header."""
    header = {"alg": "RS256", "typ": "JWT", "kid": kid}
    segments = [
        _b64url(json.dumps(header, separators=(",", ":")).encode("ascii")),
        _b64url(json.dumps(claims, separators=(",", ":")).encode("utf-8")),
    ]
    signature = key.sign(
        ".".join(segments).encode("ascii"),
        padding.PKCS1v15(),
        hashes.SHA256(),
    )
    segments.append(_b64url(signature))
    return ".".join(segments)


def _id_token(authlib_nonce: str, **overrides: Any) -> str:
    """Build the one ID token this file uses, with at most one thing broken.

    ``authlib_nonce`` is the nonce authlib put in the authorize URL for this run,
    so the token it returns is the one the real client accepts. Every key named in
    ``_TOKEN_KEYS`` may be overridden, and overriding a claim with ``None`` leaves
    that claim out of the token entirely, which is how a test models a provider
    that did not send it. Tests other than the happy path pass exactly one
    override, so that override is the only difference between an accepted token
    and the token under test.
    """
    unknown = set(overrides) - _TOKEN_KEYS
    if unknown:
        raise TypeError(f"_id_token got unknown override(s): {sorted(unknown)}")

    now = int(time.time())
    claims: dict[str, Any] = dict(_CLAIM_DEFAULTS)
    claims["iat"] = now
    claims["exp"] = now + TOKEN_LIFETIME_SECONDS
    claims["nonce"] = authlib_nonce

    signing_key: rsa.RSAPrivateKey = KEY_PRIMARY
    kid = KID_PRIMARY
    for name, value in overrides.items():
        if name == "signing_key":
            signing_key = value
        elif name == "kid":
            kid = value
        elif value is None:
            del claims[name]
        else:
            claims[name] = value

    return _sign_rs256(claims, signing_key, kid)


class FakeIssuer:
    """Answers every request the real authlib client makes, and records them.

    ``id_token`` is filled in by a test once the authlib generated nonce is known,
    because the token has to carry it. ``jwks_documents`` is a sequence so a test
    can model a key rotation: the first entry is served to the first JWKS request,
    the next entry to the next one, and the last entry from then on.
    """

    def __init__(self) -> None:
        self.metadata_issuer = ISSUER
        self.id_token: str | None = None
        self.jwks_documents: list[dict[str, Any]] = [JWKS_PRIMARY]
        self.userinfo: dict[str, Any] = dict(DEFAULT_USERINFO)
        self.calls: list[str] = []
        self.jwks_calls = 0
        self.userinfo_calls = 0

    @property
    def paths(self) -> list[str]:
        """The path of every outbound call, in the order authlib made them."""
        return [call.split(" ", 1)[1] for call in self.calls]

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.calls.append(f"{request.method} {path}")

        if path == DISCOVERY_PATH:
            return httpx.Response(
                200,
                json={
                    "issuer": self.metadata_issuer,
                    "authorization_endpoint": f"{ISSUER}/authorize",
                    "token_endpoint": f"{ISSUER}/token",
                    "jwks_uri": f"{ISSUER}/jwks",
                    "userinfo_endpoint": f"{ISSUER}/userinfo",
                    "response_types_supported": ["code"],
                    "grant_types_supported": ["authorization_code"],
                    "subject_types_supported": ["public"],
                    "id_token_signing_alg_values_supported": ["RS256"],
                    "scopes_supported": ["openid", "email", "profile"],
                    "token_endpoint_auth_methods_supported": ["client_secret_basic"],
                },
            )

        if path == TOKEN_PATH:
            if self.id_token is None:
                return httpx.Response(400, json={"error": "invalid_grant"})
            return httpx.Response(
                200,
                json={
                    "access_token": "fixture-access-token",
                    "token_type": "Bearer",
                    "expires_in": TOKEN_LIFETIME_SECONDS,
                    "scope": "openid email profile",
                    "id_token": self.id_token,
                },
            )

        if path == JWKS_PATH:
            document = self.jwks_documents[min(self.jwks_calls, len(self.jwks_documents) - 1)]
            self.jwks_calls += 1
            return httpx.Response(200, json=document)

        if path == USERINFO_PATH:
            self.userinfo_calls += 1
            return httpx.Response(200, json=self.userinfo)

        return httpx.Response(404, json={"error": "unsupported_operation", "path": path})


# ── Wiring the fake issuer into the real authlib client ───────────────────────

ORIGINAL_CLIENT_CLS = StarletteOAuth2App.client_cls


def _mock_transport_client_class(
    handler: Callable[[httpx.Request], httpx.Response],
) -> type[AsyncOAuth2Client]:
    """Return a real ``AsyncOAuth2Client`` whose transport is the fake issuer."""

    class MockTransportOAuth2Client(AsyncOAuth2Client):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            kwargs.setdefault("transport", httpx.MockTransport(handler))
            super().__init__(*args, **kwargs)

    return MockTransportOAuth2Client


def _configure_settings(monkeypatch: MonkeyPatch) -> None:
    """Point the settings singleton at the fake issuer, with JIT provisioning on."""
    values: dict[str, Any] = {
        "oidc_enabled": True,
        "oidc_provider_id": PROVIDER_ID,
        "oidc_provider_name": "Fixture SSO",
        "oidc_client_id": CLIENT_ID,
        "oidc_client_secret": CLIENT_SECRET,
        "oidc_well_known_url": WELL_KNOWN_URL,
        "oidc_scope": "openid email profile",
        "oidc_auto_create_users": True,
        "oidc_auto_link_by_email": False,
        "oidc_require_verified_email": True,
        "oidc_allowed_email_domains": "",
        "oidc_group_mapping_enabled": False,
        "public_app_url": "",
    }
    for name, value in values.items():
        monkeypatch.setattr(settings, name, value)


@pytest.fixture(autouse=True)
def _reset_oidc_registration() -> Iterator[None]:
    """Keep the one time registration of ``app.oidc`` inside every test.

    ``app.oidc._registered`` (backend/app/oidc.py:13) guards a single
    ``oauth.register`` on a module level registry, so a leaked ``True`` from
    another test module hands these tests a client built for some other provider
    and every assertion here then runs against that stale client. Clearing it
    beforehand is not enough: clearing it afterwards too, with ``False`` rather
    than a restore, is what keeps ``True`` from ever leaving this module.
    """
    oidc_module._registered = False
    yield
    oidc_module._registered = False


@pytest.fixture
def fake_issuer(monkeypatch: MonkeyPatch) -> FakeIssuer:
    """One test's fake issuer, driving the real authlib client through a mock."""
    issuer = FakeIssuer()
    monkeypatch.setattr(
        StarletteOAuth2App,
        "client_cls",
        _mock_transport_client_class(issuer.handler),
    )
    _configure_settings(monkeypatch)
    return issuer


# ── Flow helpers ──────────────────────────────────────────────────────────────


def _authorize_params(client: TestClient) -> dict[str, str]:
    """Run ``GET /api/oidc/login`` and return what real authlib put in the URL.

    The state and nonce come from the redirect itself, which is authlib's own
    ``_create_oauth2_authorization_url``
    (integrations/base_client/sync_app.py:362) generating the nonce because the
    registered scope contains ``openid``.
    """
    response = client.get("/api/oidc/login", follow_redirects=False)
    assert response.status_code == 302
    location = response.headers["location"]
    assert location.startswith(f"{ISSUER}/authorize?"), location
    params = dict(parse_qsl(urlparse(location).query))
    assert params["response_type"] == "code"
    assert params["client_id"] == CLIENT_ID
    assert params.get("state"), params
    assert params.get("nonce"), params
    return params


def _callback(client: TestClient, authorize: dict[str, str]) -> httpx.Response:
    """Hit ``GET /api/oidc/callback`` on the same cookie jar authlib stored state in."""
    return client.get(
        "/api/oidc/callback",
        params={"code": "fixture-authorization-code", "state": authorize["state"]},
        follow_redirects=False,
    )


def _sign_in(client: TestClient, issuer: FakeIssuer, **overrides: Any) -> httpx.Response:
    """One full login: real authlib redirect, then a callback with one token.

    ``overrides`` goes straight to ``_id_token``, so a test that passes exactly
    one of them is testing exactly that field.
    """
    authorize = _authorize_params(client)
    issuer.id_token = _id_token(authorize["nonce"], **overrides)
    return _callback(client, authorize)


def _counts(session: Session) -> tuple[int, int]:
    """How many users and ``OidcLink`` rows exist right now."""
    users = session.exec(select(func.count()).select_from(User)).one()
    links = session.exec(select(func.count()).select_from(OidcLink)).one()
    return int(users), int(links)


def _me_without_api_key(client: TestClient) -> httpx.Response:
    """``GET /api/auth/me`` on the cookie jar alone, the way a browser asks."""
    client.headers.pop("X-API-Key", None)
    return client.get("/api/auth/me")


def _expect_login_failure(response: httpx.Response, expected_location: str) -> None:
    """Assert the route's real failure shape: back to the login page, with a reason."""
    assert response.status_code == 302
    assert response.headers["location"] == expected_location


#: ``_frontend_warning_redirect("OIDC login failed")`` as the browser sees it, the
#: shape every refusal below has to take.
LOGIN_FAILURE = "/login?oidc_error=OIDC+login+failed"
#: The post-login redirect of a successful callback.
SUCCESS_REDIRECT = "/auth/oidc/callback"


# ── The guard that keeps the rest of the file honest ──────────────────────────


def test_the_flow_runs_on_a_real_authlib_client_that_records_its_calls(
    client: TestClient,
    session: Session,
    fake_issuer: FakeIssuer,
) -> None:
    """Pin that nothing in this file stubs authlib out.

    Without this test a contributor could monkeypatch ``get_oidc_client`` with a
    fake again and every other test here would keep passing, because a fake would
    accept the happy token and refuse the broken ones all the same.

    authlib path: ``StarletteOAuth2App`` (integrations/starlette_client/apps.py:92)
    with ``client_cls`` (base_client/sync_app.py:285 and sync_app.py:329) building
    the outbound clients.
    """
    assert oidc_router.get_oidc_client is oidc_module.get_oidc_client, (
        "app.routers.oidc is no longer calling the real app.oidc.get_oidc_client"
    )

    oidc_client = oidc_module.get_oidc_client()
    assert isinstance(oidc_client, StarletteOAuth2App)
    assert issubclass(oidc_client.client_cls, AsyncOAuth2Client)
    assert oidc_client.client_cls is not AsyncOAuth2Client, (
        "the MockTransport client_cls patch is not in place, so these tests would"
        " try to reach a real issuer instead of the fake one"
    )

    authorize = _authorize_params(client)
    fake_issuer.id_token = _id_token(authorize["nonce"])
    response = _callback(client, authorize)
    assert response.headers["location"] == SUCCESS_REDIRECT

    assert {DISCOVERY_PATH, TOKEN_PATH, JWKS_PATH} <= set(fake_issuer.paths), (
        f"authlib did not make the expected outbound calls: {fake_issuer.calls}"
    )
    assert fake_issuer.paths[0] == DISCOVERY_PATH
    assert fake_issuer.jwks_calls >= 1
    assert fake_issuer.userinfo_calls >= 1
    assert oidc_client.server_metadata.get("token_endpoint") == f"{ISSUER}/token"


def test_a_correctly_signed_id_token_provisions_the_user_and_starts_a_session(
    client: TestClient,
    session: Session,
    fake_issuer: FakeIssuer,
) -> None:
    """The baseline every negative case in this file is one field away from.

    authlib path: ``StarletteOAuth2App.authorize_access_token``
    (integrations/starlette_client/apps.py:146), ``fetch_access_token``
    (base_client/async_app.py:157), ``AsyncOpenIDMixin.parse_id_token``
    (base_client/async_openid.py:124) and ``_validate_id_token``
    (base_client/async_openid.py:179) into
    ``authlib.oidc.core.claims.IDToken.validate`` (oidc/core/claims.py:47).
    """
    before = _counts(session)
    anonymous = _me_without_api_key(client)
    assert anonymous.status_code == 401, "the fixture cookie jar must start anonymous"

    authorize = _authorize_params(client)
    fake_issuer.id_token = _id_token(authorize["nonce"])
    response = _callback(client, authorize)

    assert response.status_code == 302
    assert response.headers["location"] == SUCCESS_REDIRECT

    link = session.exec(select(OidcLink)).one()
    assert link.provider_id == PROVIDER_ID
    assert link.oidc_sub == FIXTURE_SUB
    assert link.oidc_email == FIXTURE_EMAIL
    assert link.oidc_name == "Fixture User"
    user = session.get(User, link.user_id)
    assert user is not None
    assert user.email == FIXTURE_EMAIL
    assert _counts(session) == (before[0] + 1, before[1] + 1)

    authenticated = _me_without_api_key(client)
    assert authenticated.status_code == 200
    assert authenticated.json()["id"] == user.id

    client.cookies.clear()
    assert _me_without_api_key(client).status_code == 401, (
        "the session cookie from the callback is what authenticated /api/auth/me"
    )


# ── One broken field per refusal, all from _id_token ──────────────────────────


def test_a_wrong_signature_is_refused(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """A token signed by a key the issuer does not publish must not log anyone in.

    The only override is the signing key. authlib path: ``_decode_jwt``
    (base_client/async_openid.py:73) verifying against the JWKS from
    ``fetch_jwk_set`` (base_client/async_openid.py:55), and the joserfc signature
    error turning into ``InvalidIDTokenError`` in ``_validate_id_token``
    (base_client/async_openid.py:179).
    """
    before = _counts(session)

    response = _sign_in(client, fake_issuer, signing_key=KEY_UNTRUSTED)

    _expect_login_failure(response, LOGIN_FAILURE)
    assert _counts(session) == before
    assert session.exec(select(OidcLink)).first() is None
    assert fake_issuer.userinfo_calls == 0, (
        "a refused token must never reach the userinfo fallback"
    )


def test_a_wrong_iss_is_refused(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """An ID token from another issuer must not be accepted by this one.

    The only override is ``iss``. authlib path: ``_get_claims_options``
    (base_client/sync_openid.py:132) pins ``iss`` to the discovery document, and
    ``IDToken.validate`` (oidc/core/claims.py:47) checks it through
    ``_validate_id_token`` (base_client/async_openid.py:179).
    """
    before = _counts(session)

    response = _sign_in(client, fake_issuer, iss="https://other-issuer.test.invalid")

    _expect_login_failure(response, LOGIN_FAILURE)
    assert _counts(session) == before
    assert session.exec(select(OidcLink)).first() is None


def test_a_wrong_aud_is_refused(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """The only override is ``aud``, the audience the ID token was minted for.

    authlib path: ``IDToken.validate_aud`` (oidc/core/claims.py:60) reached from
    ``_validate_id_token`` (base_client/async_openid.py:179).
    """
    before = _counts(session)

    response = _sign_in(client, fake_issuer, aud="some-other-client")

    _expect_login_failure(response, LOGIN_FAILURE)
    assert _counts(session) == before
    assert session.exec(select(OidcLink)).first() is None


def test_a_nonce_that_authlib_did_not_issue_is_refused(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """The only override is ``nonce``, replayed from a different login attempt.

    authlib path: the nonce it generated at ``_create_oauth2_authorization_url``
    (base_client/sync_app.py:362) is compared by ``IDToken.validate_nonce``
    (oidc/core/claims.py:90).
    """
    before = _counts(session)

    response = _sign_in(client, fake_issuer, nonce="a-nonce-from-another-attempt")

    _expect_login_failure(response, LOGIN_FAILURE)
    assert _counts(session) == before
    assert session.exec(select(OidcLink)).first() is None


def test_an_expired_exp_is_refused(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """The only override is ``exp``, far outside authlib's 120 second leeway.

    authlib path: ``JWTClaims.validate`` (oauth2/claims.py:93) through
    ``IDToken.validate`` (oidc/core/claims.py:47), with the leeway passed by
    ``authorize_access_token`` (integrations/starlette_client/apps.py:146).
    """
    before = _counts(session)

    response = _sign_in(client, fake_issuer, exp=int(time.time()) - TOKEN_LIFETIME_SECONDS)

    _expect_login_failure(response, LOGIN_FAILURE)
    assert _counts(session) == before
    assert session.exec(select(OidcLink)).first() is None


def test_a_discovery_document_from_another_issuer_is_refused(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """A well known document that names another issuer must abort the flow.

    This enforcement is newer than the authlib version this project upgraded from,
    which makes it the most valuable case in the file. Nothing is reached through
    a token here: the mismatch is caught while the client loads metadata, so the
    login redirect itself is what fails.

    authlib path: ``load_server_metadata`` (base_client/async_app.py:107) into
    ``_update_server_metadata`` (base_client/sync_app.py:289) and
    ``_is_metadata_url_issuer`` (base_client/sync_app.py:477), which raise
    ``MismatchingIssuerError`` because ``backend/app/oidc.py:47`` registers no
    ``issuer`` of its own.
    """
    before = _counts(session)
    fake_issuer.metadata_issuer = "https://issuer-that-does-not-match.test.invalid"

    response = client.get("/api/oidc/login", follow_redirects=False)

    location = response.headers["location"]
    assert location.startswith("/login?oidc_error="), location
    assert "currently+unavailable" in location, location
    assert _counts(session) == before
    assert session.exec(select(OidcLink)).first() is None
    assert fake_issuer.paths.count(DISCOVERY_PATH) == 1


def test_an_unknown_kid_refreshes_the_jwks_and_then_succeeds(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """A provider that rotated its key must not lock everyone out.

    The token is signed by a key the first JWKS document does not contain, and the
    fake issuer publishes it in its second document, so the login only succeeds if
    authlib refetches the set. The JWKS request count is the proof.

    authlib path: ``_decode_jwt`` (base_client/async_openid.py:73) catching
    ``InvalidKeyIdError``, asking ``_may_refresh_jwk_set``
    (base_client/sync_openid.py:160) and retrying with
    ``fetch_jwk_set(force=True)`` (base_client/async_openid.py:55).
    """
    fake_issuer.jwks_documents = [JWKS_PRIMARY, JWKS_ROTATED]

    authorize = _authorize_params(client)
    fake_issuer.id_token = _id_token(
        authorize["nonce"],
        kid=KID_ROTATED,
        signing_key=KEY_ROTATED,
    )
    response = _callback(client, authorize)

    assert response.status_code == 302
    assert response.headers["location"] == SUCCESS_REDIRECT
    assert fake_issuer.jwks_calls == 2, (
        f"expected one JWKS fetch plus one refresh, saw {fake_issuer.jwks_calls}"
    )
    assert session.exec(select(OidcLink)).one().oidc_sub == FIXTURE_SUB


# ── The userinfo fallback path of backend/app/routers/oidc.py:132 ─────────────


def test_userinfo_fallback_fills_a_claim_the_id_token_omitted(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """A claim only the userinfo endpoint carries still reaches provisioning.

    The only difference from the happy path is that the ID token leaves ``name``
    out, and the fake issuer answers the userinfo call with a display name.

    authlib path: ``AsyncOpenIDMixin.userinfo`` (base_client/async_openid.py:88),
    taken by ``_augment_claims_from_userinfo``
    (backend/app/routers/oidc.py:132).
    """
    fake_issuer.userinfo = {
        "sub": FIXTURE_SUB,
        "name": "Userinfo Display Name",
        "preferred_username": "fixtureuser",
    }

    response = _sign_in(client, fake_issuer, name=None)

    assert response.status_code == 302
    assert response.headers["location"] == SUCCESS_REDIRECT
    assert fake_issuer.userinfo_calls == 1, (
        "no userinfo call means this test proved nothing about the fallback"
    )
    link = session.exec(select(OidcLink)).one()
    assert link.oidc_name == "Userinfo Display Name"


def test_userinfo_fallback_never_overwrites_a_claim_the_id_token_carried(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """The ID token wins wherever both responses carry the same claim.

    The happy token already omits ``preferred_username``, which is what makes
    authlib call the endpoint at all, and the fake issuer answers that call with a
    different ``name`` than the ID token carried.
    """
    fake_issuer.userinfo = {
        "sub": FIXTURE_SUB,
        "name": "Userinfo Display Name",
        "preferred_username": "fixtureuser",
    }
    assert fake_issuer.userinfo["name"] != "Fixture User"

    response = _sign_in(client, fake_issuer)

    assert response.status_code == 302
    assert response.headers["location"] == SUCCESS_REDIRECT
    assert fake_issuer.userinfo_calls == 1
    link = session.exec(select(OidcLink)).one()
    assert link.oidc_name == "Fixture User"


def test_a_userinfo_sub_that_differs_from_the_id_token_sub_contributes_nothing(
    client: TestClient, session: Session, fake_issuer: FakeIssuer
) -> None:
    """A userinfo response for somebody else must not rub off on the login.

    authlib path: ``_check_userinfo_sub`` (base_client/sync_openid.py:113) raising
    ``InvalidUserInfoError`` inside ``AsyncOpenIDMixin.userinfo``
    (base_client/async_openid.py:88). The app catches that error
    (backend/app/routers/oidc.py:168) and keeps going on the ID token claims, so
    the guarantee pinned here is that the foreign response contributes no claim and
    no identity, not that the login is refused.
    """
    fake_issuer.userinfo = {
        "sub": "a-different-subject",
        "name": "Userinfo Display Name",
        "email": "attacker@example.com",
        "preferred_username": "attacker",
    }

    response = _sign_in(client, fake_issuer, name=None)

    assert fake_issuer.userinfo_calls == 1
    assert response.status_code == 302
    assert response.headers["location"] == SUCCESS_REDIRECT
    link = session.exec(select(OidcLink)).one()
    assert link.oidc_sub == FIXTURE_SUB, "identity must come from the ID token"
    assert link.oidc_email == FIXTURE_EMAIL
    assert link.oidc_name != fake_issuer.userinfo["name"]
    assert link.oidc_name == "Fixture User"
    users = session.exec(select(User).where(User.email == "attacker@example.com")).first()
    assert users is None


# ── Leak guard, last so it sees every patch this file made ────────────────────


def test_the_client_cls_patch_never_leaves_a_single_test() -> None:
    """A ``client_cls`` patch left in place would hijack a later module's HTTP.

    authlib path: the class attribute itself,
    ``StarletteOAuth2App.client_cls`` (integrations/starlette_client/apps.py:92).
    """
    assert ORIGINAL_CLIENT_CLS is AsyncOAuth2Client
    assert StarletteOAuth2App.client_cls is ORIGINAL_CLIENT_CLS
