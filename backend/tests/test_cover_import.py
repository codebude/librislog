"""Tests for cover import safety checks."""

import hashlib
from pathlib import Path
from typing import Any
from unittest.mock import patch
from urllib.parse import urljoin

import httpx
import pytest

from app.services import cover_import
from app.services.cover_import import (
    carries_readable_body,
    classify_cover_url,
    TooManyRedirectsError,
    UnsafeRedirectError,
    get_with_safe_redirects,
    MAX_REDIRECT_HOPS,
    _require_safe_cover_url,
    _resolve_redirect,
    import_cover_from_url,
    is_external_cover_url,
    is_safe_cover_import_url,
)
from app.services.cover_storage import CoverRefusal, RedirectSafetyError


def test_is_external_cover_url_http_and_https() -> None:
    """HTTP and HTTPS URLs should be recognised as external."""
    assert is_external_cover_url("https://example.com/cover.jpg") is True
    assert is_external_cover_url("http://example.com/cover.jpg") is True


def test_is_external_cover_url_relative_and_local() -> None:
    """Relative paths, None, and empty strings should return False."""
    assert is_external_cover_url("/covers/abc.jpg") is False
    assert is_external_cover_url("covers/abc.jpg") is False
    assert is_external_cover_url(None) is False
    assert is_external_cover_url("") is False


def test_is_safe_cover_import_url_valid_https() -> None:
    """Standard HTTPS URLs should be considered safe."""
    assert is_safe_cover_import_url("https://example.com/cover.jpg") is True


def test_is_safe_cover_import_url_rejects_invalid_url() -> None:
    """Malformed URLs should be rejected."""
    assert is_safe_cover_import_url("not-a-url") is False


def test_is_safe_cover_import_url_rejects_no_hostname() -> None:
    """URLs without a valid hostname should be rejected."""
    assert is_safe_cover_import_url("https:///path") is False


def test_is_safe_cover_import_url_rejects_localhost() -> None:
    """Localhost variants (names and loopback IPs) should be rejected."""
    assert is_safe_cover_import_url("http://localhost:8000/cover.jpg") is False
    assert is_safe_cover_import_url("http://127.0.0.1/cover.jpg") is False
    assert is_safe_cover_import_url("http://[::1]/cover.jpg") is False
    assert is_safe_cover_import_url("http://0.0.0.0/cover.jpg") is False


def test_is_safe_cover_import_url_rejects_url_with_credentials() -> None:
    """URLs containing user:password credentials should be rejected."""
    assert is_safe_cover_import_url("https://user:pass@example.com/cover.jpg") is False
    assert is_safe_cover_import_url("https://user@example.com/cover.jpg") is False


def test_is_safe_cover_import_url_rejects_private_ips() -> None:
    """Private and link-local IP addresses should be rejected."""
    assert is_safe_cover_import_url("http://10.0.0.1/cover.jpg") is False
    assert is_safe_cover_import_url("http://172.16.0.1/cover.jpg") is False
    assert is_safe_cover_import_url("http://192.168.1.1/cover.jpg") is False


def test_is_safe_cover_import_url_rejects_multicast() -> None:
    """Multicast IP addresses should be rejected."""
    assert is_safe_cover_import_url("http://224.0.0.1/cover.jpg") is False


def test_is_safe_cover_import_url_dns_failure() -> None:
    """OSError from getaddrinfo should return False."""
    with patch(
        "app.services.cover_import.socket.getaddrinfo",
        side_effect=OSError("DNS failure"),
    ):
        assert is_safe_cover_import_url("https://unresolvable.example/cover.jpg") is False


def test_is_safe_cover_import_url_resolved_restricted_ip() -> None:
    """Resolved IP that is restricted should return False."""
    with patch(
        "app.services.cover_import.socket.getaddrinfo",
        return_value=[(None, None, None, None, ("127.0.0.1", 443))],
    ):
        assert is_safe_cover_import_url("https://localhost-via-dns.example/cover.jpg") is False


def test_is_safe_cover_import_url_resolved_invalid_ip() -> None:
    """Resolved address that is not a valid IP should return False."""
    with patch(
        "app.services.cover_import.socket.getaddrinfo",
        return_value=[(None, None, None, None, ("not-an-ip", 443))],
    ):
        assert is_safe_cover_import_url("https://invalid-addr.example/cover.jpg") is False


