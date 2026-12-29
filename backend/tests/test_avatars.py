"""Tests for profile picture storage and the avatar APIs."""

import io
import os
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session, select

from app.config import settings
from app.models import AvatarSource, User, UserImage
from app.services import avatar_storage, cover_import
from app.services.avatar_storage import cache_oidc_avatar, cleanup_orphan_avatars
from app.services.cover_import import MAX_REDIRECT_HOPS


def _png_bytes(size: tuple[int, int] = (640, 480)) -> bytes:
    image = Image.new("RGB", size, (40, 90, 140))
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def _upload(client: TestClient, body: bytes | None = None, content_type: str = "image/png"):
    return client.post(
        "/api/profile/avatar/upload",
        files={"file": ("avatar.png", body or _png_bytes(), content_type)},
    )


def test_avatar_options_default_to_animal(client: TestClient) -> None:
    response = client.get("/api/profile/avatar")
    assert response.status_code == 200
    body = response.json()
    assert body["source"] == "animal"
    assert body["avatar_url"] is None
    assert body["has_uploaded_avatar"] is False
    assert body["has_oidc_avatar"] is False


def test_avatar_upload_switch_and_remove(client: TestClient) -> None:
    upload = _upload(client)
    assert upload.status_code == 200
    options = upload.json()
    assert options["source"] == "upload"
    assert options["has_uploaded_avatar"] is True
    assert options["avatar_url"]

    profile = client.get("/api/profile").json()
    assert profile["avatar_url"] == options["avatar_url"]

    served = client.get(options["avatar_url"])
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/webp"
    assert served.headers["x-content-type-options"] == "nosniff"

    animal = client.patch("/api/profile/avatar", json={"source": "animal"})
    assert animal.status_code == 200
    assert animal.json()["source"] == "animal"
    assert animal.json()["avatar_url"] is None

    upload_again = client.patch("/api/profile/avatar", json={"source": "upload"})
    assert upload_again.status_code == 200
    assert upload_again.json()["source"] == "upload"

    removed = client.delete("/api/profile/avatar/upload")
    assert removed.status_code == 200
    assert removed.json()["source"] == "animal"
    assert removed.json()["has_uploaded_avatar"] is False


def test_avatar_source_requires_available_image(client: TestClient) -> None:
    assert client.patch("/api/profile/avatar", json={"source": "upload"}).status_code == 400
    assert client.patch("/api/profile/avatar", json={"source": "oidc"}).status_code == 400
    assert client.patch("/api/profile/avatar", json={"source": "bogus"}).status_code == 422


def test_avatar_upload_rejects_invalid_images(client: TestClient) -> None:
    assert _upload(client, b"not an image").status_code == 422
    assert _upload(client, _png_bytes(), content_type="image/svg+xml").status_code == 422


def test_cleanup_orphan_avatars(
    client: TestClient,
    session: Session,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "avatars_dir", str(tmp_path))

    referenced = tmp_path / "1__upload__referenced.webp"
    orphan = tmp_path / "1__upload__orphan.webp"
    recent = tmp_path / "1__upload__recent.webp"
    for path in (referenced, orphan, recent):
        path.write_bytes(b"data")

    # Make the orphan old enough to be eligible, and keep the recent file fresh.
    old = time.time() - 7200
    os.utime(orphan, (old, old))

    owner = session.exec(select(User)).first()
    assert owner is not None and owner.id is not None
    session.add(
        UserImage(
            user_id=owner.id,
            kind="avatar",
            variant="upload",
            filename=referenced.name,
            content_type="image/webp",
            byte_size=4,
        )
    )
    session.commit()

    deleted = cleanup_orphan_avatars(session, grace_minutes=60)
    assert deleted == 1
    assert orphan.exists() is False
    assert referenced.exists() is True
    assert recent.exists() is True


