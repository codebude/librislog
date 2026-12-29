"""SSRF-safe external cover image import utilities."""

import ipaddress
import logging
import socket
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse

import httpx

from app.services.cover_storage import CoverRefusal, RedirectSafetyError, download_cover

logger = logging.getLogger(__name__)

#: Maximum number of redirects followed while importing a single cover image.
#: Public because the hop budget is one policy for every external image download:
#: the cover paths, the book import cover probe and the OIDC avatar cache share it.
MAX_REDIRECT_HOPS: int = 3

#: Redirect status codes whose ``Location`` header may be followed.
_REDIRECT_STATUS_CODES: frozenset[int] = frozenset({301, 302, 303, 307, 308})

#: A guard refuses a URL that must not be requested at all, by raising a
#: :class:`~app.services.cover_storage.RedirectSafetyError`. See
#: :func:`get_with_safe_redirects`.
UrlGuard = Callable[[str], None]


class UnsafeRedirectError(RedirectSafetyError, ValueError):
    """Raised when a URL, or a redirect target, fails the cover import checks."""


class TooManyRedirectsError(RedirectSafetyError, ValueError):
    """Raised when a redirect chain is longer than the allowed hop budget."""


def classify_cover_url(url: str, safety_cache: dict[str, bool] | None = None) -> CoverRefusal | None:
    """Return the reason *url* must not be requested at all, or None if it may.

    This is the pre-flight gate for a user supplied cover URL: it names the
    refusals that are known before a request is issued, so a caller can warn
    about them (or skip the cover) without touching the network. Everything only
    a response can reveal, including a refused redirect, is classified by
    :func:`~app.services.cover_storage.attempt_cover_download`.

    The return value is a category. It never carries any part of *url*, so it is
    safe to place in a response to the browser next to the value that browser
    submitted.

    Args:
        url: The cover URL as the user supplied it.
        safety_cache: Optional caller owned cache for the DNS dependent check,
            keyed by :func:`_host_identity`, that is by scheme, host, port, and
            credential presence. An import file can carry thousands of cover URLs
            that point at a handful of hosts, and every uncached entry of the
            address check resolves a host name, so the cache keeps that work
            proportional to the number of distinct endpoints rather than rows. It
            belongs to the caller, so its lifetime is one request or import run
            and a stale address verdict never outlives the work that asked.

    Returns:
        :attr:`CoverRefusal.UNSUPPORTED_SCHEME` when the URL is not an
        ``http(s)`` URL, :attr:`CoverRefusal.UNENCODABLE_URL` when it cannot be
        encoded at all, :attr:`CoverRefusal.UNSAFE_ADDRESS` when it points at a
        restricted or unresolvable target, and None when a request may be
        issued.
    """
    if not is_external_cover_url(url):
        return CoverRefusal.UNSUPPORTED_SCHEME

    try:
        url.encode()
    except UnicodeEncodeError:
        return CoverRefusal.UNENCODABLE_URL

    host_identity = _host_identity(url)
    if host_identity is None:
        # Nothing about this URL survives parsing, so the address check below
        # would refuse it anyway and there is nothing worth caching.
        return CoverRefusal.UNSAFE_ADDRESS

    if safety_cache is None:
        if not is_safe_cover_import_url(url):
            return CoverRefusal.UNSAFE_ADDRESS
        return None

    cached = safety_cache.get(host_identity)
    if cached is None:
        cached = is_safe_cover_import_url(url)
        safety_cache[host_identity] = cached
    return None if cached else CoverRefusal.UNSAFE_ADDRESS


def _host_identity(url: str) -> str | None:
    """Return the part of *url* the address check depends on, or None.

    :func:`is_safe_cover_import_url` looks at the scheme, the host, the port, and
    whether the URL carries credentials in either its user or its password part,
    so exactly those five things form the key a verdict may be cached under.

    Credential *presence* is what the gate inspects, never a credential value: the
    value is user input that must not be carried around, and keying on it would
    split two checks that behave identically. User and password are recorded
    separately because the gate tests them with ``or``: a URL that carries only a
    password, ``https://:secret@host/x.jpg``, is refused just like one with a user
    name, and must not share a key with the clean URL for the same host and port.
    The scheme is part of the key so the identity cannot drift if a later check
    becomes scheme dependent. Nothing else joins the key, since every extra part
    is one more lookup for a large import file.

    A URL that cannot even be parsed to this extent has no identity to cache. An
    unspecified port keys separately from an explicit one, which costs at most one
    extra lookup for the same endpoint and can never reuse a verdict across
    endpoints that differ.
    """
    try:
        parsed = urlparse(url)
        hostname = parsed.hostname
        port = parsed.port
        has_username = bool(parsed.username)
        has_password = bool(parsed.password)
    except (ValueError, UnicodeError):
        return None

    if not hostname:
        return None

    scheme = (parsed.scheme or "").lower()
    return f"{scheme}|{hostname.lower()}|{port}|user={has_username}|password={has_password}"


def is_external_cover_url(url: str | None) -> bool:
    """Return True if *url* is a valid http:// or https:// URL."""
    return bool(url and (url.startswith("http://") or url.startswith("https://")))