def test_is_safe_cover_import_url_urlparse_exception() -> None:
    """An exception from urlparse should return False."""
    with patch(
        "app.services.cover_import.urlparse",
        side_effect=ValueError("bad url"),
    ):
        assert is_safe_cover_import_url("https://example.com/cover.jpg") is False


# The helper gates untrusted input as a boolean, so malformed input must be
# refused instead of raising out of it.
_MALFORMED_URLS: list[str] = [
    "http://example.com:99999/cover.jpg",
    "http://example.com:abc/cover.jpg",
    "http://\ud800/cover.jpg",
    "http://ex\ud800ample.com/cover.jpg",
    "http://[::1/cover.jpg",
]


@pytest.mark.parametrize("malformed_url", _MALFORMED_URLS)
def test_is_safe_cover_import_url_refuses_malformed_url_without_raising(
    malformed_url: str,
) -> None:
    """A bad port, an unencodable host, and a broken IPv6 literal return False."""
    assert is_safe_cover_import_url(malformed_url) is False


@pytest.mark.parametrize("malformed_url", _MALFORMED_URLS)
def test_require_safe_cover_url_raises_only_its_own_error_for_malformed_url(
    malformed_url: str,
) -> None:
    """The raising variant reports a refusal, never a bare ValueError or UnicodeError."""
    with pytest.raises(UnsafeRedirectError):
        _require_safe_cover_url(malformed_url)