def test_public_profile_avatar_section(client: TestClient) -> None:
    uploaded = _upload(client)
    assert uploaded.status_code == 200

    created = client.post(
        "/api/profile/share-links",
        json={
            "name": "Avatar link",
            "audience": "public",
            "visibility_config": {
                "sections": ["username", "user_info", "avatar"],
                "statistics": [],
            },
        },
    )
    assert created.status_code == 201
    token = created.json()["token"]

    profile = client.get(f"/api/public-profiles/{token}", headers={"X-API-Key": ""})
    assert profile.status_code == 200
    assert "/avatar?v=" in profile.json()["owner"]["avatar_url"]

    avatar = client.get(f"/api/public-profiles/{token}/avatar", headers={"X-API-Key": ""})
    assert avatar.status_code == 200
    assert avatar.headers["content-type"] == "image/webp"

    link_id = created.json()["link"]["id"]
    updated = client.patch(
        f"/api/profile/share-links/{link_id}",
        json={
            "visibility_config": {
                "sections": ["username", "user_info"],
                "statistics": [],
            }
        },
    )
    assert updated.status_code == 200

    hidden_profile = client.get(f"/api/public-profiles/{token}", headers={"X-API-Key": ""})
    assert hidden_profile.json()["owner"]["avatar_url"] is None
    hidden_avatar = client.get(f"/api/public-profiles/{token}/avatar", headers={"X-API-Key": ""})
    assert hidden_avatar.status_code == 404


def test_oidc_picture_url_validation() -> None:
    from app.services.avatar_storage import is_safe_oidc_picture_url

    assert is_safe_oidc_picture_url("http://example.com/avatar.png") is False
    assert is_safe_oidc_picture_url("ftp://example.com/avatar.png") is False
    assert is_safe_oidc_picture_url("https://user:pass@example.com/avatar.png") is False
    assert is_safe_oidc_picture_url("https://example.com/avatar.png#fragment") is False
    assert is_safe_oidc_picture_url("https://example.com/" + "a" * 3000) is False
    assert is_safe_oidc_picture_url("https://127.0.0.1/avatar.png") is False
    assert is_safe_oidc_picture_url("https://localhost/avatar.png") is False


def test_delete_all_user_avatar_images(
    client: TestClient,
    session: Session,
) -> None:
    from app.services.avatar_storage import delete_avatar_file
    from app.services.avatar import delete_all_user_avatar_images

    uploaded = _upload(client)
    assert uploaded.status_code == 200
    me = client.get("/api/auth/me").json()
    user_id = me["id"]

    image = session.exec(
        select(UserImage).where(UserImage.user_id == user_id, UserImage.variant == "upload")
    ).first()
    assert image is not None
    filename = image.filename
    assert filename is not None

    removed = delete_all_user_avatar_images(session, user_id)
    session.commit()
    assert removed == [filename]
    assert session.exec(select(UserImage).where(UserImage.user_id == user_id)).first() is None
    delete_avatar_file(filename, settings.avatars_dir)


def test_load_avatar_urls_returns_one_url_per_user(
    client: TestClient,
    session: Session,
) -> None:
    from app.services.avatar import load_avatar_urls

    assert _upload(client).status_code == 200
    me = client.get("/api/auth/me").json()
    user = session.get(User, me["id"])
    assert user is not None
    urls = load_avatar_urls(session, [user])
    assert set(urls) == {user.id}
    assert urls[user.id] is not None


def test_upload_size_limit(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "avatar_max_upload_mb", 0)
    response = _upload(client)
    assert response.status_code == 413


def test_authenticated_only_public_avatar_requires_login(client: TestClient) -> None:
    assert _upload(client).status_code == 200
    created = client.post(
        "/api/profile/share-links",
        json={
            "name": "Private avatar",
            "audience": "authenticated",
            "visibility_config": {"sections": ["avatar"], "statistics": []},
        },
    )
    assert created.status_code == 201
    token = created.json()["token"]

    anonymous = client.get(
        f"/api/public-profiles/{token}/avatar",
        headers={"X-API-Key": ""},
    )
    assert anonymous.status_code == 401


