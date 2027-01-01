"""Pins automatic HEAD support, added in FastAPI 0.170.0 (upstream PR 17052).

Before 0.170.0 a ``HEAD`` request against a ``GET`` route was refused with 405.
Now FastAPI admits ``HEAD`` on every ``GET`` route and answers with the headers
that route produces and no body. No other test in this suite asserted either
behaviour, so an upgrade in either direction would change it silently. These
tests hold the pairing in place: HEAD answers with the status and the headers of
the equivalent GET, never with a body, authentication still guards the route,
and a route without a ``GET`` handler keeps answering 405.

The route targets, all read from the source in this repository:

===============================================  ==========================================
Request                                          Route definition
===============================================  ==========================================
``GET /api/health``                              ``app/routers/health.py:23``
``GET /api/books``                               ``app/routers/books.py:214``
``GET /api/admin/backup``                        ``app/routers/admin.py:25`` (stream at 49)
``POST /api/data/export``                        ``app/routers/data.py:65``
``POST /api/admin/validate-backup``              ``app/routers/admin.py:59``
===============================================  ==========================================
"""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from pytest import MonkeyPatch

#: Plain JSON payload, no authentication dependency.
HEALTH = "/api/health"
#: JSON list behind ``require_user``.
BOOK_LIST = "/api/books"
#: Backup download: a ``StreamingResponse`` behind ``require_admin``.
BACKUP = "/api/admin/backup"
#: POST only, no GET handler.
EXPORT = "/api/data/export"
#: POST only, no GET handler.
VALIDATE_BACKUP = "/api/admin/validate-backup"
#: Nothing is registered at this path.
MISSING = "/api/no-such-endpoint-for-head-tests"

#: Stand-in for the backup ZIP, small enough to compare against a header value.
BACKUP_PAYLOAD = b"librislog-backup-zip-payload"


def test_head_on_plain_json_get_route_is_answered_without_a_body(client: TestClient) -> None:
    """``HEAD /api/health`` answers 200 with the GET headers and an empty body."""
    # FastAPI 0.170 answers HEAD for GET routes; body suppression plus the
    # declared content-length is the visible half of that, so it is asserted
    # rather than assumed.
    get = client.get(HEALTH)
    assert get.status_code == 200
    assert get.content, "the GET body has to be non-empty for the HEAD comparison to mean anything"

    head = client.head(HEALTH)
    assert head.status_code == 200
    assert head.content == b""
    # Starlette sends headers only for HEAD but keeps the declared length, so a
    # client can size a download from a HEAD. Asserting the header is present,
    # and equal to the GET body length, is what pins that contract.
    assert "content-length" in head.headers
    assert head.headers["content-length"] == str(len(get.content))
    assert head.headers["content-type"] == get.headers["content-type"]


def test_head_on_authenticated_json_list_route_is_answered_without_a_body(
    client: TestClient,
) -> None:
    """``HEAD /api/books`` answers 200 with an empty body for an authenticated key."""
    # The 0.170 HEAD support goes through the same dependency stack as GET, so
    # the list route has to answer a HEAD exactly like it answers a GET.
    get = client.get(BOOK_LIST)
    assert get.status_code == 200
    assert get.content

    head = client.head(BOOK_LIST)
    assert head.status_code == 200
    assert head.content == b""
    assert head.headers["content-length"] == str(len(get.content))


def test_head_on_streaming_backup_export_is_answered_without_a_body(
    client: TestClient, monkeypatch: MonkeyPatch
) -> None:
    """``HEAD /api/admin/backup`` answers 200, streams nothing, and returns promptly."""
    # FastAPI 0.170 wraps a StreamingResponse body in a headers-only stream for
    # a HEAD fallback. A route that builds its payload up front still declares
    # the full content-length, which is the pairing worth pinning here.
    calls: list[dict[str, Any]] = []

    def _fake_backup(**kwargs: Any) -> bytes:
        calls.append(kwargs)
        return BACKUP_PAYLOAD

    monkeypatch.setattr("app.routers.admin.create_backup", _fake_backup)

    get = client.get(BACKUP)
    assert get.status_code == 200
    assert get.content == BACKUP_PAYLOAD
    assert calls, "the route has to build its payload on GET for the comparison to mean anything"

    # A body iterator that is awaited but never drained would hang here; the
    # TestClient timeout is what would surface it, and this call returning is
    # the assertion that it does not.
    head = client.head(BACKUP)
    assert head.status_code == 200
    assert head.content == b""
    assert head.headers["content-length"] == str(len(BACKUP_PAYLOAD))
    assert head.headers["content-type"] == "application/zip"
    assert head.headers["content-disposition"].startswith('attachment; filename="librislog-backup-')


@pytest.mark.parametrize("path", [BOOK_LIST, BACKUP])
def test_head_on_get_route_behind_auth_is_refused_like_get(
    client: TestClient, path: str
) -> None:
    """An unauthenticated HEAD is refused with the status the equivalent GET gets."""
    # HEAD support in 0.170 reuses the GET route, so it must not get a cheaper
    # trip past ``require_user``: whatever an anonymous GET is answered with, an
    # anonymous HEAD is answered with the same status.
    with TestClient(client.app) as anon:
        get = anon.get(path)
        head = anon.head(path)

    assert get.status_code == 401, "anonymous GET is refused, which is the pairing being pinned"
    assert head.status_code == get.status_code
    # The 401 detail body arrives on GET only: header-only responses suppress it.
    assert get.content
    assert head.content == b""


@pytest.mark.parametrize("path", [EXPORT, VALIDATE_BACKUP])
def test_head_on_post_only_route_is_still_method_not_allowed(
    client: TestClient, path: str
) -> None:
    """Negative control: a route with no GET handler keeps answering 405 to HEAD."""
    # 0.170 admits HEAD only through a GET route, so this 405 is what makes the
    # 200 assertions above meaningful: without it a client that accepts
    # anything would pass this module.
    assert client.get(path).status_code == 405, "the route has no GET handler to pair with"

    head = client.head(path)
    assert head.status_code == 405
    # FastAPI lists the admitted methods, and adds HEAD to that list only for a
    # GET route, so HEAD must be absent here.
    assert head.headers["allow"] == "POST"
    assert "HEAD" not in head.headers["allow"]


def test_head_on_unknown_path_is_not_found(client: TestClient) -> None:
    """A HEAD for a path no route registers answers 404, not 405 or 200."""
    # Automatic HEAD support must not turn unmatched paths into a HEAD hit: the
    # routing failure has to stay a 404, as it is for GET.
    assert client.get(MISSING).status_code == 404

    head = client.head(MISSING)
    assert head.status_code == 404
    assert head.content == b""