def test_is_safe_cover_import_url_accepts_valid_port(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A well formed URL with an explicit port is still accepted, so nothing was loosened."""
    _resolve_every_host_publicly(monkeypatch)
    assert is_safe_cover_import_url("https://example.com:8443/cover.jpg") is True


def test_is_safe_cover_import_url_refuses_private_host_with_valid_port(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The port path is checked before resolution, and a private host is still refused."""
    monkeypatch.setattr(
        cover_import.socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [(None, None, None, None, ("192.168.1.5", 443))],
    )
    assert is_safe_cover_import_url("https://internal.example.com:8443/cover.jpg") is False


# ── non-globally-routable address ranges ──────────────────────────────────────


def test_is_safe_cover_import_url_refuses_cgnat_literals() -> None:
    """Carrier-grade-shared 100.64.0.0/10 is refused: it is not publicly routable.

    The range holds Tailscale node addresses and, at 100.100.100.200, the
    Alibaba Cloud metadata endpoint.
    """
    assert is_safe_cover_import_url("http://100.64.0.1/cover.jpg") is False
    assert is_safe_cover_import_url("http://100.100.100.200/latest/meta-data/") is False
    assert is_safe_cover_import_url("http://100.127.255.255/cover.jpg") is False


def test_is_safe_cover_import_url_refuses_host_resolving_into_cgnat(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A name that resolves into the CGNAT range is refused through the DNS path."""
    monkeypatch.setattr(
        cover_import.socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [(None, None, None, None, ("100.100.100.200", 443))],
    )
    assert is_safe_cover_import_url("https://tailscale-peer.example/cover.jpg") is False


@pytest.mark.parametrize(
    "non_global_v6_url",
    [
        "http://[fec0::1]/cover.jpg",  # deprecated site-local: is_global is True for it
        "http://[fec0:ffff::]/cover.jpg",
        "http://[fc00::1]/cover.jpg",  # ULA
        "http://[fe80::1]/cover.jpg",  # link-local
        "http://[2001:db8::1]/cover.jpg",  # documentation
    ],
)
def test_is_safe_cover_import_url_refuses_non_global_ipv6(non_global_v6_url: str) -> None:
    """IPv6 addresses that are not globally routable are refused, site-local included."""
    assert is_safe_cover_import_url(non_global_v6_url) is False


@pytest.mark.parametrize(
    "public_url",
    [
        "http://93.184.216.34/cover.jpg",  # public IPv4
        "http://[2606:4700:4700::1111]/cover.jpg",  # public IPv6
        "http://[::ffff:93.184.216.34]/cover.jpg",  # IPv4-mapped public IPv6 literal
    ],
)
def test_is_safe_cover_import_url_still_accepts_public_addresses(public_url: str) -> None:
    """Globally routable literals stay accepted, so a future tightening is caught here."""
    assert is_safe_cover_import_url(public_url) is True


# ── redirect handling ────────────────────────────────────────────────────────

_PUBLIC_IP: str = "93.184.216.34"
_VALID_BODY: bytes = b"X" * 10_000
_IMAGE_HEADERS: dict[str, str] = {"content-type": "image/jpeg"}
_USER_ID: int = 1
_TIMEOUT: int = 5
_SAFE_URL: str = "https://covers.example.com/cover.jpg"
_FAKE_REDIRECT_STATUSES: frozenset[int] = frozenset({301, 302, 303, 307, 308})


class _FakeRedirectResponse:
    """Minimal httpx response stub for redirect-chain tests."""

    def __init__(
        self,
        status_code: int = 200,
        headers: dict[str, str] | None = None,
        body: bytes = b"",
    ) -> None:
        self.status_code = status_code
        self.headers = headers or {}
        self.content = body
        self.is_success = 200 <= status_code < 300

    def raise_for_status(self) -> None:
        if not self.is_success:
            raise httpx.HTTPStatusError(
                "error",
                request=None,  # ty: ignore[invalid-argument-type]
                response=self,  # ty: ignore[invalid-argument-type]
            )


class _FakeChainClient:
    """Fake httpx.AsyncClient that serves pre-built responses and records requests.

    It honours the ``follow_redirects`` flag it is constructed with: when that
    flag is on it follows a whole redirect chain on its own, without any safety
    check, exactly like a permissive client would. That way the restricted
    redirect tests below still fail loudly if the production code ever hands
    redirect handling back to the HTTP client.
    """

    def __init__(self, routes: dict[str, _FakeRedirectResponse]) -> None:
        self._routes = routes
        self.requested: list[str] = []
        self.follow_redirects = False

    async def __aenter__(self) -> "_FakeChainClient":
        return self

    async def __aexit__(self, *_exc_info: object) -> None:
        return None

    async def get(self, url: str, **_kwargs: Any) -> _FakeRedirectResponse:
        current = url
        while True:
            self.requested.append(current)
            response = self._routes.get(current, _FakeRedirectResponse(404, {}, b""))
            location = response.headers.get("location")
            if not (self.follow_redirects and location and response.status_code in _FAKE_REDIRECT_STATUSES):
                return response
            current = urljoin(current, location)


def _install_fake_client(
    monkeypatch: pytest.MonkeyPatch,
    client: _FakeChainClient,
) -> dict[str, Any]:
    """Route ``cover_import``'s client construction to *client*.

    Returns the kwargs cover_import built the client with, so tests can pin the
    redirect policy it asks httpx for.
    """
    captured: dict[str, Any] = {}

    def _factory(**kwargs: Any) -> _FakeChainClient:
        captured.update(kwargs)
        client.follow_redirects = bool(kwargs.get("follow_redirects", False))
        return client

    monkeypatch.setattr(cover_import.httpx, "AsyncClient", _factory)
    return captured


def _resolve_every_host_publicly(monkeypatch: pytest.MonkeyPatch) -> None:
    """Make the DNS checks in ``cover_import`` resolve to a public address."""
    monkeypatch.setattr(
        cover_import.socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [(None, None, None, None, (_PUBLIC_IP, 443))],
    )


def _redirect(location: str) -> _FakeRedirectResponse:
    """A 302 response pointing at *location*."""
    return _FakeRedirectResponse(302, {"location": location}, b"")


def _image() -> _FakeRedirectResponse:
    """A successful image response."""
    return _FakeRedirectResponse(200, _IMAGE_HEADERS, _VALID_BODY)


def _chain(hops: int) -> tuple[dict[str, _FakeRedirectResponse], list[str]]:
    """Build a redirect chain of *hops* redirects that ends in an image response.

    Returns the route table and the ordered list of URLs in the chain.
    """
    urls = [f"https://covers.example.com/cover-{index}.jpg" for index in range(hops + 1)]
    routes = {url: _redirect(urls[i + 1]) for i, url in enumerate(urls[:-1])}
    routes[urls[-1]] = _image()
    return routes, urls


def _stored_cover_names(covers_dir: Path) -> list[str]:
    """Every file name in the cover directory, for "nothing was stored" checks."""
    return sorted(p.name for p in covers_dir.iterdir())


@pytest.mark.anyio
async def test_import_cover_from_url_does_not_trust_client_redirects(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The httpx client must be built with redirect following switched off."""
    client = _FakeChainClient({_SAFE_URL: _image()})
    captured = _install_fake_client(monkeypatch, client)
    _resolve_every_host_publicly(monkeypatch)

    filename = await import_cover_from_url(_SAFE_URL, tmp_path, _USER_ID, _TIMEOUT)

    assert filename is not None
    assert captured["follow_redirects"] is False
    assert captured["timeout"] == _TIMEOUT


@pytest.mark.anyio
async def test_import_cover_from_url_direct_url_still_imports(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A safe URL that does not redirect keeps behaving exactly as before."""
    client = _FakeChainClient({_SAFE_URL: _image()})
    _install_fake_client(monkeypatch, client)
    _resolve_every_host_publicly(monkeypatch)

    filename = await import_cover_from_url(_SAFE_URL, tmp_path, _USER_ID, _TIMEOUT)

    digest = hashlib.sha256(_SAFE_URL.encode()).hexdigest()[:32]
    assert filename == f"{_USER_ID}__{digest}.jpg"
    assert (tmp_path / filename).read_bytes() == _VALID_BODY
    assert client.requested == [_SAFE_URL]


@pytest.mark.anyio
@pytest.mark.parametrize(
    "restricted_target",
    [
        "http://127.0.0.1:8000/cover.jpg",
        "http://localhost:8000/cover.jpg",
        "http://[::1]/cover.jpg",
        "http://10.0.0.5/cover.jpg",
        "http://192.168.1.20/cover.jpg",
        "http://169.254.169.254/latest/meta-data/cover.jpg",
        "http://172.16.0.9/cover.jpg",
    ],
)
async def test_import_cover_from_url_rejects_redirect_to_restricted_target(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    restricted_target: str,
) -> None:
    """A public host that redirects to an internal address must not fetch it."""
    client = _FakeChainClient({_SAFE_URL: _redirect(restricted_target)})
    _install_fake_client(monkeypatch, client)
    _resolve_every_host_publicly(monkeypatch)

    result = await import_cover_from_url(_SAFE_URL, tmp_path, _USER_ID, _TIMEOUT)

    assert result is None
    assert client.requested == [_SAFE_URL], "the restricted redirect target was requested"
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.anyio
async def test_import_cover_from_url_rejects_redirect_to_disallowed_scheme(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A redirect away from http(s) is rejected and never requested."""
    client = _FakeChainClient({_SAFE_URL: _redirect("ftp://covers.example.org/cover.jpg")})
    _install_fake_client(monkeypatch, client)
    _resolve_every_host_publicly(monkeypatch)

    result = await import_cover_from_url(_SAFE_URL, tmp_path, _USER_ID, _TIMEOUT)

    assert result is None
    assert client.requested == [_SAFE_URL]
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.anyio
async def test_import_cover_from_url_follows_redirect_to_other_safe_host(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A redirect to another public host is followed and the cover is imported."""
    final_url = "https://cdn.example.org/cover.jpg"
    client = _FakeChainClient({_SAFE_URL: _redirect(final_url), final_url: _image()})
    _install_fake_client(monkeypatch, client)
    _resolve_every_host_publicly(monkeypatch)

    filename = await import_cover_from_url(_SAFE_URL, tmp_path, _USER_ID, _TIMEOUT)

    digest = hashlib.sha256(_SAFE_URL.encode()).hexdigest()[:32]
    assert filename == f"{_USER_ID}__{digest}.jpg"
    assert (tmp_path / filename).read_bytes() == _VALID_BODY
    assert client.requested == [_SAFE_URL, final_url]


@pytest.mark.anyio
async def test_import_cover_from_url_resolves_relative_redirect(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A relative Location header is resolved against the URL that redirected."""
    final_url = "https://covers.example.com/cdn/cover.jpg"
    client = _FakeChainClient({_SAFE_URL: _redirect("/cdn/cover.jpg"), final_url: _image()})
    _install_fake_client(monkeypatch, client)
    _resolve_every_host_publicly(monkeypatch)

    filename = await import_cover_from_url(_SAFE_URL, tmp_path, _USER_ID, _TIMEOUT)

    assert filename is not None
    assert (tmp_path / filename).exists()
    assert client.requested == [_SAFE_URL, final_url]


@pytest.mark.anyio
async def test_import_cover_from_url_follows_redirect_chain_up_to_cap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A chain of exactly the allowed number of hops still imports the cover."""
    routes, urls = _chain(MAX_REDIRECT_HOPS)
    client = _FakeChainClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_every_host_publicly(monkeypatch)

    filename = await import_cover_from_url(urls[0], tmp_path, _USER_ID, _TIMEOUT)

    assert filename is not None
    assert (tmp_path / filename).read_bytes() == _VALID_BODY
    assert client.requested == urls


@pytest.mark.anyio
async def test_import_cover_from_url_rejects_redirect_chain_beyond_cap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A chain longer than the hop budget fails without storing anything."""
    routes, urls = _chain(MAX_REDIRECT_HOPS + 1)
    client = _FakeChainClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_every_host_publicly(monkeypatch)

    result = await import_cover_from_url(urls[0], tmp_path, _USER_ID, _TIMEOUT)

    assert result is None
    assert client.requested == urls[: MAX_REDIRECT_HOPS + 1]
    assert urls[-1] not in client.requested
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.anyio
async def test_get_with_safe_redirects_rejects_unsafe_initial_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The first URL is validated too, so no request leaves for an unsafe URL."""
    _resolve_every_host_publicly(monkeypatch)
    requested: list[str] = []

    async def _fetch(url: str) -> _FakeRedirectResponse:
        requested.append(url)  # pragma: no cover
        return _image()

    with pytest.raises(UnsafeRedirectError):
        await get_with_safe_redirects(_fetch, "http://127.0.0.1/cover.jpg")

    assert requested == []


@pytest.mark.anyio
async def test_get_with_safe_redirects_rejects_unsafe_hop_before_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An unsafe redirect target is rejected before it is requested."""
    _resolve_every_host_publicly(monkeypatch)
    requested: list[str] = []

    async def _fetch(url: str) -> _FakeRedirectResponse:
        requested.append(url)
        return _redirect("http://169.254.169.254/latest/meta-data/")

    with pytest.raises(UnsafeRedirectError):
        await get_with_safe_redirects(_fetch, _SAFE_URL)

    assert requested == [_SAFE_URL]


@pytest.mark.anyio
async def test_get_with_safe_redirects_raises_when_budget_exceeded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Exceeding the hop budget raises instead of following the chain further."""
    _resolve_every_host_publicly(monkeypatch)
    routes, urls = _chain(MAX_REDIRECT_HOPS + 2)
    client = _FakeChainClient(routes)

    with pytest.raises(TooManyRedirectsError):
        await get_with_safe_redirects(client.get, urls[0])

    assert client.requested == urls[: MAX_REDIRECT_HOPS + 1]


# ── which responses may be read at all ────────────────────────────────────────


def test_carries_readable_body_allows_successes_and_redirects_that_name_a_target() -> None:
    """A success carries the asset, a located redirect carries bytes worth budgeting."""
    located = httpx.Headers({"location": "https://covers.example.com/next.jpg"})

    assert carries_readable_body(200, httpx.Headers()) is True
    assert carries_readable_body(204, httpx.Headers()) is True
    assert carries_readable_body(301, located) is True
    assert carries_readable_body(308, located) is True


def test_carries_readable_body_refuses_error_pages_and_redirects_without_a_target() -> None:
    """A provider's 404 or 500 page is never worth streaming, nor a redirect that leads nowhere."""
    assert carries_readable_body(404, httpx.Headers()) is False
    assert carries_readable_body(403, httpx.Headers()) is False
    assert carries_readable_body(500, httpx.Headers()) is False
    assert carries_readable_body(304, httpx.Headers()) is False
    assert carries_readable_body(302, httpx.Headers()) is False


def test_carries_readable_body_ignores_the_case_of_the_location_header() -> None:
    """The Location test is case-insensitive, because every other header test is.

    ``httpx`` headers compare names without regard to case, and so does the walk's
    own ``if not location`` check, so a hop that spells its header differently is a
    redirect the walk follows. A predicate that asked for lower case instead would
    stream the body of a hop that is mid-transfer, rather than of an error.
    """
    mixed_case = httpx.Headers({"lOcAtIoN": "https://covers.example.com/next.jpg"})

    assert carries_readable_body(302, mixed_case) is True


def test_carries_readable_body_refuses_the_informational_responses_with_no_body() -> None:
    """Only a 2xx carries a body, so the 1xx range, 101 upgrade among them, is refused.

    A ``100`` or ``103`` interim response, or a ``101`` the client would refuse to
    read at all, has nothing to stream: the walk would take its status as terminal
    and hand it to the caller, which is a refusal either way, but the whole point of
    this predicate is that nothing outside a success or a located redirect is read.
    """
    for status in (100, 101, 102, 103, 199):
        assert carries_readable_body(status, httpx.Headers()) is False, status


def test_carries_readable_body_refuses_a_redirect_whose_location_is_empty() -> None:
    """A ``Location`` that is present but empty names no target, and is not readable.

    The walk itself tests the value, ``if not location``, and hands such a hop back
    as a terminal response. Were the predicate to ask only whether the header is
    present, it would call a hop the walk is about to refuse readable, which is the
    one thing this predicate exists to prevent.
    """
    assert carries_readable_body(302, httpx.Headers({"location": ""})) is False
    assert carries_readable_body(307, httpx.Headers({"location": "   "})) is True


def test_carries_readable_body_needs_a_redirect_status_for_a_location_to_count() -> None:
    """A ``Location`` on a status that is not a redirect does not make it readable.

    300 names a target the walk does not follow and 199 is not a completion, so
    neither is a hop whose body is worth streaming. A 299 with a stray ``Location``
    is still a success, and a success carries the asset the caller asked for.
    """
    located = httpx.Headers({"location": "https://covers.example.com/next.jpg"})

    assert carries_readable_body(404, located) is False
    assert carries_readable_body(304, located) is False
    assert carries_readable_body(500, located) is False
    assert carries_readable_body(300, located) is False
    assert carries_readable_body(199, located) is False
    assert carries_readable_body(299, located) is True
    assert carries_readable_body(303, located) is True
    assert carries_readable_body(307, located) is True


# ── garbled Location headers ──────────────────────────────────────────────────

#: A ``Location`` whose path carries a lone surrogate: ``httpx.URL`` cannot
#: UTF-8-encode it and raises ``UnicodeEncodeError``.
_SURROGATE_LOCATION: str = "https://covers.example.com/\ud800.jpg"


def test_resolve_redirect_refuses_surrogate_location() -> None:
    """An unencodable Location is an UnsafeRedirectError, not a leaked UnicodeEncodeError."""
    with pytest.raises(UnsafeRedirectError):
        _resolve_redirect("https://covers.example.com/cover.jpg", _SURROGATE_LOCATION)


def test_resolve_redirect_refuses_relative_surrogate_location() -> None:
    """The relative-Location path hits the same refusal."""
    with pytest.raises(UnsafeRedirectError):
        _resolve_redirect("https://covers.example.com/cover.jpg", "/\ud800.jpg")


@pytest.mark.anyio
async def test_get_with_safe_redirects_rejects_surrogate_location(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A garbled Location aborts the chain with a refusal and requests nothing further."""
    _resolve_every_host_publicly(monkeypatch)
    requested: list[str] = []

    async def _fetch(url: str) -> _FakeRedirectResponse:
        requested.append(url)
        return _FakeRedirectResponse(302, {"location": _SURROGATE_LOCATION}, b"")

    with pytest.raises(UnsafeRedirectError):
        await get_with_safe_redirects(_fetch, _SAFE_URL)

    assert requested == [_SAFE_URL]


# ── classify_cover_url: the pre-flight gate ───────────────────────────────────


def test_classify_cover_url_allows_a_public_http_url(monkeypatch: pytest.MonkeyPatch) -> None:
    """A plain public http(s) URL has no pre-flight refusal."""
    _resolve_every_host_publicly(monkeypatch)

    assert classify_cover_url(_SAFE_URL) is None


def test_classify_cover_url_flags_a_relative_value_as_unsupported_scheme() -> None:
    """A cell that is not an http(s) URL is refused without any lookup."""
    assert classify_cover_url("/covers/local.jpg") is CoverRefusal.UNSUPPORTED_SCHEME
    assert classify_cover_url("covers/example.com/cover.jpg") is CoverRefusal.UNSUPPORTED_SCHEME


def test_classify_cover_url_flags_an_unencodable_value() -> None:
    """A value the server cannot encode at all is refused before the address check."""
    assert classify_cover_url("https://covers.example.com/\ud800.jpg") is CoverRefusal.UNENCODABLE_URL


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1:8000/cover.jpg",
        "http://192.168.1.20/cover.jpg",
        "http://169.254.169.254/latest/meta-data/cover.jpg",
        "http://[::1]/cover.jpg",
        "https://admin:pw@covers.example.com/cover.jpg",
    ],
)
def test_classify_cover_url_flags_a_restricted_target(url: str) -> None:
    """Loopback, private, link-local, and credentialed URLs are refused by category."""
    assert classify_cover_url(url) is CoverRefusal.UNSAFE_ADDRESS


def test_classify_cover_url_flags_an_unresolvable_host(monkeypatch: pytest.MonkeyPatch) -> None:
    """A host that does not resolve is the same category as a restricted one."""
    import socket

    def _fail(*_args: Any, **_kwargs: Any) -> list[Any]:
        raise socket.gaierror("name or service not known")

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _fail)

    assert classify_cover_url("https://nope.invalid/cover.jpg") is CoverRefusal.UNSAFE_ADDRESS


def test_classify_cover_url_never_returns_a_url_fragment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The refusal is a bare category, so a caller can put it straight in a response."""
    _resolve_every_host_publicly(monkeypatch)
    secretish = "https://user:s3cret@internal-host.example:9090/private-path/cover.jpg"

    for url in (secretish, "ftp://internal-host.example/cover.jpg", "http://10.0.0.1/c.jpg"):
        refusal = classify_cover_url(url)
        assert refusal is not None
        assert str(refusal.value) in {
            "unsupported_scheme",
            "unencodable_url",
            "unsafe_address",
            "redirect_refused",
            "fetch_failed",
            "not_an_image",
        }


def test_classify_cover_url_caches_the_address_verdict_per_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One host means one lookup, however many cover URLs point at it."""
    lookups: list[str] = []

    def _counting(host: Any, *_args: Any, **_kwargs: Any) -> list[Any]:
        lookups.append(str(host))
        return [(None, None, None, None, (_PUBLIC_IP, 443))]

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _counting)
    cache: dict[str, bool] = {}

    for path in ("a.jpg", "b.jpg", "c.jpg"):
        assert classify_cover_url(f"https://covers.example.com/{path}", cache) is None

    assert lookups == ["covers.example.com"]


def test_classify_cover_url_cache_keeps_refusals_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A cached verdict for a restricted host refuses every later URL on it too."""
    lookups: list[str] = []

    def _private(host: Any, *_args: Any, **_kwargs: Any) -> list[Any]:
        lookups.append(str(host))
        return [(None, None, None, None, ("10.0.0.1", 443))]

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _private)
    cache: dict[str, bool] = {}

    assert classify_cover_url("https://intranet.example/a.jpg", cache) is CoverRefusal.UNSAFE_ADDRESS
    assert classify_cover_url("https://intranet.example/b.jpg", cache) is CoverRefusal.UNSAFE_ADDRESS
    assert lookups == ["intranet.example"]


def test_classify_cover_url_cache_is_keyed_by_host_not_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two hosts cannot share one cached verdict."""
    lookups: list[str] = []

    def _counting(host: Any, *_args: Any, **_kwargs: Any) -> list[Any]:
        lookups.append(str(host))
        return [(None, None, None, None, (_PUBLIC_IP, 443))]

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _counting)
    cache: dict[str, bool] = {}

    assert classify_cover_url("https://one.example/a.jpg", cache) is None
    assert classify_cover_url("https://two.example/a.jpg", cache) is None

    assert lookups == ["one.example", "two.example"]


def test_classify_cover_url_cache_separates_port_and_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Host identity includes the port and credential presence, not their values."""
    lookups: list[str] = []

    def _counting(host: Any, *_args: Any, **_kwargs: Any) -> list[Any]:
        lookups.append(str(host))
        return [(None, None, None, None, (_PUBLIC_IP, 443))]

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _counting)
    cache: dict[str, bool] = {}

    assert classify_cover_url("https://covers.example.com/a.jpg", cache) is None
    assert classify_cover_url("https://covers.example.com:8443/a.jpg", cache) is None
    # Same host, different port: the verdict for one must not be reused for the
    # other, because a host may serve a restricted service on a second port.
    assert lookups == ["covers.example.com", "covers.example.com"]

    # A URL carrying a user name is refused by the gate before it resolves
    # anything.
    assert classify_cover_url("https://user@covers.example.com/a.jpg", cache) is CoverRefusal.UNSAFE_ADDRESS

    # A URL carrying only a password is refused by the same rule, and must not
    # inherit the clean verdict cached above for the same host and port. Were the
    # identity to ignore the password part, the cached True for the clean URL
    # would be handed back and this row would be reported as fetchable, pass
    # validation and preview without a warning, and only be refused during
    # execution as a redirect instead of an unsafe address.
    assert classify_cover_url("https://:secret@covers.example.com/b.jpg", cache) is CoverRefusal.UNSAFE_ADDRESS

    # Neither refusal cost a lookup, and each is cached under its own key.
    assert lookups == ["covers.example.com", "covers.example.com"]
    assert cache["https|covers.example.com|None|user=False|password=False"] is True
    assert cache["https|covers.example.com|None|user=True|password=False"] is False
    assert cache["https|covers.example.com|None|user=False|password=True"] is False


def test_classify_cover_url_cache_refused_credentials_do_not_spill_onto_the_clean_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The other order: a refused password-only URL must not poison the clean one.

    Same host and port, reverse order. If credential presence were absent from the
    identity, the cached refusal would be returned for the clean URL and a
    perfectly fetchable cover would be reported as an unsafe address and skipped.
    """
    lookups: list[str] = []

    def _counting(host: Any, *_args: Any, **_kwargs: Any) -> list[Any]:
        lookups.append(str(host))
        return [(None, None, None, None, (_PUBLIC_IP, 443))]

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _counting)
    cache: dict[str, bool] = {}

    assert classify_cover_url("https://:secret@covers.example.com/a.jpg", cache) is CoverRefusal.UNSAFE_ADDRESS
    assert lookups == []

    assert classify_cover_url("https://covers.example.com/b.jpg", cache) is None
    assert lookups == ["covers.example.com"]


def test_classify_cover_url_cache_separates_schemes(monkeypatch: pytest.MonkeyPatch) -> None:
    """``http`` and ``https`` for one host do not share a verdict.

    Nothing today makes the gate scheme dependent beyond the http(s) acceptance, so
    this costs one extra lookup per host and pins the identity against drift: a
    check that later cares about the scheme must not find a verdict cached by the
    other one.
    """
    lookups: list[str] = []

    def _counting(host: Any, *_args: Any, **_kwargs: Any) -> list[Any]:
        lookups.append(str(host))
        return [(None, None, None, None, (_PUBLIC_IP, 443))]

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _counting)
    cache: dict[str, bool] = {}

    assert classify_cover_url("http://covers.example.com/a.jpg", cache) is None
    assert classify_cover_url("https://covers.example.com/a.jpg", cache) is None

    assert lookups == ["covers.example.com", "covers.example.com"]
    assert set(cache) == {
        "http|covers.example.com|None|user=False|password=False",
        "https|covers.example.com|None|user=False|password=False",
    }


def test_host_identity_never_carries_a_credential_value() -> None:
    """The cache key records that credentials exist, never what they are."""
    identity = cover_import._host_identity("https://jane:s3cr3t-pass@covers.example.com:8443/a.jpg")

    assert identity == "https|covers.example.com|8443|user=True|password=True"
    assert "s3cr3t-pass" not in identity
    assert "jane" not in identity


def test_redirect_safety_errors_are_the_classified_family() -> None:
    """Both redirect refusals are recognisable without naming the redirect layer.

    ``cover_storage`` classifies a refused hop through this marker, and cannot
    import ``cover_import`` because that module imports it. A new refusal type
    that skips the marker would be reported as an ordinary failed fetch.
    """
    assert issubclass(UnsafeRedirectError, RedirectSafetyError)
    assert issubclass(TooManyRedirectsError, RedirectSafetyError)
    assert issubclass(UnsafeRedirectError, ValueError)


def test_cover_import_declares_no_refusal_without_the_marker() -> None:
    """Every exception the redirect layer can raise carries the marker.

    :mod:`app.services.cover_storage` turns a refused hop into
    :attr:`CoverRefusal.REDIRECT_REFUSED` by catching the marker. A refusal added
    here that forgot to inherit it would still refuse the cover, but would be
    reported to the user as an ordinary failed download, which points them at the
    wrong fix. This catches that without naming the classes, so the family can grow.
    """
    declared = {
        name: member
        for name, member in vars(cover_import).items()
        if isinstance(member, type) and issubclass(member, Exception) and member.__module__ == cover_import.__name__
    }

    assert {"UnsafeRedirectError", "TooManyRedirectsError"} <= set(declared)
    unmarked = sorted(name for name, member in declared.items() if not issubclass(member, RedirectSafetyError))
    assert unmarked == []