def test_oidc_unlink_falls_back_to_upload(
    client: TestClient,
    session: Session,
) -> None:
    from app.models import OidcLink

    assert _upload(client).status_code == 200
    me = client.get("/api/auth/me").json()
    user = session.get(User, me["id"])
    assert user is not None and user.id is not None
    user.avatar_source = AvatarSource.oidc
    session.add(
        UserImage(
            user_id=user.id,
            kind="avatar",
            variant="oidc",
            filename="missing-oidc.webp",
            content_type="image/webp",
        )
    )
    session.add(
        OidcLink(user_id=user.id, provider_id="test", oidc_sub="unlink-sub")
    )
    session.commit()

    response = client.delete("/api/oidc/unlink")
    assert response.status_code == 204

    session.refresh(user)
    assert user.avatar_source == AvatarSource.upload


def test_authenticated_avatar_endpoint_denies_other_users(
    client: TestClient,
    create_user_with_key,
) -> None:
    assert _upload(client).status_code == 200
    me = client.get("/api/auth/me").json()
    _, other_key = create_user_with_key(email="other@example.com")

    response = client.get(
        f"/api/users/{me['id']}/avatar",
        headers={"X-API-Key": other_key},
    )
    assert response.status_code == 404


def test_authenticated_only_public_avatar_serves_logged_in_viewer(client: TestClient) -> None:
    assert _upload(client).status_code == 200
    created = client.post(
        "/api/profile/share-links",
        json={
            "name": "Private avatar viewer",
            "audience": "authenticated",
            "visibility_config": {"sections": ["avatar"], "statistics": []},
        },
    )
    assert created.status_code == 201
    token = created.json()["token"]

    response = client.get(f"/api/public-profiles/{token}/avatar")
    assert response.status_code == 200
    assert response.headers["cache-control"].startswith("private")


def test_oidc_picture_url_allows_the_provider_host() -> None:
    from app.services.avatar_storage import is_safe_oidc_picture_url

    assert (
        is_safe_oidc_picture_url(
            "https://127.0.0.1/profile-picture.png",
            trusted_private_host="127.0.0.1",
        )
        is True
    )
    assert (
        is_safe_oidc_picture_url(
            "https://10.0.0.5/profile-picture.png",
            trusted_private_host="10.0.0.5",
        )
        is True
    )
    assert is_safe_oidc_picture_url("https://127.0.0.1/profile-picture.png") is False
    assert (
        is_safe_oidc_picture_url(
            "https://10.0.0.5/profile-picture.png",
            trusted_private_host="id.example.com",
        )
        is False
    )


# ── OIDC picture download over validated redirects ────────────────────────────
#
# A provider whose picture URL redirects, to a CDN or to a second path on its own
# host, is the common case, so the avatar download has to follow redirects. It may
# only do so one validated hop at a time, under the hop budget the cover paths
# already use, and with one byte budget for the whole chain rather than one per hop.

#: Globally routable address the host names below are resolved to.
_PUBLIC_IP: str = "93.184.216.34"
#: A private address: refused by every rule except the trusted provider host one.
_PRIVATE_IP: str = "10.0.0.5"
_PROVIDER_URL: str = "https://id.example.com/profile-picture.png"
_PROVIDER_REDIRECT_URL: str = "https://id.example.com/media/profile-picture.png"
_CDN_URL: str = "https://cdn.example.org/profile-picture.png"
_PRIVATE_IP_URL: str = f"https://{_PRIVATE_IP}/profile-picture.png"
_PRIVATE_HOST_URL: str = "https://lan-cdn.example.net/profile-picture.png"
#: Byte cap every download in this section is given explicitly, so none of these
#: tests depends on the configured default.
_LIMIT: int = 100_000
#: A picture body large enough to trip the small caps the cap tests pass.
_OVERSIZED_BODY: bytes = b"X" * 4_000
#: What a provider answers with when it has no picture: an HTML error page, small
#: enough to fit any budget, so only a status check can keep it from being read.
_ERROR_PAGE: bytes = b"<html><body>Internal Server Error</body></html>" * 4
#: How many bytes the fake response streams out at a time.
_CHUNK: int = 64
_USER_ID: int = 7
_TIMEOUT: float = 5.0