def is_safe_cover_import_url(url: str) -> bool:
    """Validate that *url* resolves only to globally routable public addresses.

    Performs both direct IP checks and DNS resolution to prevent SSRF attacks.
    Any address that is not publicly routable is refused, including private,
    loopback, link-local, and the carrier-grade-shared range ``100.64.0.0/10``.

    The check is total: an input it can not classify, such as a malformed port
    or a host name that can not be IDNA-encoded, is refused with ``False``
    rather than raised. Callers use this as a boolean gate on untrusted input,
    so a raising helper would surface as a failed import row or an endpoint
    error instead of a refused cover URL.
    """
    try:
        parsed = urlparse(url)
    except Exception:
        return False

    try:
        # ``port`` is a property that parses and range checks its value, so a
        # bad port raises on access, and a host name carrying a lone surrogate
        # can not be IDNA-encoded for the resolution below.
        hostname = parsed.hostname
        port = parsed.port
        has_credentials = bool(parsed.username or parsed.password)
    except (ValueError, UnicodeError):
        return False

    if not hostname:
        return False

    hostname = hostname.lower()
    if hostname in {"localhost", "127.0.0.1", "::1", "0.0.0.0"}:
        return False

    if has_credentials:
        return False

    try:
        ip = ipaddress.ip_address(hostname)
    except ValueError:
        return _resolves_to_unrestricted_host(hostname, port)

    return not _is_restricted_ip(ip)


def _resolves_to_unrestricted_host(hostname: str, port: int | None) -> bool:
    """Return True when every address *hostname* resolves to is unrestricted.

    A name that fails to resolve, or that the resolver stack can not handle at
    all, is refused rather than raised. See :func:`is_safe_cover_import_url`.
    """
    try:
        resolved = socket.getaddrinfo(hostname, port or 80, type=socket.SOCK_STREAM)
    except (OSError, ValueError, UnicodeError):
        return False

    for _, _, _, _, sockaddr in resolved:
        try:
            resolved_ip = ipaddress.ip_address(sockaddr[0])
        except ValueError:
            return False
        if _is_restricted_ip(resolved_ip):
            return False

    return True


#: Non-global IPv6 ranges that :attr:`ipaddress.IPv6Address.is_global` still
#: reports as global in CPython 3.14, so they need their own refusal. Site-local
#: (RFC 4193, deprecated by RFC 3879) was removed from ``is_private`` upstream
#: but is not publicly routable either.
_NON_GLOBAL_IPV6_NETWORKS: tuple[ipaddress.IPv6Network, ...] = (
    ipaddress.IPv6Network("fec0::/10"),
)