class _FakePictureResponse:
    """Minimal streamed httpx response for the avatar download tests."""

    def __init__(
        self,
        status_code: int = 200,
        headers: httpx.Headers | None = None,
        body: bytes = b"",
    ) -> None:
        self.status_code = status_code
        self.headers = headers if headers is not None else httpx.Headers()
        self._body = body
        #: Bytes this response has handed out. A response whose body was never
        #: iterated stays at zero, which is how the refusal tests below show that
        #: a hop was refused before any of it was streamed.
        self.bytes_served = 0

    async def aiter_bytes(self) -> AsyncIterator[bytes]:
        for start in range(0, len(self._body), _CHUNK):
            chunk = self._body[start : start + _CHUNK]
            self.bytes_served += len(chunk)
            yield chunk


class _FakePictureRequest:
    """The async context manager that ``client.stream("GET", url)`` returns."""

    def __init__(self, response: _FakePictureResponse) -> None:
        self._response = response

    async def __aenter__(self) -> _FakePictureResponse:
        return self._response

    async def __aexit__(self, *_exc_info: object) -> None:
        return None


class _FakePictureClient:
    """Serves pre-built streamed responses and records every requested URL.

    It has no redirect handling of its own, which is how the ``follow_redirects=False``
    client the production code builds behaves: a hop that never reaches this client
    was never requested. That is what lets the refusal tests below show an unsafe
    target was not fetched, rather than only that nothing was stored.
    """

    def __init__(self, routes: dict[str, _FakePictureResponse]) -> None:
        self._routes = routes
        self.requested: list[str] = []

    async def __aenter__(self) -> "_FakePictureClient":
        return self

    async def __aexit__(self, *_exc_info: object) -> None:
        return None

    def stream(self, _method: str, url: str, **_kwargs: Any) -> _FakePictureRequest:
        self.requested.append(url)
        return _FakePictureRequest(self._routes.get(url, _FakePictureResponse(404)))


def _install_fake_client(
    monkeypatch: pytest.MonkeyPatch,
    client: _FakePictureClient,
) -> dict[str, Any]:
    """Route ``avatar_storage``'s client construction to *client*.

    Returns the keyword arguments ``avatar_storage`` built the client with, so a
    test can pin the redirect policy it asks httpx for.
    """
    captured: dict[str, Any] = {}

    def _factory(**kwargs: Any) -> _FakePictureClient:
        captured.update(kwargs)
        return client

    monkeypatch.setattr(avatar_storage.httpx, "AsyncClient", _factory)
    return captured


def _resolve_hosts(monkeypatch: pytest.MonkeyPatch, ip_by_host: dict[str, str]) -> None:
    """Resolve exactly the declared host names, and only to the given addresses.

    An undeclared name resolves to nothing, which the SSRF checks refuse, so no test
    in this section can depend on the resolver of the machine it runs on.
    """

    def _getaddrinfo(host: object, *_args: Any, **_kwargs: Any) -> list[Any]:
        address = ip_by_host.get(str(host))
        if address is None:
            raise OSError(f"{host!r} resolves nothing in this test")
        return [(None, None, None, None, (address, 443))]

    monkeypatch.setattr(cover_import.socket, "getaddrinfo", _getaddrinfo)


def _redirect(location: str, body: bytes = b"") -> _FakePictureResponse:
    """A 302 response pointing at *location*, optionally carrying *body*."""
    return _FakePictureResponse(302, httpx.Headers({"location": location}), body)


def _picture_with(body: bytes) -> _FakePictureResponse:
    """A successful picture response carrying *body*."""
    headers = httpx.Headers({"content-type": "image/png"})
    return _FakePictureResponse(200, headers, body)


def _picture() -> _FakePictureResponse:
    """A successful picture response."""
    return _picture_with(_png_bytes())


def _oversized_picture() -> _FakePictureResponse:
    """A successful picture response whose body is large for the test caps."""
    return _picture_with(_OVERSIZED_BODY)


def _chain(hops: int) -> tuple[dict[str, _FakePictureResponse], list[str]]:
    """Build a redirect chain of *hops* redirects that ends in a picture.

    Returns the route table and the ordered list of URLs in the chain.
    """
    urls = [f"https://cdn.example.org/picture-{index}.png" for index in range(hops + 1)]
    routes = {url: _redirect(urls[index + 1]) for index, url in enumerate(urls[:-1])}
    routes[urls[-1]] = _picture()
    return routes, urls


def _stored_avatar_names(avatars_dir: Path) -> list[str]:
    """Every file name in the avatar directory, for "nothing was stored" checks."""
    return sorted(path.name for path in avatars_dir.iterdir())


def _fetch_kwargs(max_bytes: int = _LIMIT) -> dict[str, Any]:
    """The download arguments shared by the tests in this section."""
    return {"timeout": _TIMEOUT, "max_bytes": max_bytes}


@pytest.mark.anyio
async def test_cache_oidc_avatar_builds_its_client_without_client_side_redirects(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The httpx client must be built with redirect following switched off."""
    client = _FakePictureClient({_PROVIDER_URL: _picture()})
    captured = _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is not None
    assert captured["follow_redirects"] is False
    assert captured["timeout"] == _TIMEOUT


@pytest.mark.anyio
async def test_cache_oidc_avatar_still_stores_a_direct_response(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A picture URL that does not redirect keeps behaving exactly as before."""
    client = _FakePictureClient({_PROVIDER_URL: _picture()})
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is not None
    assert stored.filename.startswith(f"{_USER_ID}__oidc__")
    assert stored.content_type == "image/webp"
    assert (tmp_path / stored.filename).read_bytes().startswith(b"RIFF")
    assert client.requested == [_PROVIDER_URL]


@pytest.mark.anyio
async def test_cache_oidc_avatar_reads_a_successful_picture(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A successful hop is streamed in full, counter and stored file both agreeing.

    Kept separate from the test above so a future refactor that stops counting
    bytes, or stops reading a success, fails here rather than silently turning the
    refusal tests into tautologies.
    """
    picture = _picture_with(_png_bytes(size=(64, 64)))
    client = _FakePictureClient({_PROVIDER_URL: picture})
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is not None
    assert picture.bytes_served == len(_png_bytes(size=(64, 64)))
    assert (tmp_path / stored.filename).read_bytes().startswith(b"RIFF")


@pytest.mark.anyio
async def test_cache_oidc_avatar_follows_one_redirect_to_a_safe_host(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A provider picture that redirects to a public CDN still gets cached."""
    client = _FakePictureClient({_PROVIDER_URL: _redirect(_CDN_URL), _CDN_URL: _picture()})
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP, "cdn.example.org": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is not None
    assert stored.filename.startswith(f"{_USER_ID}__oidc__")
    assert (tmp_path / stored.filename).exists()
    assert client.requested == [_PROVIDER_URL, _CDN_URL]


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_an_error_status_after_a_redirect(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A redirect to a host that answers 404 stores nothing."""
    routes = {_PROVIDER_URL: _redirect(_CDN_URL), _CDN_URL: _FakePictureResponse(404)}
    client = _FakePictureClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP, "cdn.example.org": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is None
    assert client.requested == [_PROVIDER_URL, _CDN_URL]
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_an_error_page_without_reading_its_body(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A 404 error page is refused before a single byte of it is streamed.

    The page fits the byte budget, and its declared length is unknown rather than
    too large, so nothing but a status check that precedes the read can keep the
    provider's HTML out of the download.
    """
    error = _FakePictureResponse(404, httpx.Headers({"content-type": "text/html"}), _ERROR_PAGE)
    client = _FakePictureClient({_PROVIDER_URL: error})
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is None
    assert client.requested == [_PROVIDER_URL]
    assert error.bytes_served == 0
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_a_server_error_page_after_a_redirect_without_reading_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The same refusal holds for a hop reached through a redirect.

    The status check belongs to the hop that answers, not to the end of the walk,
    so a chain that lands on a 500 has its error page left unread too.
    """
    error = _FakePictureResponse(500, httpx.Headers({"content-type": "text/html"}), _ERROR_PAGE)
    routes = {_PROVIDER_URL: _redirect(_CDN_URL), _CDN_URL: error}
    client = _FakePictureClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP, "cdn.example.org": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is None
    assert client.requested == [_PROVIDER_URL, _CDN_URL]
    assert error.bytes_served == 0
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_a_terminal_redirect_without_a_location_without_reading_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A 3xx the walk hands back because it names no target is not read either.

    Only a success, or a redirect that does carry a ``Location`` whose body counts
    against the download budget, may have its bytes streamed.
    """
    hop = _FakePictureResponse(302, httpx.Headers({"content-type": "text/html"}), _ERROR_PAGE)
    client = _FakePictureClient({_PROVIDER_URL: hop})
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is None
    assert client.requested == [_PROVIDER_URL]
    assert hop.bytes_served == 0
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_a_redirect_with_an_empty_location_without_reading_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A 302 whose Location is empty leads nowhere, so its page is not streamed either.

    The walk decides by value, not by presence, so a header spelling itself out with
    nothing in it must reach the same unread refusal as no header at all.
    """
    hop = _FakePictureResponse(
        302, httpx.Headers({"location": "", "content-type": "text/html"}), _ERROR_PAGE
    )
    client = _FakePictureClient({_PROVIDER_URL: hop})
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is None
    assert client.requested == [_PROVIDER_URL]
    assert hop.bytes_served == 0
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_a_redirect_to_a_private_address(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A public provider must not be able to send the download to an internal IP."""
    routes = {_PROVIDER_URL: _redirect(_PRIVATE_IP_URL), _PRIVATE_IP_URL: _picture()}
    client = _FakePictureClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is None
    assert client.requested == [_PROVIDER_URL], "the private redirect target was requested"
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_a_redirect_to_a_private_host_that_is_not_the_provider(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The trusted provider host allowance does not extend to a hop on another host."""
    routes = {_PROVIDER_URL: _redirect(_PRIVATE_HOST_URL), _PRIVATE_HOST_URL: _picture()}
    client = _FakePictureClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP, "lan-cdn.example.net": _PRIVATE_IP})

    stored = await cache_oidc_avatar(
        _PROVIDER_URL,
        tmp_path,
        _USER_ID,
        trusted_private_host="id.example.com",
        **_fetch_kwargs(),
    )

    assert stored is None
    assert client.requested == [_PROVIDER_URL], "the private hop was requested"
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_follows_a_redirect_to_the_trusted_provider_host(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A hop that stays on the provider's own host is allowed, even on a LAN address."""
    routes = {
        _PROVIDER_URL: _redirect(_PROVIDER_REDIRECT_URL),
        _PROVIDER_REDIRECT_URL: _picture(),
    }
    client = _FakePictureClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PRIVATE_IP})

    stored = await cache_oidc_avatar(
        _PROVIDER_URL,
        tmp_path,
        _USER_ID,
        trusted_private_host="id.example.com",
        **_fetch_kwargs(),
    )

    assert stored is not None
    assert (tmp_path / stored.filename).exists()
    assert client.requested == [_PROVIDER_URL, _PROVIDER_REDIRECT_URL]


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_a_redirect_to_a_disallowed_scheme(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A redirect away from HTTPS is refused and never requested."""
    client = _FakePictureClient({_PROVIDER_URL: _redirect("http://cdn.example.org/pic.png")})
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP, "cdn.example.org": _PUBLIC_IP})

    stored = await cache_oidc_avatar(_PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is None
    assert client.requested == [_PROVIDER_URL]
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_a_redirect_chain_beyond_the_hop_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A chain longer than the shared hop budget stops without storing anything."""
    routes, urls = _chain(MAX_REDIRECT_HOPS + 1)
    client = _FakePictureClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"cdn.example.org": _PUBLIC_IP})

    stored = await cache_oidc_avatar(urls[0], tmp_path, _USER_ID, **_fetch_kwargs())

    assert stored is None
    assert client.requested == urls[: MAX_REDIRECT_HOPS + 1]
    assert urls[-1] not in client.requested
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_size_cap_trips_on_the_redirected_response(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The size checks apply to the hop that finally answers with the picture."""
    routes = {_PROVIDER_URL: _redirect(_CDN_URL), _CDN_URL: _oversized_picture()}
    client = _FakePictureClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP, "cdn.example.org": _PUBLIC_IP})

    stored = await cache_oidc_avatar(
        _PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs(max_bytes=2_000)
    )

    assert stored is None
    assert client.requested == [_PROVIDER_URL, _CDN_URL]
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_refuses_a_redirected_response_that_declares_too_many_bytes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A declared length the remaining budget cannot hold refuses the hop at once.

    The first hop has used 3000 of the 7999 byte budget, and the picture this
    response really sends is only about 1900 bytes, so nothing but the declared
    length can refuse it: without that check the download finishes and stores a
    file.
    """
    consumed_by_first_hop = 3_000
    declared = 5_000
    second_headers = httpx.Headers(
        {"content-type": "image/png", "content-length": str(declared)}
    )
    routes = {
        _PROVIDER_URL: _redirect(_CDN_URL, body=b"y" * consumed_by_first_hop),
        _CDN_URL: _FakePictureResponse(200, second_headers, _png_bytes()),
    }
    client = _FakePictureClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP, "cdn.example.org": _PUBLIC_IP})

    stored = await cache_oidc_avatar(
        _PROVIDER_URL,
        tmp_path,
        _USER_ID,
        **_fetch_kwargs(max_bytes=consumed_by_first_hop + declared - 1),
    )

    assert stored is None
    assert client.requested == [_PROVIDER_URL, _CDN_URL]
    assert _stored_avatar_names(tmp_path) == []