def _is_restricted_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Return True unless *ip* is a globally routable public address.

    The check refuses every address that is not actually reachable on the
    public internet, not just the explicitly enumerated categories. Besides
    the private, loopback, link-local, reserved, multicast and unspecified
    ranges this covers everything ``ipaddress`` does not consider globally
    routable, notably the carrier-grade-shared range ``100.64.0.0/10`` used
    by Tailscale node addresses and by some cloud provider metadata services
    (e.g. Alibaba Cloud's ``100.100.100.200``), as well as the deprecated
    IPv6 site-local range ``fec0::/10``. Covers hosted on such addresses are
    refused deliberately.

    Both the IP-literal path and the DNS-resolved path of
    :func:`is_safe_cover_import_url` funnel through here, so the rule is
    stated exactly once.
    """
    return (
        not ip.is_global
        or ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
        or any(ip in network for network in _NON_GLOBAL_IPV6_NETWORKS)
    )


async def import_cover_from_url(
    url: str,
    covers_dir: str | Path,
    user_id: int,
    timeout_seconds: int,
) -> str | None:
    """Download a cover image from *url* and persist it locally.

    Redirects are never followed blindly: the client is created with
    ``follow_redirects=False`` and every hop is re-validated by
    :func:`get_with_safe_redirects` before the next request is issued.

    Delegates to :func:`download_cover` for the actual storage logic.

    Args:
        url: External cover image URL.
        covers_dir: Local directory for cover storage.
        user_id: Owner of the cover.
        timeout_seconds: HTTP request timeout in seconds.

    Returns:
        The local filename on success, or None on failure. A redirect that
        points at a restricted address, a disallowed scheme, or that exceeds
        the hop budget counts as a failure and stores nothing.
    """
    async with httpx.AsyncClient(
        timeout=timeout_seconds,
        follow_redirects=False,
    ) as client:
        return await download_cover(url, covers_dir, SafeRedirectClient(client), user_id)


def _require_safe_cover_url(url: str) -> None:
    """Raise :class:`UnsafeRedirectError` unless *url* passes every safety check.

    Combines the scheme allowlist with the IP and DNS checks from
    :func:`is_safe_cover_import_url`, so a redirect cannot escape to a
    non-HTTP scheme or to a private, loopback, or otherwise restricted host.
    Malformed input is a refusal too rather than a ``ValueError`` or
    ``UnicodeError`` escaping from the checks below, because
    :func:`is_safe_cover_import_url` is total: this function raises only
    :class:`UnsafeRedirectError`.
    """
    if not is_external_cover_url(url):
        raise UnsafeRedirectError(f"Cover URL has a disallowed scheme: {url}")
    if not is_safe_cover_import_url(url):
        raise UnsafeRedirectError(f"Cover URL points to a restricted target: {url}")


def _resolve_redirect(current_url: str, location: str) -> str:
    """Resolve a ``Location`` header value against *current_url*.

    Relative targets are allowed, as permitted by RFC 7231, and are joined
    with the URL that produced the redirect. A value that cannot be encoded,
    such as a path carrying a lone surrogate, is refused the same way an
    invalid URL is: ``httpx.URL`` raises ``UnicodeEncodeError`` for it, and
    this helper only ever reports refusals as :class:`UnsafeRedirectError`.
    """
    try:
        target = httpx.URL(location)
        if target.is_relative_url:
            target = httpx.URL(current_url).join(target)
    except (httpx.InvalidURL, UnicodeError) as exc:
        raise UnsafeRedirectError(f"Invalid redirect target {location!r}: {exc}") from exc

    return str(target)


def carries_readable_body(status_code: int, headers: httpx.Headers) -> bool:
    """Whether the body of a response with *status_code* may be read.

    A success carries the asset the caller asked for. A redirect that names a target
    also has a body worth reading, because the redirect walk below reads every hop
    it follows and a caller with one byte budget for a whole download has to count
    them. Every other status, the error page of a 404 or a 500 among them, carries
    nothing a caller wants, so code that streams a response must refuse it before it
    touches the body rather than read up to its byte budget and only then look at the
    status.

    A redirect that names no target is refused here too, judged by the value of its
    ``Location`` exactly as the walk judges it, so a header that is present but empty
    is no more a target here than it is there. The body of such a hop is of no use to
    anyone: the walk hands the hop back to the caller as a terminal response.
    """
    if 200 <= status_code <= 299:
        return True
    return status_code in _REDIRECT_STATUS_CODES and bool(headers.get("location"))


async def get_with_safe_redirects(
    fetch: Callable[[str], Awaitable[Any]],
    url: str,
    max_hops: int = MAX_REDIRECT_HOPS,
    guard: UrlGuard = _require_safe_cover_url,
) -> Any:
    """Fetch *url* through *fetch*, following redirects one validated hop at a time.

    *fetch* issues exactly one HTTP request for an already validated URL. The
    URL of the initial request and of every redirect target is passed to *guard*
    *before* that request is issued, so a publicly valid host can not redirect
    the client to an internal address.

    Args:
        fetch: Async callable performing a single request for one URL.
        url: The URL the chain starts at.
        max_hops: Maximum number of redirects to follow.
        guard: Callable that refuses a URL that must not be requested, by raising
            a :class:`~app.services.cover_storage.RedirectSafetyError`. It defaults
            to :func:`_require_safe_cover_url`, the cover rule. A caller with
            stricter or simply different URL semantics passes its own: the OIDC
            avatar download requires HTTPS and allows the provider's own
            :func:`~app.services.avatar_storage.is_safe_oidc_picture_url` host.

    Returns:
        The first response that is not a redirect carrying a ``Location``
        header, which may be a terminal 3xx without one.

    Raises:
        UnsafeRedirectError: A URL in the chain is not safe to request.
        TooManyRedirectsError: The chain is longer than *max_hops*.
    """
    current_url = url

    for hop in range(max_hops + 1):
        guard(current_url)
        response = await fetch(current_url)

        if response.status_code not in _REDIRECT_STATUS_CODES:
            return response

        location = response.headers.get("location")
        if not location:
            # Not a redirect httpx would follow either: hand it back so the
            # caller's status and content checks decide what to do with it.
            return response

        current_url = _resolve_redirect(current_url, str(location))
        logger.debug("Following a validated redirect to %s", current_url)

    raise TooManyRedirectsError(
        f"Redirect chain exceeded the budget of {max_hops} hops: {url}"
    )


class SafeRedirectClient:
    """Adapter that makes the redirect requests of ``download_cover`` safe.

    :func:`~app.services.cover_storage.download_cover` only ever calls ``get``
    on the object it is given, so this wrapper satisfies its ``CoverFetcher``
    protocol and interposes the SSRF check on the URL that is requested,
    following any redirect manually. The wrapped client is created with
    ``follow_redirects=False``, which keeps httpx from issuing a request for a
    hop that has not been validated.

    Every caller that hands a client to ``download_cover`` should wrap it in
    this adapter, so that no download path lets httpx follow redirects on its
    own. That currently covers the cover picker and missing-covers flow (here),
    the book import endpoint, and the CSV/JSON data import.
    """

    def __init__(self, client: httpx.AsyncClient, max_hops: int = MAX_REDIRECT_HOPS) -> None:
        self._client = client
        self._max_hops = max_hops

    async def get(self, url: str, **kwargs: Any) -> httpx.Response:
        """Return the response for *url* after following validated redirects."""
        return await get_with_safe_redirects(
            lambda target: self._client.get(target, **kwargs),
            url,
            self._max_hops,
        )