@pytest.mark.anyio
async def test_cache_oidc_avatar_size_cap_covers_every_hop_of_the_chain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One download may not fetch the byte cap once per hop.

    The redirect hop carries 4000 bytes and the picture on the last hop its own
    size, so a cap that restarted at every hop would accept this chain at a limit
    below the two together. A budget for the download as a whole refuses it, and
    the same routes pass at a limit that is exactly their sum.
    """
    total = len(_OVERSIZED_BODY) + len(_png_bytes())
    routes = {
        _PROVIDER_URL: _redirect(_CDN_URL, body=_OVERSIZED_BODY),
        _CDN_URL: _picture_with(_png_bytes()),
    }

    client = _FakePictureClient(routes)
    _install_fake_client(monkeypatch, client)
    _resolve_hosts(monkeypatch, {"id.example.com": _PUBLIC_IP, "cdn.example.org": _PUBLIC_IP})

    refused = await cache_oidc_avatar(
        _PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs(max_bytes=total - 1)
    )

    assert refused is None
    assert client.requested == [_PROVIDER_URL, _CDN_URL]
    assert _stored_avatar_names(tmp_path) == []

    stored = await cache_oidc_avatar(
        _PROVIDER_URL, tmp_path, _USER_ID, **_fetch_kwargs(max_bytes=total)
    )

    assert stored is not None
    assert (tmp_path / stored.filename).exists()
    assert client.requested == [_PROVIDER_URL, _CDN_URL, _PROVIDER_URL, _CDN_URL]
