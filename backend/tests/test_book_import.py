"""Unit tests for app.services.book_import module."""

import inspect
import json
import re
import traceback
from datetime import datetime, timezone
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from app.schemas import BookImportCandidate
from app.services import book_import as bi
from app.services import cover_import
from app.services.cover_import import MAX_REDIRECT_HOPS


@pytest.fixture(autouse=True)
def _all_sources_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    """Turn every import source on for this module.

    The orchestration tests here assert on which sources run, not on the shipped
    defaults, which are covered in test_main.py. Enabling them explicitly also keeps
    the suite independent of whatever the developer's .env happens to contain.
    """
    for spec in bi._build_sources(""):
        monkeypatch.setattr(bi.settings, f"{spec.stage}_import_search_enabled", True)
    # Google Books is the fallback, not a registry entry.
    monkeypatch.setattr(bi.settings, "google_books_import_search_enabled", True)


#: A public address every hostname resolves to in this module, so the cover
#: URL safety checks never touch real DNS. Same value as the helpers in
#: test_cover_import.py and test_import.py; it is globally routable.
PUBLIC_IP: str = "93.184.216.34"


@pytest.fixture(autouse=True)
def _dns_resolves_publicly(monkeypatch: pytest.MonkeyPatch) -> None:
    """Pin ``cover_import``'s DNS to one public address for the whole module.

    ``is_safe_cover_import_url`` resolves host names before a cover URL is
    probed; the tests here use placeholder host names, so resolution is
    pinned rather than performed. Tests that need a name to resolve into a
    restricted range re-patch ``getaddrinfo`` themselves.
    """
    monkeypatch.setattr(
        cover_import.socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [(None, None, None, None, (PUBLIC_IP, 443))],
    )


# ── SourceBackendError ─────────────────────────────────────────────────────────

def test_source_backend_error_with_status() -> None:
    exc = bi.SourceBackendError("open_library", 503)
    assert exc.source == "open_library"
    assert exc.status_code == 503
    assert "open_library backend error" in str(exc)


def test_source_backend_error_without_status() -> None:
    exc = bi.SourceBackendError("google_books")
    assert exc.status_code is None


@pytest.mark.parametrize(
    ("status_code", "expected"),
    [
        (429, "rate_limited"),
        (None, "unreachable"),
        (500, "unexpected_response"),
        (400, "unexpected_response"),
    ],
)
def test_source_backend_error_has_a_machine_readable_reason(
    status_code: int | None, expected: str
) -> None:
    exc = bi.SourceBackendError("bnf", status_code)
    assert exc.reason == expected


# ── _truncate_api_key ──────────────────────────────────────────────────────────

def test_truncate_api_key_empty() -> None:
    assert bi._truncate_api_key("") == "<empty>"
    assert bi._truncate_api_key(None) == "<empty>"  # ty: ignore[invalid-argument-type]


def test_truncate_api_key_short() -> None:
    assert bi._truncate_api_key("abcd") == "ab...cd"


def test_truncate_api_key_long() -> None:
    assert bi._truncate_api_key("1234567890abcdef") == "1234...cdef"


# ── search_with_progress ──────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_search_with_progress_google_only_no_key() -> None:
    events = []
    async for e in bi.search_with_progress("query", "title", mode="google_only"):
        events.append(e)
    assert any(e.get("stage") == "google_books" and e.get("status") == "skipped" for e in events)


@pytest.mark.anyio
async def test_search_with_progress_google_only_success(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_candidate = BookImportCandidate(title="Book", source="google_books")
    monkeypatch.setattr(bi, "_search_google_books", AsyncMock(return_value=[fake_candidate]))

    events = []
    async for e in bi.search_with_progress("query", "title", api_key="key", mode="google_only"):
        events.append(e)
    assert any(e.get("stage") == "google_books" and e.get("status") == "done" for e in events)
    complete = [e for e in events if e.get("stage") == "complete"][0]
    assert len(complete["results"]) == 1


@pytest.mark.anyio
async def test_search_with_progress_google_only_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        bi, "_search_google_books",
        AsyncMock(side_effect=bi.SourceBackendError("google_books", 500)),
    )

    events = []
    async for e in bi.search_with_progress("query", "title", api_key="key", mode="google_only"):
        events.append(e)
    assert any(e.get("stage") == "google_books" and e.get("status") == "error" for e in events)


@pytest.mark.anyio
async def test_search_with_progress_auto_ol_and_hc(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_ol = BookImportCandidate(title="OL Book", source="open_library")
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[fake_ol]))
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    events = []
    async for e in bi.search_with_progress("query", "title", hardcover_api_token="token"):
        events.append(e)
    assert any(e.get("stage") == "open_library" and e.get("status") == "searching" for e in events)
    assert any(e.get("stage") == "hardcover" and e.get("status") == "searching" for e in events)
    assert any(e.get("stage") == "open_library" and e.get("status") == "done" for e in events)


@pytest.mark.anyio
async def test_search_with_progress_auto_hc_skipped_no_token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))
    events = []
    async for e in bi.search_with_progress("query", "title"):
        events.append(e)
    assert any(e.get("stage") == "hardcover" and e.get("status") == "skipped" for e in events)
    # A skipped source must be reported exactly once: never also as a result count.
    hardcover = [e for e in events if e.get("stage") == "hardcover"]
    assert len(hardcover) == 1


@pytest.mark.anyio
async def test_search_with_progress_auto_fallback_google(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))
    fake_gb = BookImportCandidate(title="GB Book", source="google_books")
    monkeypatch.setattr(bi, "_search_google_books", AsyncMock(return_value=[fake_gb]))

    events = []
    async for e in bi.search_with_progress("query", "title", api_key="key"):
        events.append(e)
    assert any(e.get("stage") == "google_books" and e.get("status") == "done" for e in events)
    complete = [e for e in events if e.get("stage") == "complete"][0]
    assert len(complete["results"]) == 1


@pytest.mark.anyio
async def test_search_with_progress_auto_fallback_google_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        bi, "_search_google_books",
        AsyncMock(side_effect=bi.SourceBackendError("google_books", 500)),
    )

    events = []
    async for e in bi.search_with_progress("query", "title", api_key="key"):
        events.append(e)
    assert any(e.get("stage") == "google_books" and e.get("status") == "error" for e in events)


@pytest.mark.anyio
async def test_search_with_progress_general_exception(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(side_effect=RuntimeError("boom")))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    events = []
    async for e in bi.search_with_progress("query", "title"):
        events.append(e)
    assert any(e.get("stage") == "open_library" and e.get("status") == "error" for e in events)


@pytest.mark.parametrize(
    ("status_code", "expected"),
    [
        (429, "rate_limited"),
        (None, "unreachable"),
        (503, "unexpected_response"),
    ],
)
@pytest.mark.anyio
async def test_search_with_progress_carries_the_source_failure_reason(
    monkeypatch: pytest.MonkeyPatch, status_code: int | None, expected: str
) -> None:
    monkeypatch.setattr(
        bi,
        "_search_open_library",
        AsyncMock(side_effect=bi.SourceBackendError("open_library", status_code)),
    )
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    events = []
    async for event in bi.search_with_progress("query", "title"):
        events.append(event)

    assert {
        "stage": "open_library",
        "status": "error",
        "reason": expected,
    } in events


# ── search ─────────────────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_search_ol_exception(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        bi, "_search_open_library",
        AsyncMock(side_effect=bi.SourceBackendError("open_library", 503)),
    )
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    results = await bi.search("query", "title")
    assert results == []


@pytest.mark.anyio
async def test_search_ol_generic_exception(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        bi, "_search_open_library",
        AsyncMock(side_effect=RuntimeError("boom")),
    )
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    results = await bi.search("query", "title")
    assert results == []


@pytest.mark.anyio
async def test_search_ol_generic_exception_with_hc(monkeypatch: pytest.MonkeyPatch) -> None:
    """OL throws generic exception while HC succeeds — covers line 253."""
    monkeypatch.setattr(
        bi, "_search_open_library",
        AsyncMock(side_effect=RuntimeError("boom")),
    )
    fake_hc = BookImportCandidate(title="HC Book", source="hardcover")
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[fake_hc]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    results = await bi.search("query", "title", hardcover_api_token="token")
    assert len(results) == 1


@pytest.mark.anyio
async def test_search_hc_exception(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        bi, "_search_hardcover",
        AsyncMock(side_effect=RuntimeError("boom")),
    )
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    results = await bi.search("query", "title", hardcover_api_token="token")
    assert results == []


@pytest.mark.anyio
async def test_search_fallback_google_no_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    results = await bi.search("query", "title")
    assert results == []


@pytest.mark.anyio
async def test_search_fallback_google_success(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))
    fake = BookImportCandidate(title="Book", source="google_books")
    monkeypatch.setattr(bi, "_search_google_books", AsyncMock(return_value=[fake]))

    results = await bi.search("query", "title", api_key="key")
    assert len(results) == 1


@pytest.mark.anyio
async def test_search_fallback_google_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        bi, "_search_google_books",
        AsyncMock(side_effect=bi.SourceBackendError("google_books", 500)),
    )

    results = await bi.search("query", "title", api_key="key")
    assert results == []


# ── _search_open_library ───────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_search_open_library_isbn(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.json.return_value = {
        "docs": [{"title": "Book", "isbn": ["9781234567897"]}]
    }
    fake_client = AsyncMock()
    fake_client.get.return_value = fake_resp

    results = await bi._search_open_library("9781234567897", "isbn", fake_client)
    assert len(results) == 1
    assert results[0].title == "Book"


@pytest.mark.anyio
async def test_search_open_library_http_status_error() -> None:
    fake_resp = MagicMock()
    fake_resp.status_code = 503
    fake_resp.text = "error"
    exc = httpx.HTTPStatusError("err", request=MagicMock(), response=fake_resp)
    fake_client = AsyncMock()
    fake_client.get.side_effect = exc

    with pytest.raises(bi.SourceBackendError) as exc_info:
        await bi._search_open_library("query", "title", fake_client)
    assert exc_info.value.status_code == 503


@pytest.mark.anyio
async def test_search_open_library_http_error() -> None:
    fake_client = AsyncMock()
    fake_client.get.side_effect = httpx.ConnectError("failed")

    with pytest.raises(bi.SourceBackendError) as exc_info:
        await bi._search_open_library("query", "title", fake_client)
    assert exc_info.value.status_code is None


# ── map_open_library ───────────────────────────────────────────────────────────

def test_map_open_library_full() -> None:
    doc = {
        "title": "Book",
        "author_name": ["Author"],
        "isbn": ["9781234567897"],
        "publisher": ["Pub"],
        "first_publish_year": 2024,
        "number_of_pages_median": 300,
        "subject": ["Fiction", "Sci-Fi"],
        "cover_i": 12345,
        "language": ["eng"],
    }
    c = bi.map_open_library(doc)
    assert c.title == "Book"
    assert c.author == "Author"
    assert c.isbn == "9781234567897"
    assert c.publisher == "Pub"
    assert c.published_year == 2024
    assert c.page_count == 300
    assert c.language == "EN"
    assert c.tags == "Fiction, Sci-Fi"
    assert c.cover_url is not None
    assert c.source == "open_library"


def test_map_open_library_minimal() -> None:
    doc = {"title": "Book"}
    c = bi.map_open_library(doc)
    assert c.title == "Book"
    assert c.author is None
    assert c.isbn is None
    assert c.cover_url is None


# ── _search_google_books ───────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_search_google_books_retry_then_success(monkeypatch: pytest.MonkeyPatch) -> None:
    resp = MagicMock()
    resp.status_code = 429
    resp.content = b""
    resp.is_success = False
    success_resp = MagicMock()
    success_resp.status_code = 200
    success_resp.content = b'{"items": []}'
    success_resp.is_success = True
    success_resp.json.return_value = {"items": []}

    fake_client = AsyncMock()
    fake_client.get.side_effect = [resp, success_resp]

    # Patch asyncio.sleep to avoid actual delays
    monkeypatch.setattr(bi.asyncio, "sleep", AsyncMock())

    results = await bi._search_google_books("query", "title", "key", fake_client)
    assert results == []
    assert fake_client.get.call_count == 2


@pytest.mark.anyio
async def test_search_google_books_max_retries_exceeded(monkeypatch: pytest.MonkeyPatch) -> None:
    responses = []
    for _ in range(4):
        resp = MagicMock()
        resp.status_code = 503
        resp.content = b""
        resp.is_success = False
        responses.append(resp)

    fake_client = AsyncMock()
    fake_client.get.side_effect = responses
    monkeypatch.setattr(bi.asyncio, "sleep", AsyncMock())

    with pytest.raises(bi.SourceBackendError):
        await bi._search_google_books("query", "title", "key", fake_client)


@pytest.mark.anyio
async def test_search_google_books_non_retryable_error() -> None:
    resp = MagicMock()
    resp.status_code = 400
    resp.content = b"bad request"
    resp.is_success = False
    resp.text = "bad request"

    fake_client = AsyncMock()
    fake_client.get.return_value = resp

    with pytest.raises(bi.SourceBackendError) as exc_info:
        await bi._search_google_books("query", "title", "key", fake_client)
    assert exc_info.value.status_code == 400


@pytest.mark.anyio
async def test_search_google_books_request_error() -> None:
    fake_client = AsyncMock()
    fake_client.get.side_effect = httpx.ConnectError("failed")

    with pytest.raises(bi.SourceBackendError):
        await bi._search_google_books("query", "title", "key", fake_client)


@pytest.mark.anyio
async def test_search_google_books_error_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.content = b'{}'
    resp.is_success = True
    resp.json.return_value = {"error": {"message": "quota exceeded"}}

    fake_client = AsyncMock()
    fake_client.get.return_value = resp

    results = await bi._search_google_books("query", "title", "key", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_search_google_books_with_cover_resolution(monkeypatch: pytest.MonkeyPatch) -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.content = b'{}'
    resp.is_success = True
    resp.json.return_value = {
        "items": [
            {"id": "vol1", "volumeInfo": {"title": "Book", "imageLinks": {"thumbnail": "http://example.com/t.jpg"}}}
        ]
    }

    fake_client = AsyncMock()
    fake_client.get.return_value = resp

    async def _fake_best_cover(item_id: str | None, fallback: str | None, client: AsyncMock) -> str:
        """Mock cover resolution returning a fixed URL."""
        return "https://example.com/cover.jpg"

    monkeypatch.setattr(bi, "_best_google_books_cover", _fake_best_cover)

    results = await bi._search_google_books("query", "title", "key", fake_client)
    assert len(results) == 1
    assert results[0].cover_url == "https://example.com/cover.jpg"


# ── _best_google_books_cover ───────────────────────────────────────────────────

@pytest.mark.anyio
async def test_best_google_books_cover_head_success() -> None:
    fake_client = AsyncMock()

    vol_resp = MagicMock()
    vol_resp.status_code = 200
    vol_resp.json.return_value = {
        "volumeInfo": {"imageLinks": {"large": "http://example.com/large.jpg"}}
    }

    head_resp = MagicMock()
    head_resp.status_code = 200
    head_resp.headers = {"content-type": "image/jpeg", "content-length": "5000"}

    fake_client.get.return_value = vol_resp
    fake_client.head.return_value = head_resp

    result = await bi._best_google_books_cover("id", "http://example.com/fallback.jpg", fake_client)
    assert result == "https://example.com/large.jpg"


@pytest.mark.anyio
async def test_best_google_books_cover_head_non_image() -> None:
    fake_client = AsyncMock()

    vol_resp = MagicMock()
    vol_resp.status_code = 200
    vol_resp.json.return_value = {
        "volumeInfo": {"imageLinks": {"large": "http://example.com/large.jpg"}}
    }

    head_resp = MagicMock()
    head_resp.status_code = 200
    head_resp.headers = {"content-type": "text/html", "content-length": "5000"}

    fake_client.get.return_value = vol_resp
    fake_client.head.return_value = head_resp

    result = await bi._best_google_books_cover("id", "http://example.com/fallback.jpg", fake_client)
    assert result == "https://example.com/fallback.jpg"


@pytest.mark.anyio
async def test_best_google_books_cover_head_too_small() -> None:
    fake_client = AsyncMock()

    vol_resp = MagicMock()
    vol_resp.status_code = 200
    vol_resp.json.return_value = {
        "volumeInfo": {"imageLinks": {"large": "http://example.com/large.jpg"}}
    }

    head_resp = MagicMock()
    head_resp.status_code = 200
    head_resp.headers = {"content-type": "image/jpeg", "content-length": "500"}

    fake_client.get.return_value = vol_resp
    fake_client.head.return_value = head_resp

    result = await bi._best_google_books_cover("id", "http://example.com/fallback.jpg", fake_client)
    assert result == "https://example.com/fallback.jpg"


@pytest.mark.anyio
async def test_best_google_books_cover_head_no_content_length() -> None:
    fake_client = AsyncMock()

    vol_resp = MagicMock()
    vol_resp.status_code = 200
    vol_resp.json.return_value = {
        "volumeInfo": {"imageLinks": {"large": "http://example.com/large.jpg"}}
    }

    head_resp = MagicMock()
    head_resp.status_code = 200
    head_resp.headers = {"content-type": "image/jpeg"}

    fake_client.get.return_value = vol_resp
    fake_client.head.return_value = head_resp

    result = await bi._best_google_books_cover("id", "http://example.com/fallback.jpg", fake_client)
    assert result == "https://example.com/large.jpg"


@pytest.mark.anyio
async def test_best_google_books_cover_http_error_on_head() -> None:
    fake_client = AsyncMock()

    vol_resp = MagicMock()
    vol_resp.status_code = 200
    vol_resp.json.return_value = {
        "volumeInfo": {"imageLinks": {"large": "http://example.com/large.jpg"}}
    }

    fake_client.get.return_value = vol_resp
    fake_client.head.side_effect = httpx.ConnectError("failed")

    result = await bi._best_google_books_cover("id", "http://example.com/fallback.jpg", fake_client)
    assert result == "https://example.com/fallback.jpg"


@pytest.mark.anyio
async def test_best_google_books_cover_no_item_id() -> None:
    fake_client = AsyncMock()

    head_resp = MagicMock()
    head_resp.status_code = 200
    head_resp.headers = {"content-type": "image/jpeg", "content-length": "5000"}

    fake_client.head.return_value = head_resp

    result = await bi._best_google_books_cover(None, "http://example.com/fallback.jpg", fake_client)
    assert result == "https://example.com/fallback.jpg"


@pytest.mark.anyio
async def test_best_google_books_cover_no_candidates() -> None:
    fake_client = AsyncMock()

    vol_resp = MagicMock()
    vol_resp.status_code = 200
    vol_resp.json.return_value = {"volumeInfo": {}}

    fake_client.get.return_value = vol_resp

    result = await bi._best_google_books_cover("id", None, fake_client)
    assert result is None


# ── _best_google_books_cover SSRF hardening ────────────────────────────────────

#: Alibaba Cloud's metadata endpoint, inside carrier-grade-shared 100.64.0.0/10.
_CGNAT_METADATA_URL: str = "http://100.100.100.200/latest/meta-data/"


class _ProbeResponse:
    """Minimal response stub for cover-probe tests."""

    def __init__(
        self,
        status_code: int = 200,
        headers: dict[str, str] | None = None,
        body: dict[str, Any] | None = None,
    ) -> None:
        self.status_code: int = status_code
        self.headers: dict[str, str] = headers or {}
        self._body: dict[str, Any] = body or {}

    def raise_for_status(self) -> None:
        if not 200 <= self.status_code < 300:
            raise httpx.HTTPStatusError("error", request=None, response=self)  # ty: ignore[invalid-argument-type]

    def json(self) -> dict[str, Any]:
        return self._body


class _ProbeClient:
    """Fake httpx client that serves volume GETs and HEADs from route tables.

    Every HEAD URL is recorded. The client raises when ``head`` is called with
    ``follow_redirects=True`` and when any unexpected URL is requested:
    redirect handling must stay with ``get_with_safe_redirects``, which
    validates each hop before requesting it, and never with httpx.
    """

    def __init__(
        self,
        head_routes: dict[str, _ProbeResponse],
        get_routes: dict[str, _ProbeResponse] | None = None,
    ) -> None:
        self._head_routes = head_routes
        self._get_routes = get_routes or {}
        self.head_requested: list[str] = []

    async def get(self, url: str, **_kwargs: Any) -> _ProbeResponse:
        if url not in self._get_routes:
            raise AssertionError(f"unexpected GET {url}")
        return self._get_routes[url]

    async def head(self, url: str, **kwargs: Any) -> _ProbeResponse:
        assert kwargs.get("follow_redirects", False) is False, (
            "httpx must not follow cover redirects on its own"
        )
        self.head_requested.append(url)
        return self._head_routes.get(url, _ProbeResponse(404))


def _volume_response(image_links: dict[str, object]) -> _ProbeResponse:
    """A volume-record GET response carrying the given imageLink sizes.

    The value type is deliberately wide: the non-string test feeds JSON
    payload shapes (ints, lists) that a hostile or broken API could return.
    """
    return _ProbeResponse(200, body={"volumeInfo": {"imageLinks": image_links}})


_VOLUME_ID: str = "vol1"
_VOLUME_URL: str = f"{bi.GOOGLE_BOOKS_SEARCH_URL}/{_VOLUME_ID}"
_FALLBACK_URL: str = "https://books.example.com/thumb.jpg"


def _image_response() -> _ProbeResponse:
    """A 200 image response large enough to be picked as the best cover."""
    return _ProbeResponse(200, {"content-type": "image/jpeg", "content-length": "50000"})


def _redirect(location: str) -> _ProbeResponse:
    """A 302 response pointing at *location*."""
    return _ProbeResponse(302, {"location": location})


@pytest.mark.anyio
async def test_best_cover_restricted_initial_url_issues_no_request() -> None:
    """A candidate pointing at a restricted address is refused before any request."""
    client = _ProbeClient({})

    result = await bi._best_google_books_cover(None, _CGNAT_METADATA_URL, client)  # ty: ignore[invalid-argument-type]

    assert client.head_requested == []
    assert result is None


@pytest.mark.anyio
async def test_best_cover_redirect_into_restricted_address_is_refused() -> None:
    """A safe host redirecting into a metadata address stops the chain dead.

    The refused large candidate simply disappears; the thumbnail fallback is
    still returned as the "no better cover found" answer, exactly as a failed
    probe always has been. A later cover download re-validates it hop by hop.
    """
    large = "https://books.example.com/large.jpg"
    restricted = "http://169.254.169.254/latest/meta-data/"
    after_restricted = "https://cdn.example.org/cover.jpg"
    client = _ProbeClient(
        head_routes={
            large: _redirect(restricted),
            restricted: _redirect(after_restricted),
            after_restricted: _image_response(),
        },
        get_routes={_VOLUME_URL: _volume_response({"large": large})},
    )

    result = await bi._best_google_books_cover(_VOLUME_ID, _FALLBACK_URL, client)  # ty: ignore[invalid-argument-type]

    assert restricted not in client.head_requested, "the restricted redirect target was requested"
    assert after_restricted not in client.head_requested, "hops behind the refusal were followed"
    assert client.head_requested == [large, _FALLBACK_URL]
    assert result == _FALLBACK_URL


@pytest.mark.anyio
async def test_best_cover_redirect_chain_beyond_hop_budget_is_refused() -> None:
    """A redirect chain longer than the hop budget is abandoned without a cover
    for that candidate, and the remaining candidates behave normally."""
    urls = [
        f"https://covers.example.com/cover-{index}.jpg"
        for index in range(MAX_REDIRECT_HOPS + 2)
    ]
    client = _ProbeClient(
        head_routes={url: _redirect(urls[i + 1]) for i, url in enumerate(urls[:-1])}
        | {urls[-1]: _image_response()},
        get_routes={_VOLUME_URL: _volume_response({"large": urls[0]})},
    )

    result = await bi._best_google_books_cover(_VOLUME_ID, _FALLBACK_URL, client)  # ty: ignore[invalid-argument-type]

    assert client.head_requested == urls[: MAX_REDIRECT_HOPS + 1] + [_FALLBACK_URL]
    assert urls[-1] not in client.head_requested
    assert result == _FALLBACK_URL


@pytest.mark.anyio
async def test_best_cover_follows_redirect_to_other_safe_host() -> None:
    """A legitimate redirect to another safe public host still yields the larger cover."""
    large = "https://books.example.com/large.jpg"
    final = "https://cdn.example.org/large.jpg"
    client = _ProbeClient(
        head_routes={large: _redirect(final), final: _image_response()},
        get_routes={_VOLUME_URL: _volume_response({"large": large})},
    )

    result = await bi._best_google_books_cover(_VOLUME_ID, _FALLBACK_URL, client)  # ty: ignore[invalid-argument-type]

    assert result == large
    assert client.head_requested == [large, final]


@pytest.mark.anyio
async def test_best_cover_uppercase_http_metadata_url_cannot_bypass_checks() -> None:
    """An uppercase HTTP:// payload value gets upgraded and then refused.

    The old substring ``replace("http://", "https://")`` left ``HTTP://``
    untouched, and httpx normalises the scheme anyway, so the restricted
    address was requested as plain http. The scheme is now compared properly,
    so the URL is upgraded, passes the scheme gate, and is refused by the
    address check before anything is sent.
    """
    client = _ProbeClient({_CGNAT_METADATA_URL: _image_response()})

    result = await bi._best_google_books_cover(None, "HTTP://100.100.100.200/latest/meta-data/", client)  # ty: ignore[invalid-argument-type]

    assert client.head_requested == []
    assert result is None


@pytest.mark.anyio
async def test_best_cover_uppercase_http_is_upgraded_before_requesting() -> None:
    """An uppercase HTTP:// value on a safe host is requested as https only."""
    start = "HTTP://books.example.com/large.jpg"
    upgraded = "https://books.example.com/large.jpg"
    client = _ProbeClient({upgraded: _image_response()})

    result = await bi._best_google_books_cover(None, start, client)  # ty: ignore[invalid-argument-type]

    assert result == upgraded
    assert client.head_requested == [upgraded], "the uppercase http URL was requested"


@pytest.mark.anyio
async def test_best_cover_non_http_scheme_is_refused() -> None:
    """A payload URL with a non-http(s) scheme never leaves and yields no cover."""
    client = _ProbeClient({})

    result = await bi._best_google_books_cover(None, "ftp://covers.example.com/cover.jpg", client)  # ty: ignore[invalid-argument-type]

    assert client.head_requested == []
    assert result is None


@pytest.mark.anyio
async def test_best_cover_uppercase_https_scheme_is_normalised() -> None:
    """An uppercase HTTPS:// payload value is probed and returned as lowercase.

    The scheme gate in ``is_external_cover_url`` is case-sensitive, so the
    helper must rebuild a lowercase ``https`` prefix; handing the uppercase
    value on would silently refuse a perfectly safe cover size. httpx itself
    normalised scheme case, so the old code never noticed.
    """
    large = "HTTPS://books.example.com/large.jpg"
    normalized = "https://books.example.com/large.jpg"
    client = _ProbeClient(
        head_routes={normalized: _image_response()},
        get_routes={_VOLUME_URL: _volume_response({"large": large})},
    )

    result = await bi._best_google_books_cover(_VOLUME_ID, None, client)  # ty: ignore[invalid-argument-type]

    assert result == normalized
    assert client.head_requested == [normalized]


@pytest.mark.anyio
async def test_best_cover_non_string_image_link_is_skipped() -> None:
    """An imageLink that is not a string is dropped, not raised out of.

    JSON payload values may be numbers, lists, or dicts; a crash on one item
    would discard every Google Books candidate for the query because the
    cover-resolution gather has no per-item error handling.
    """
    client = _ProbeClient(
        head_routes={_FALLBACK_URL: _image_response()},
        get_routes={_VOLUME_URL: _volume_response({"large": 123, "medium": ["https://x/y.jpg"]})},
    )

    result = await bi._best_google_books_cover(_VOLUME_ID, _FALLBACK_URL, client)  # ty: ignore[invalid-argument-type]

    assert client.head_requested == [_FALLBACK_URL]
    assert result == _FALLBACK_URL


@pytest.mark.anyio
async def test_best_cover_malformed_content_length_skips_candidate() -> None:
    """A 200 image response whose content-length cannot be parsed loses that
    candidate and never raises out of the probe."""
    large = "https://books.example.com/large.jpg"
    client = _ProbeClient(
        head_routes={
            large: _ProbeResponse(200, {"content-type": "image/jpeg", "content-length": "abc"}),
        },
        get_routes={_VOLUME_URL: _volume_response({"large": large})},
    )

    result = await bi._best_google_books_cover(_VOLUME_ID, None, client)  # ty: ignore[invalid-argument-type]

    assert client.head_requested == [large]
    assert result is None


# ── map_google_books ───────────────────────────────────────────────────────────


def test_map_google_books_thumbnail_scheme_handling() -> None:
    """The thumbnail goes through the strict scheme helper: uppercase http is
    upgraded, and a non-string payload value yields no cover, not AttributeError."""
    item_http = {
        "volumeInfo": {
            "title": "Book",
            "imageLinks": {"thumbnail": "HTTP://books.example.com/t.jpg"},
        }
    }
    assert bi.map_google_books(item_http).cover_url == "https://books.example.com/t.jpg"

    item_int = {"volumeInfo": {"title": "Book", "imageLinks": {"thumbnail": 42}}}
    assert bi.map_google_books(item_int).cover_url is None


def test_map_google_books_full() -> None:
    item = {
        "volumeInfo": {
            "title": "Book",
            "subtitle": "Subtitle",
            "authors": ["Author"],
            "industryIdentifiers": [
                {"type": "ISBN_13", "identifier": "9781234567897"},
                {"type": "ISBN_10", "identifier": "1234567890"},
            ],
            "imageLinks": {"thumbnail": "http://example.com/t.jpg"},
            "publisher": "Pub",
            "publishedDate": "2024-05",
            "pageCount": 300,
            "language": "en",
            "categories": ["Fiction"],
            "description": "A great book",
        }
    }
    c = bi.map_google_books(item)
    assert c.title == "Book"
    assert c.subtitle == "Subtitle"
    assert c.author == "Author"
    assert c.isbn == "9781234567897"
    assert c.cover_url == "https://example.com/t.jpg"
    assert c.publisher == "Pub"
    assert c.published_year == 2024
    assert c.page_count == 300
    assert c.language == "EN"
    assert c.tags == "Fiction"
    assert c.blurb == "A great book"
    assert c.source == "google_books"


def test_map_google_books_minimal() -> None:
    item = {"volumeInfo": {"title": "Book"}}
    c = bi.map_google_books(item)
    assert c.title == "Book"
    assert c.author is None
    assert c.isbn is None
    assert c.cover_url is None
    assert c.published_year is None
    assert c.page_count is None


def test_map_google_books_invalid_published_date() -> None:
    item = {"volumeInfo": {"title": "Book", "publishedDate": "not-a-date"}}
    c = bi.map_google_books(item)
    assert c.published_year is None


# ── _search_hardcover ───────────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_search_hardcover_empty_token() -> None:
    fake_client = AsyncMock()
    results = await bi._search_hardcover("query", "title", "   ", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_search_hardcover_title_search(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_hardcover_search_title", AsyncMock(return_value=["9781234567897"]))
    fake = BookImportCandidate(title="Book", source="hardcover")
    monkeypatch.setattr(bi, "_hardcover_fetch_books", AsyncMock(return_value=[fake]))

    fake_client = AsyncMock()
    results = await bi._search_hardcover("query", "title", "token", fake_client)
    assert len(results) == 1


@pytest.mark.anyio
async def test_search_hardcover_isbn_search(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_hardcover_fetch_books", AsyncMock(return_value=[]))

    fake_client = AsyncMock()
    results = await bi._search_hardcover("9781234567897", "isbn", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_search_hardcover_invalid_isbn() -> None:
    fake_client = AsyncMock()
    results = await bi._search_hardcover("not-an-isbn", "isbn", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_search_hardcover_exception(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_hardcover_search_title", AsyncMock(side_effect=RuntimeError("boom")))

    fake_client = AsyncMock()
    results = await bi._search_hardcover("query", "title", "token", fake_client)
    assert results == []


# ── _hardcover_search_title ────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_hardcover_search_title_success() -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "data": {
            "search": {
                "results": {
                    "found": 1,
                    "hits": [
                        {"document": {"isbns": ["9781234567897"]}}
                    ]
                }
            }
        }
    }

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_search_title("query", "token", fake_client)
    assert results == ["9781234567897"]


@pytest.mark.anyio
async def test_hardcover_search_title_http_error() -> None:
    fake_client = AsyncMock()
    fake_client.post.side_effect = httpx.ConnectError("failed")

    results = await bi._hardcover_search_title("query", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_search_title_non_200() -> None:
    resp = MagicMock()
    resp.status_code = 500
    resp.text = "error"

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_search_title("query", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_search_title_graphql_errors() -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {"errors": [{"message": "bad query"}]}

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_search_title("query", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_search_title_no_results() -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "data": {"search": {"results": {"found": 0, "hits": []}}}
    }

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_search_title("query", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_search_title_invalid_isbn_in_hit() -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "data": {
            "search": {
                "results": {
                    "found": 1,
                    "hits": [
                        {"document": {"isbns": ["invalid-isbn"]}}
                    ]
                }
            }
        }
    }

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_search_title("query", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_search_title_non_string_isbn() -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "data": {
            "search": {
                "results": {
                    "found": 1,
                    "hits": [
                        {"document": {"isbns": [12345]}}
                    ]
                }
            }
        }
    }

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_search_title("query", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_search_title_max_results() -> None:
    hits = [{"document": {"isbns": [f"978123456789{i}"]}} for i in range(15)]
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "data": {
            "search": {
                "results": {
                    "found": 15,
                    "hits": hits,
                }
            }
        }
    }

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_search_title("query", "token", fake_client)
    assert len(results) == 10


# ── _hardcover_fetch_books ─────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_hardcover_fetch_books_empty_isbns() -> None:
    fake_client = AsyncMock()
    results = await bi._hardcover_fetch_books([], "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_fetch_books_http_error() -> None:
    fake_client = AsyncMock()
    fake_client.post.side_effect = httpx.ConnectError("failed")

    results = await bi._hardcover_fetch_books(["9781234567897"], "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_fetch_books_non_200() -> None:
    resp = MagicMock()
    resp.status_code = 500
    resp.text = "error"

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_fetch_books(["9781234567897"], "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_fetch_books_graphql_errors() -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {"errors": [{"message": "bad query"}]}

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_fetch_books(["9781234567897"], "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_hardcover_fetch_books_success(monkeypatch: pytest.MonkeyPatch) -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "data": {
            "book_mappings": [
                {
                    "edition": {
                        "title": "Book",
                        "isbn_13": "9781234567897",
                        "pages": 300,
                        "language": {"code2": "en"},
                    }
                }
            ]
        }
    }

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    monkeypatch.setattr(bi, "is_safe_cover_import_url", lambda url: True)

    results = await bi._hardcover_fetch_books(["9781234567897"], "token", fake_client)
    assert len(results) == 1
    assert results[0].title == "Book"


@pytest.mark.anyio
async def test_hardcover_fetch_books_dedup(monkeypatch: pytest.MonkeyPatch) -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "data": {
            "book_mappings": [
                {
                    "edition": {
                        "title": "Book1",
                        "isbn_13": "9781234567897",
                        "pages": 300,
                        "language": {"code2": "en"},
                    }
                },
                {
                    "edition": {
                        "title": "Book2",
                        "isbn_13": "9781234567897",
                        "pages": 300,
                        "language": {"code2": "en"},
                    }
                }
            ]
        }
    }

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    monkeypatch.setattr(bi, "is_safe_cover_import_url", lambda url: True)

    results = await bi._hardcover_fetch_books(["9781234567897"], "token", fake_client)
    assert len(results) == 1


@pytest.mark.anyio
async def test_hardcover_fetch_books_map_returns_none(monkeypatch: pytest.MonkeyPatch) -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "data": {
            "book_mappings": [
                {"edition": {"title": ""}}
            ]
        }
    }

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_fetch_books(["9781234567897"], "token", fake_client)
    assert results == []


# ── map_hardcover ──────────────────────────────────────────────────────────────

def test_map_hardcover_full() -> None:
    edition = {
        "title": "Book",
        "subtitle": "Subtitle",
        "isbn_13": "9781234567897",
        "pages": 300,
        "release_date": "2024-05-20",
        "image": {"url": "https://example.com/cover.jpg"},
        "publisher": {"name": "Pub"},
        "language": {"code2": "en"},
        "book": {
            "description": "A great book",
            "taggings": [{"tag": {"tag": "Fiction"}}],
        },
        "contributions": [{"author": {"name": "Author"}}],
    }
    c = bi.map_hardcover(edition)
    assert c is not None
    assert c.title == "Book"
    assert c.subtitle == "Subtitle"
    assert c.author == "Author"
    assert c.isbn == "9781234567897"
    assert c.cover_url == "https://example.com/cover.jpg"
    assert c.publisher == "Pub"
    assert c.published_year == 2024
    assert c.page_count == 300
    assert c.language == "EN"
    assert c.tags == "Fiction"
    assert c.blurb == "A great book"
    assert c.source == "hardcover"


def test_map_hardcover_no_title() -> None:
    assert bi.map_hardcover({}) is None


def test_map_hardcover_invalid_release_date() -> None:
    edition = {
        "title": "Book",
        "release_date": "not-a-date",
    }
    c = bi.map_hardcover(edition)
    assert c is not None
    assert c.published_year is None


def test_map_hardcover_no_release_date() -> None:
    edition = {
        "title": "Book",
    }
    c = bi.map_hardcover(edition)
    assert c is not None
    assert c.published_year is None


def test_map_hardcover_unsafe_cover_url(monkeypatch: pytest.MonkeyPatch) -> None:
    edition = {
        "title": "Book",
        "image": {"url": "http://evil.com/cover.jpg"},
    }
    monkeypatch.setattr(bi, "is_safe_cover_import_url", lambda url: False)
    c = bi.map_hardcover(edition)
    assert c is not None
    assert c.cover_url is None


def test_map_hardcover_no_author() -> None:
    edition = {
        "title": "Book",
        "contributions": [{"author": {}}],
    }
    c = bi.map_hardcover(edition)
    assert c is not None
    assert c.author is None


# ── _hardcover_dedup_key ───────────────────────────────────────────────────────

def test_hardcover_dedup_key_missing_isbn() -> None:
    assert bi._hardcover_dedup_key({}) is None


def test_hardcover_dedup_key_full() -> None:
    key = bi._hardcover_dedup_key({"isbn_13": "9781234567897", "pages": 300, "language": {"code2": "en"}})
    assert key == ("9781234567897", 300, "en")


# ── _merge_results ─────────────────────────────────────────────────────────────

def test_merge_results_preserves_all_candidates() -> None:
    a = BookImportCandidate(title="A", isbn="123", cover_url=None, source="ol")
    b = BookImportCandidate(title="B", isbn="123", cover_url="https://x.jpg", source="gb")
    result = bi._merge_results([a], [b])
    assert len(result) == 2
    assert result[0] is a
    assert result[1] is b


def test_merge_results_preserves_order() -> None:
    a = BookImportCandidate(title="A", isbn="123", source="ol")
    b = BookImportCandidate(title="B", isbn="123", source="gb")
    c = BookImportCandidate(title="C", isbn="456", source="hc")
    result = bi._merge_results([a, b], [c])
    assert [r.title for r in result] == ["A", "B", "C"]


# ── _pick_isbn ─────────────────────────────────────────────────────────────────

def test_pick_isbn_13() -> None:
    assert bi._pick_isbn(["978-1-234-56789-7", "1234567890"]) == "9781234567897"


def test_pick_isbn_10() -> None:
    assert bi._pick_isbn(["1234567890", "invalid"]) == "1234567890"


def test_pick_isbn_none() -> None:
    assert bi._pick_isbn(["invalid", "also-invalid"]) == "invalid"


def test_pick_isbn_empty() -> None:
    assert bi._pick_isbn([]) is None


# ── _normalize_language_code ───────────────────────────────────────────────────

def test_normalize_language_code_2char() -> None:
    assert bi._normalize_language_code("en") == "EN"


def test_normalize_language_code_3char() -> None:
    assert bi._normalize_language_code("eng") == "EN"


def test_normalize_language_code_bibliographic() -> None:
    # "fre" is bibliographic for French; pycountry should map it
    result = bi._normalize_language_code("fre")
    assert result == "FR"


def test_normalize_language_code_invalid() -> None:
    assert bi._normalize_language_code("123") is None
    assert bi._normalize_language_code("") is None
    assert bi._normalize_language_code(None) is None
    assert bi._normalize_language_code("toolong") is None
    assert bi._normalize_language_code("x1") is None


@pytest.mark.anyio
async def test_search_with_progress_ol_error_event(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        bi, "_search_open_library",
        AsyncMock(side_effect=bi.SourceBackendError("open_library", 500)),
    )
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    events = []
    async for e in bi.search_with_progress("query", "title"):
        events.append(e)
    assert any(e.get("stage") == "open_library" and e.get("status") == "error" for e in events)


@pytest.mark.anyio
async def test_search_hardcover_title_empty_isbns(monkeypatch: pytest.MonkeyPatch) -> None:
    """Cover line 584: _hardcover_search_title returns empty list."""
    monkeypatch.setattr(bi, "_hardcover_search_title", AsyncMock(return_value=[]))

    fake_client = AsyncMock()
    results = await bi._search_hardcover("query", "title", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_search_hardcover_title_empty_fetch(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_hardcover_search_title", AsyncMock(return_value=["9781234567897"]))
    monkeypatch.setattr(bi, "_hardcover_fetch_books", AsyncMock(return_value=[]))

    fake_client = AsyncMock()
    results = await bi._search_hardcover("query", "title", "token", fake_client)
    assert results == []


@pytest.mark.anyio
async def test_search_google_books_isbn_path() -> None:
    resp = MagicMock()
    resp.status_code = 200
    resp.content = b'{}'
    resp.is_success = True
    resp.json.return_value = {"items": []}

    fake_client = AsyncMock()
    fake_client.get.return_value = resp

    results = await bi._search_google_books("9781234567897", "isbn", "key", fake_client)
    assert results == []
    # Verify params included isbn: prefix
    call_args = fake_client.get.call_args
    assert call_args[1]["params"]["q"] == "isbn:9781234567897"


@pytest.mark.anyio
async def test_best_google_books_cover_volume_fetch_http_error() -> None:
    fake_client = AsyncMock()

    vol_resp = MagicMock()
    vol_resp.raise_for_status.side_effect = httpx.HTTPError("failed")

    head_resp = MagicMock()
    head_resp.status_code = 200
    head_resp.headers = {"content-type": "image/jpeg", "content-length": "5000"}

    fake_client.get.return_value = vol_resp
    fake_client.head.return_value = head_resp

    result = await bi._best_google_books_cover("id", "http://example.com/fallback.jpg", fake_client)
    assert result == "https://example.com/fallback.jpg"


@pytest.mark.anyio
async def test_best_google_books_cover_head_not_200() -> None:
    fake_client = AsyncMock()

    vol_resp = MagicMock()
    vol_resp.status_code = 200
    vol_resp.json.return_value = {
        "volumeInfo": {"imageLinks": {"large": "http://example.com/large.jpg"}}
    }

    head_resp = MagicMock()
    head_resp.status_code = 404

    fake_client.get.return_value = vol_resp
    fake_client.head.return_value = head_resp

    result = await bi._best_google_books_cover("id", "http://example.com/fallback.jpg", fake_client)
    assert result == "https://example.com/fallback.jpg"


@pytest.mark.anyio
async def test_hardcover_fetch_books_none_dedup_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """Edition without isbn_13 returns None dedup key, so it should not be deduplicated."""
    resp = MagicMock()
    resp.status_code = 200
    resp.json.return_value = {
        "data": {
            "book_mappings": [
                {"edition": {"title": "Book1"}},
                {"edition": {"title": "Book2"}},
            ]
        }
    }

    fake_client = AsyncMock()
    fake_client.post.return_value = resp

    results = await bi._hardcover_fetch_books(["9781234567897"], "token", fake_client)
    assert len(results) == 2


@pytest.mark.anyio
async def test_search_google_books_resp_none(monkeypatch: pytest.MonkeyPatch) -> None:
    """Cover the defensive resp is None check at line 416."""
    monkeypatch.setattr(bi, "_MAX_RETRIES", -1)
    fake_client = AsyncMock()
    results = await bi._search_google_books("query", "title", "key", fake_client)
    assert results == []


# ── map_open_library edge cases ────────────────────────────────────────────────

def test_map_open_library_no_isbn() -> None:
    doc = {"title": "Book"}
    c = bi.map_open_library(doc)
    assert c.isbn is None


def test_map_open_library_no_cover() -> None:
    doc = {"title": "Book"}
    c = bi.map_open_library(doc)
    assert c.cover_url is None


def test_map_open_library_multiple_authors() -> None:
    doc = {"title": "Book", "author_name": ["A", "B"]}
    c = bi.map_open_library(doc)
    assert c.author == "A, B"


# ── search_with_progress hardcover done event ──────────────────────────────────

@pytest.mark.anyio
async def test_search_with_progress_hc_done_event(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_hc = BookImportCandidate(title="HC Book", source="hardcover")
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_hardcover", AsyncMock(return_value=[fake_hc]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    events = []
    async for e in bi.search_with_progress("query", "title", hardcover_api_token="token"):
        events.append(e)
    assert any(e.get("stage") == "hardcover" and e.get("status") == "done" for e in events)


# ── search_with_progress hardcover error event ─────────────────────────────────

@pytest.mark.anyio
async def test_search_with_progress_hc_error_event(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        bi, "_search_hardcover",
        AsyncMock(side_effect=RuntimeError("boom")),
    )
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    events = []
    async for e in bi.search_with_progress("query", "title", hardcover_api_token="token"):
        events.append(e)
    assert any(e.get("stage") == "hardcover" and e.get("status") == "error" for e in events)


# ── BnF ──────────────────────────────────────────────────────────────────────────

# Two records for one ISBN: a commercial barcode stub and the real bibliographic
# record, as catalogue.bnf.fr actually answers a bib.isbn query.
BNF_SAMPLE_XML = """<?xml version="1.0" encoding="UTF-8"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <records>
    <record>
      <recordData>
        <oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>L'heure du Sud : ou l'invention d'un nouvel ordre mondial (Ed. 2024)</dc:title>
          <dc:creator>Badie, Bertrand</dc:creator>
          <dc:creator>Vidal, Dominique</dc:creator>
          <dc:publisher>Editions les Liens qui liberent (Paris)</dc:publisher>
          <dc:date>2024</dc:date>
          <dc:format>1 volume 295 p ; 22 cm</dc:format>
          <dc:language>fre</dc:language>
          <dc:identifier>http://catalogue.bnf.fr/ark:/12148/cb48773987b</dc:identifier>
          <dc:identifier>ISBN 9791020923554</dc:identifier>
          <dc:description>Code à barres commercial : EAN 9791020923554</dc:description>
        </oai_dc:dc>
      </recordData>
    </record>
    <record>
      <recordData>
        <oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>L'heure du Sud : ou l'invention d'un nouvel ordre mondial / sous la direction de Bertrand Badie</dc:title>
          <dc:contributor>Badie, Bertrand (1950-....).Editeur scientifique</dc:contributor>
          <dc:publisher>les Liens qui liberent (Paris)</dc:publisher>
          <dc:date>2024</dc:date>
          <dc:format>1 vol. (295 p.) : ill. ; 22 cm</dc:format>
          <dc:language>fre</dc:language>
          <dc:identifier>http://catalogue.bnf.fr/ark:/12148/cb47695466k</dc:identifier>
          <dc:identifier>ISBN 9791020923554</dc:identifier>
          <dc:subject>Relations internationales -- 2001-....</dc:subject>
        </oai_dc:dc>
      </recordData>
    </record>
  </records>
</searchRetrieveResponse>
"""


def test_map_bnf_response_basic() -> None:
    candidates = bi.map_bnf_response(BNF_SAMPLE_XML)
    # Both records carry the same ISBN, so only the richer one survives.
    assert len(candidates) == 1
    c = candidates[0]
    assert c.title == "L'heure du Sud"
    assert c.subtitle == "ou l'invention d'un nouvel ordre mondial"
    assert c.authors == ["Badie, Bertrand"]
    assert c.isbn == "9791020923554"
    assert c.publisher == "les Liens qui liberent"
    assert c.published_year == 2024
    assert c.page_count == 295
    assert c.language == "FR"
    assert c.tags == "Relations internationales"
    assert c.source == "bnf"
    assert c.cover_url is None


def test_map_bnf_response_empty() -> None:
    xml = """<?xml version="1.0"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <records/>
</searchRetrieveResponse>"""
    assert bi.map_bnf_response(xml) == []


def test_map_bnf_response_malformed_xml() -> None:
    assert bi.map_bnf_response("<invalid") == []


def test_map_bnf_response_no_records() -> None:
    xml = """<?xml version="1.0"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
</searchRetrieveResponse>"""
    assert bi.map_bnf_response(xml) == []


# ── Inventaire ─────────────────────────────────────────────────────────────────

INVENTAIRE_SAMPLE = {
    # Shape verified against https://inventaire.io/api/entities/by-uris:
    # claim values are plain strings, and P629/P50/P123 relatives come back as entities.
    "entities": {
        "inv:edition123": {
            "type": "edition",
            "originalLang": "fr",
            "labels": {"fromclaims": "L'heure du Sud"},
            "claims": {
                "wdt:P1476": ["L'heure du Sud"],
                "wdt:P1680": ["ou l'invention d'un nouvel ordre mondial"],
                "wdt:P212": ["979-10-209-2355-4"],
                "wdt:P577": ["2024"],
                "wdt:P1104": ["295"],
                "wdt:P123": ["wd:Q3236382"],
                "wdt:P629": ["inv:work123"],
                "invp:P2": ["abcdef123456"],
            },
        },
        "inv:work123": {
            "type": "work",
            "labels": {"fr": "L'heure du Sud"},
            "claims": {"wdt:P50": ["wd:Q7934"]},
        },
        "wd:Q7934": {
            "type": "human",
            "labels": {"en": "Bertrand Badie"},
        },
        "wd:Q3236382": {
            "type": "publisher",
            "labels": {"en": "Editions les Liens qui liberent"},
        },
    },
    "redirects": {"isbn:9791020923554": "inv:edition123"},
}


def test_map_inventaire_response_basic() -> None:
    candidates = bi.map_inventaire_response(INVENTAIRE_SAMPLE)
    assert len(candidates) == 1
    c = candidates[0]
    assert c.title == "L'heure du Sud"
    assert c.subtitle == "ou l'invention d'un nouvel ordre mondial"
    assert c.isbn == "9791020923554"
    assert c.published_year == 2024
    assert c.page_count == 295
    assert c.language == "FR"
    assert c.source == "inventaire"
    assert c.cover_url == "https://inventaire.io/img/entities/abcdef123456"
    assert c.authors == ["Bertrand Badie"]
    assert c.publisher == "Editions les Liens qui liberent"


def test_map_inventaire_response_authors_fall_back_to_edition_claims() -> None:
    data = {
        "entities": {
            "inv:edition123": {
                "type": "edition",
                "labels": {"fromclaims": "Plain Edition"},
                "claims": {
                    "wdt:P1476": ["Plain Edition"],
                    "wdt:P212": ["9782072716645"],
                    "wdt:P50": ["wd:Q43499"],
                },
            },
            "inv:work123": {"type": "work", "labels": {}, "claims": {}},
            "wd:Q43499": {"type": "human", "labels": {"en": "Erasmus"}},
        },
        "redirects": {"isbn:9782072716645": "inv:edition123"},
    }
    candidates = bi.map_inventaire_response(data)
    assert candidates[0].authors == ["Erasmus"]


def test_map_inventaire_response_without_title_is_skipped() -> None:
    data = {
        "entities": {"inv:edition123": {"type": "edition", "labels": {}, "claims": {}}},
        "redirects": {"isbn:9791020923554": "inv:edition123"},
    }
    assert bi.map_inventaire_response(data) == []


def test_map_inventaire_response_empty() -> None:
    assert bi.map_inventaire_response({"entities": {}, "redirects": {}}) == []


def test_map_inventaire_response_no_entities() -> None:
    assert bi.map_inventaire_response({}) == []


# ── Library of Congress ───────────────────────────────────────────────────────

LOC_SAMPLE_XML = """<?xml version="1.0" encoding="UTF-8"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <records>
    <record>
      <recordData>
        <mods:mods xmlns:mods="http://www.loc.gov/mods/v3">
          <mods:titleInfo>
            <mods:title>Dune</mods:title>
            <mods:subTitle>Book One of the Dune Chronicles</mods:subTitle>
          </mods:titleInfo>
          <mods:name type="personal">
            <mods:namePart>Herbert, Frank.</mods:namePart>
          </mods:name>
          <mods:name type="corporate">
            <mods:namePart>Chilton Books</mods:namePart>
          </mods:name>
          <mods:originInfo>
            <mods:publisher>Chilton Books</mods:publisher>
            <mods:dateIssued>1965</mods:dateIssued>
          </mods:originInfo>
          <mods:language>
            <mods:languageTerm type="code" authority="iso639-2b">eng</mods:languageTerm>
          </mods:language>
          <mods:physicalDescription>
            <mods:extent>412 p. ; 22 cm.</mods:extent>
          </mods:physicalDescription>
          <mods:subject>
            <mods:topic>Science fiction</mods:topic>
          </mods:subject>
          <mods:identifier type="isbn">9780441013593</mods:identifier>
          <mods:identifier type="lccn">65021248</mods:identifier>
        </mods:mods>
      </recordData>
    </record>
  </records>
</searchRetrieveResponse>
"""


def test_map_loc_response_basic() -> None:
    candidates = bi.map_loc_response(LOC_SAMPLE_XML)
    assert len(candidates) == 1
    c = candidates[0]
    assert c.title == "Dune"
    assert c.subtitle == "Book One of the Dune Chronicles"
    assert c.author == "Frank Herbert"
    assert c.authors == ["Frank Herbert"]
    assert c.publisher == "Chilton Books"
    assert c.published_year == 1965
    assert c.page_count == 412
    assert c.language == "EN"
    assert c.isbn == "9780441013593"
    assert c.tags == "Science fiction"
    assert c.source == "library_of_congress"
    assert c.cover_url is None


def test_map_loc_response_reads_topics_nested_in_subject() -> None:
    """MODS nests topics under <subject>, so only a descendant search finds them."""
    xml = """<?xml version="1.0"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <recordData>
    <mods:mods xmlns:mods="http://www.loc.gov/mods/v3">
      <mods:titleInfo><mods:title>Nested Topics</mods:title></mods:titleInfo>
      <mods:subject>
        <mods:topic>Outer</mods:topic>
        <mods:geographic><mods:topic>Inner</mods:topic></mods:geographic>
      </mods:subject>
    </mods:mods>
  </recordData>
</searchRetrieveResponse>"""
    candidates = bi.map_loc_response(xml)
    assert candidates[0].tags == "Outer, Inner"


def test_map_loc_response_accepts_spaced_isbn() -> None:
    xml = """<?xml version="1.0"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <recordData>
    <mods:mods xmlns:mods="http://www.loc.gov/mods/v3">
      <mods:titleInfo><mods:title>Spaced</mods:title></mods:titleInfo>
      <mods:identifier type="isbn">0-441-01359-8</mods:identifier>
    </mods:mods>
  </recordData>
</searchRetrieveResponse>"""
    candidates = bi.map_loc_response(xml)
    assert candidates[0].isbn == "9780441013593"


def test_map_loc_response_empty() -> None:
    xml = """<?xml version="1.0"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <records/>
</searchRetrieveResponse>"""
    assert bi.map_loc_response(xml) == []


def test_map_loc_response_malformed_xml() -> None:
    assert bi.map_loc_response("<invalid") == []


# ── Skip reasons and event bookkeeping ─────────────────────────────────────────

@pytest.mark.anyio
async def test_search_with_progress_emits_one_terminal_event_per_stage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each stage reports exactly one terminal event; no stage ends up twice."""
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[BookImportCandidate(title="B", source="bnf")]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi.settings, "library_of_congress_import_search_enabled", True)

    events = []
    async for e in bi.search_with_progress("query", "isbn"):
        events.append(e)

    terminal = {"done", "skipped", "error"}
    by_stage: dict[str, list[str]] = {}
    for e in events:
        if e.get("stage") in ("complete", "error"):
            continue
        by_stage.setdefault(e["stage"], []).append(e.get("status"))

    for stage, statuses in by_stage.items():
        assert statuses.count("searching") <= 1, (stage, statuses)
        assert len([s for s in statuses if s in terminal]) == 1, (stage, statuses)


@pytest.mark.anyio
async def test_search_with_progress_skips_inventaire_for_title_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Inventaire has no title search, so it must be skipped rather than report 0."""
    inventaire = AsyncMock(return_value=[])
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", inventaire)
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[]))

    events = []
    async for e in bi.search_with_progress("query", "title"):
        events.append(e)

    inventaire_events = [e for e in events if e.get("stage") == "inventaire"]
    assert len(inventaire_events) == 1
    assert inventaire_events[0]["status"] == "skipped"
    assert inventaire_events[0]["reason"] == "title_search_unsupported"
    inventaire.assert_not_awaited()


@pytest.mark.anyio
async def test_search_with_progress_google_only_mode_respects_the_flag(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(bi.settings, "google_books_import_search_enabled", False)
    google = AsyncMock(return_value=[])

    events = []
    async for e in bi.search_with_progress("query", "title", api_key="key", mode="google_only"):
        events.append(e)

    assert any(
        e.get("stage") == "google_books" and e.get("reason") == "disabled" for e in events
    )
    google.assert_not_awaited()


# ── Parser edge cases found against live payloads ──────────────────────────────

@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Herbert, Frank.", "Frank Herbert"),
        ("Herbert, Frank,", "Frank Herbert"),
        ("Horydczak, Theodor,", "Theodor Horydczak"),
        ("Mary Shelley", "Mary Shelley"),
    ],
)
def test_reverse_loc_author_handles_trailing_separators(raw: str, expected: str) -> None:
    assert bi._reverse_loc_author(raw) == expected


def test_split_bnf_title_strips_accented_edition_statements() -> None:
    assert bi._split_bnf_title("L'heure du Sud : ou l'invention (Éd. 2024)") == (
        "L'heure du Sud",
        "ou l'invention",
    )
    assert bi._split_bnf_title("Série noire : intégrale (Édition 2020)") == (
        "Série noire",
        "intégrale",
    )
    assert bi._split_bnf_title("Dune / Frank Herbert") == ("Dune", None)


def test_clean_bnf_tag_drops_subdivisions() -> None:
    assert bi._clean_bnf_tag("Relations internationales -- 2001-....") == "Relations internationales"
    assert bi._clean_bnf_tag("Pays en développement") == "Pays en développement"


@pytest.mark.parametrize(
    "raw",
    ['Le Seigneur des "Anneaux"', 'He said "hello"', 'back\\slash', '"', "   "],
)
def test_sanitize_cql_term_removes_quotes_and_backslashes(raw: str) -> None:
    cleaned = bi._sanitize_cql_term(raw)
    assert '"' not in cleaned
    assert "\\" not in cleaned


def _source_response(
    status_code: int, retry_after: str | None = None
) -> httpx.Response:
    text = "<searchRetrieveResponse/>" if status_code == 200 else "unavailable"
    headers = {} if retry_after is None else {"Retry-After": retry_after}
    return httpx.Response(
        status_code,
        text=text,
        headers=headers,
        request=httpx.Request("GET", "https://example.test"),
    )


def _source_success(source: str) -> httpx.Response:
    if source == "google_books":
        return httpx.Response(
            200,
            json={"items": []},
            request=httpx.Request("GET", "https://example.test"),
        )
    return _source_response(200)


async def _run_source_search(
    source: str, client: AsyncMock
) -> list[BookImportCandidate]:
    if source == "google_books":
        return await bi._search_google_books("Dune", "title", "key", client)
    if source == "bnf":
        return await bi._search_bnf("Dune", "title", client)
    return await bi._search_dnb("Faust", "title", client)


def _patch_retry_delays(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    sleep = AsyncMock()
    monkeypatch.setattr(bi.asyncio, "sleep", sleep)
    monkeypatch.setattr(bi.random, "uniform", lambda _start, _end: 0.0)
    return sleep


_RETRY_SOURCES = ("google_books", "bnf", "dnb")


@pytest.mark.parametrize("source", _RETRY_SOURCES)
@pytest.mark.parametrize(("retry_after", "expected"), [("7", 7), ("0", 0)])
@pytest.mark.anyio
async def test_retry_after_delta_seconds_replace_backoff(
    monkeypatch: pytest.MonkeyPatch,
    source: str,
    retry_after: str,
    expected: int,
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [
        _source_response(429, retry_after=retry_after),
        _source_success(source),
    ]

    assert await _run_source_search(source, fake_client) == []

    assert fake_client.get.call_count == 2
    sleep.assert_awaited_once_with(expected)


@pytest.mark.parametrize("source", _RETRY_SOURCES)
@pytest.mark.anyio
async def test_rate_limited_response_is_retried_once(
    monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [_source_response(429) for _ in range(4)]

    with pytest.raises(bi.SourceBackendError) as excinfo:
        await _run_source_search(source, fake_client)

    assert excinfo.value.reason == "rate_limited"
    assert fake_client.get.call_count == 2
    sleep.assert_awaited_once_with(bi._RETRY_BASE_DELAY)


@pytest.mark.parametrize("source", _RETRY_SOURCES)
@pytest.mark.anyio
async def test_service_unavailable_keeps_existing_retry_budget(
    monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [_source_response(503) for _ in range(4)]

    with pytest.raises(bi.SourceBackendError) as excinfo:
        await _run_source_search(source, fake_client)

    assert excinfo.value.status_code == 503
    assert fake_client.get.call_count == bi._MAX_RETRIES + 1
    assert [call.args[0] for call in sleep.await_args_list] == [
        bi._RETRY_BASE_DELAY * (2 ** attempt)
        for attempt in range(bi._MAX_RETRIES)
    ]


@pytest.mark.parametrize("source", _RETRY_SOURCES)
@pytest.mark.anyio
async def test_late_rate_limit_uses_current_response_budget(
    monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [
        _source_response(status) for status in (503, 429, 503, 503)
    ]

    with pytest.raises(bi.SourceBackendError) as excinfo:
        await _run_source_search(source, fake_client)

    assert fake_client.get.call_count == 2
    assert excinfo.value.status_code == 429


@pytest.mark.parametrize("source", _RETRY_SOURCES)
@pytest.mark.anyio
async def test_early_rate_limit_keeps_global_retry_cap(
    monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [
        _source_response(status) for status in (429, 503, 503, 503)
    ]

    with pytest.raises(bi.SourceBackendError) as excinfo:
        await _run_source_search(source, fake_client)

    assert fake_client.get.call_count == 4
    assert excinfo.value.status_code == 503


@pytest.mark.parametrize("source", _RETRY_SOURCES)
@pytest.mark.anyio
async def test_retry_after_is_capped(
    monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [
        _source_response(429, retry_after="600"),
        _source_success(source),
    ]

    assert await _run_source_search(source, fake_client) == []

    sleep.assert_awaited_once_with(20.0)


@pytest.mark.parametrize("source", _RETRY_SOURCES)
@pytest.mark.parametrize(
    "retry_after",
    ["", "not-a-number", "Wed, 30 Dec 2026 23:59:59 GMT", "-1", "1.5"],
)
@pytest.mark.anyio
async def test_invalid_retry_after_uses_computed_backoff(
    monkeypatch: pytest.MonkeyPatch, source: str, retry_after: str
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [
        _source_response(429, retry_after=retry_after),
        _source_success(source),
    ]

    assert await _run_source_search(source, fake_client) == []

    sleep.assert_awaited_once_with(bi._RETRY_BASE_DELAY)


@pytest.mark.parametrize("source", _RETRY_SOURCES)
@pytest.mark.anyio
async def test_retry_after_adds_no_jitter(
    monkeypatch: pytest.MonkeyPatch, source: str
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    jitter = MagicMock(return_value=0.25)
    monkeypatch.setattr(bi.random, "uniform", jitter)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [
        _source_response(429, retry_after="7"),
        _source_success(source),
    ]

    assert await _run_source_search(source, fake_client) == []

    sleep.assert_awaited_once_with(7)
    jitter.assert_not_called()


@pytest.mark.parametrize("status_code", sorted(bi._RETRYABLE_STATUSES))
@pytest.mark.anyio
async def test_search_bnf_retries_retryable_status(
    monkeypatch: pytest.MonkeyPatch, status_code: int
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [_source_response(status_code), _source_response(200)]

    results = await bi._search_bnf("Dune", "title", fake_client)

    assert results == []
    assert fake_client.get.call_count == 2
    sleep.assert_awaited_once_with(bi._RETRY_BASE_DELAY)


@pytest.mark.anyio
async def test_search_bnf_retries_a_rate_limit_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [
        _source_response(429) for _ in range(bi._RATE_LIMIT_ATTEMPT_LIMIT)
    ]

    with pytest.raises(bi.SourceBackendError) as excinfo:
        await bi._search_bnf("Dune", "title", fake_client)

    assert excinfo.value.reason == "rate_limited"
    assert fake_client.get.call_count == 2
    sleep.assert_awaited_once_with(bi._RETRY_BASE_DELAY)


@pytest.mark.anyio
async def test_search_bnf_does_not_retry_a_non_retryable_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.return_value = _source_response(400)

    with pytest.raises(bi.SourceBackendError) as excinfo:
        await bi._search_bnf("Dune", "title", fake_client)

    assert excinfo.value.reason == "unexpected_response"
    assert fake_client.get.call_count == 1
    sleep.assert_not_awaited()


@pytest.mark.anyio
async def test_search_bnf_raises_backend_error_on_transport_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = httpx.ConnectError("boom")

    with pytest.raises(bi.SourceBackendError) as excinfo:
        await bi._search_bnf("Dune", "title", fake_client)

    assert excinfo.value.source == "bnf"
    assert excinfo.value.reason == "unreachable"
    assert fake_client.get.call_count == 1
    sleep.assert_not_awaited()


@pytest.mark.anyio
async def test_search_bnf_title_with_quotes_still_queries(monkeypatch: pytest.MonkeyPatch) -> None:
    """A quote in a title must not break the CQL query into a silent empty result."""
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["query"] = request.url.params.get("query", "")
        return httpx.Response(200, text="<empty/>")

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        results = await bi._search_bnf('Le Seigneur des "Anneaux"', "title", client)

    assert results == []
    assert '""' not in seen["query"]
    assert seen["query"].count('"') % 2 == 0


# ── Hardened XML parsing ───────────────────────────────────────────────────────

_BILLION_LAUGHS = """<?xml version="1.0"?>
<!DOCTYPE lolz [
 <!ENTITY lol "lol">
 <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
 <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
]>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <recordData><mods:mods xmlns:mods="http://www.loc.gov/mods/v3">
    <mods:titleInfo><mods:title>&lol3;</mods:title></mods:titleInfo>
  </mods:mods></recordData>
</searchRetrieveResponse>"""

_XXE_FILE_READ = """<?xml version="1.0"?>
<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <recordData><mods:mods xmlns:mods="http://www.loc.gov/mods/v3">
    <mods:titleInfo><mods:title>&xxe;</mods:title></mods:titleInfo>
  </mods:mods></recordData>
</searchRetrieveResponse>"""


def test_map_loc_response_rejects_entity_expansion() -> None:
    """A hostile SRU payload must not be expanded, and must yield no candidates."""
    assert bi.map_loc_response(_BILLION_LAUGHS) == []


def test_map_loc_response_rejects_external_entity() -> None:
    """External entity references must not be resolved to local files."""
    assert bi.map_loc_response(_XXE_FILE_READ) == []


def test_map_bnf_response_rejects_entity_expansion() -> None:
    payload = _BILLION_LAUGHS.replace("mods:mods", "oai_dc:dc").replace(
        'xmlns:mods="http://www.loc.gov/mods/v3"',
        'xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/"',
    ).replace("mods:titleInfo", "").replace("mods:title", "dc:title").replace(
        "</mods:titleInfo>", ""
    ).replace("</mods:title>", "</dc:title>")
    assert bi.map_bnf_response(payload) == []


# ── Google fallback gating ─────────────────────────────────────────────────────

@pytest.mark.anyio
async def test_search_uses_google_when_all_parallel_sources_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    """With every parallel source off, Google Books must still answer as the fallback."""
    for flag, value in (
        ("open_library_import_search_enabled", False),
        ("bnf_import_search_enabled", False),
        ("inventaire_import_search_enabled", False),
        ("library_of_congress_import_search_enabled", False),
        ("dnb_import_search_enabled", False),
        ("hardcover_import_search_enabled", False),
        ("google_books_import_search_enabled", True),
    ):
        monkeypatch.setattr(bi.settings, flag, value)

    fake_gb = BookImportCandidate(title="GB Book", source="google_books")
    monkeypatch.setattr(bi, "_search_google_books", AsyncMock(return_value=[fake_gb]))

    results = await bi.search("query", "title", api_key="key")
    assert [r.source for r in results] == ["google_books"]


@pytest.mark.anyio
async def test_search_skips_google_when_fallback_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    """Disabling the fallback must stop the Google request entirely."""
    for flag, value in (
        ("open_library_import_search_enabled", False),
        ("bnf_import_search_enabled", False),
        ("inventaire_import_search_enabled", False),
        ("library_of_congress_import_search_enabled", False),
        ("dnb_import_search_enabled", False),
        ("hardcover_import_search_enabled", False),
        ("google_books_import_search_enabled", False),
    ):
        monkeypatch.setattr(bi.settings, flag, value)

    google = AsyncMock(return_value=[BookImportCandidate(title="GB", source="google_books")])
    monkeypatch.setattr(bi, "_search_google_books", google)

    results = await bi.search("query", "title", api_key="key")
    assert results == []
    google.assert_not_awaited()


@pytest.mark.anyio
async def test_search_with_progress_reports_disabled_google_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    for flag, value in (
        ("open_library_import_search_enabled", False),
        ("bnf_import_search_enabled", False),
        ("inventaire_import_search_enabled", False),
        ("library_of_congress_import_search_enabled", False),
        ("dnb_import_search_enabled", False),
        ("hardcover_import_search_enabled", False),
        ("google_books_import_search_enabled", False),
    ):
        monkeypatch.setattr(bi.settings, flag, value)

    google = AsyncMock(return_value=[BookImportCandidate(title="GB", source="google_books")])
    monkeypatch.setattr(bi, "_search_google_books", google)

    events = []
    async for e in bi.search_with_progress("query", "title", api_key="key"):
        events.append(e)

    assert any(
        e.get("stage") == "google_books" and e.get("reason") == "disabled" for e in events
    )
    google.assert_not_awaited()


@pytest.mark.anyio
async def test_search_with_progress_still_completes_without_parallel_sources(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A Google-only deployment is valid and must still emit a complete event."""
    for flag, value in (
        ("open_library_import_search_enabled", False),
        ("bnf_import_search_enabled", False),
        ("inventaire_import_search_enabled", False),
        ("library_of_congress_import_search_enabled", False),
        ("dnb_import_search_enabled", False),
        ("hardcover_import_search_enabled", False),
        ("google_books_import_search_enabled", True),
    ):
        monkeypatch.setattr(bi.settings, flag, value)

    fake_gb = BookImportCandidate(title="GB Book", source="google_books")
    monkeypatch.setattr(bi, "_search_google_books", AsyncMock(return_value=[fake_gb]))

    events = []
    async for e in bi.search_with_progress("query", "title", api_key="key"):
        events.append(e)

    complete = [e for e in events if e.get("stage") == "complete"]
    assert len(complete) == 1
    assert len(complete[0]["results"]) == 1


# ── _parse_page_count ──────────────────────────────────────────────────────────

def test_parse_page_count_valid() -> None:
    assert bi._parse_page_count("1 vol. (265 p.) ; 20 cm") == 265
    assert bi._parse_page_count("412 p. ; 22 cm.") == 412
    assert bi._parse_page_count("1,234 p.") == 1234
    assert bi._parse_page_count("528 p. : 23 cm.") == 528


def test_parse_page_count_invalid() -> None:
    assert bi._parse_page_count("no pages") is None
    assert bi._parse_page_count("") is None


# ── Source registry ─────────────────────────────────────────────────────────────

def test_book_sources_registry() -> None:
    stages = [s.stage for s in bi._build_sources("")]
    assert "open_library" in stages
    assert "bnf" in stages
    assert "inventaire" in stages
    assert "library_of_congress" in stages
    assert "dnb" in stages
    assert "hardcover" in stages


# ── Deutsche Nationalbibliothek ─────────────────────────────────────────────────

# Shaped like a real DNB SRU response: the SRU namespace is the root default and the
# MARC21 record declares its own. The title carries the U+0098/U+009C non-sorting markers
# the DNB uses in place of the MARC nonfiling indicator.
DNB_SAMPLE_XML = """<?xml version="1.0" encoding="UTF-8"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <version>1.1</version>
  <numberOfRecords>1</numberOfRecords>
  <records><record>
    <recordSchema>MARC21-xml</recordSchema>
    <recordPacking>xml</recordPacking>
    <recordData>
      <record xmlns="http://www.loc.gov/MARC21/slim" type="Bibliographic">
        <leader>00000nam a2200000 c 4500</leader>
        <controlfield tag="001">1395279225</controlfield>
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="020" ind1=" " ind2=" ">
          <subfield code="a">9783328115458</subfield>
          <subfield code="c">EUR 18.00</subfield>
          <subfield code="9">978-3-328-11545-8</subfield>
        </datafield>
        <datafield tag="041" ind1=" " ind2=" ">
          <subfield code="a">ger</subfield>
        </datafield>
        <datafield tag="100" ind1="1" ind2=" ">
          <subfield code="0">(DE-588)118577166</subfield>
          <subfield code="a">Mann, Thomas.</subfield>
          <subfield code="d">1875-1955</subfield>
          <subfield code="4">aut</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">\u0098Der\u009c Zauberberg</subfield>
          <subfield code="b">Penguin Klassiker</subfield>
        </datafield>
        <datafield tag="264" ind1=" " ind2="1">
          <subfield code="a">München</subfield>
          <subfield code="b">Penguin</subfield>
          <subfield code="c">2027</subfield>
        </datafield>
        <datafield tag="300" ind1=" " ind2=" ">
          <subfield code="a">1184 Seiten</subfield>
          <subfield code="c">19 cm</subfield>
        </datafield>
        <datafield tag="650" ind1=" " ind2="7">
          <subfield code="a">Deutsche Literatur</subfield>
        </datafield>
        <datafield tag="689" ind1="0" ind2="0">
          <subfield code="a">Deutsche Literatur</subfield>
        </datafield>
        <datafield tag="520" ind1=" " ind2=" ">
          <subfield code="a">Ein Roman über einen Menschen.</subfield>
        </datafield>
      </record>
    </recordData>
  </record></records>
</searchRetrieveResponse>"""


def _dnb_record(body: str) -> str:
    """Wrap MARC21 record fields in the SRU envelope the DNB returns."""
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <recordData><record xmlns="http://www.loc.gov/MARC21/slim" type="Bibliographic">
    {body}
  </record></recordData>
</searchRetrieveResponse>"""


def test_map_dnb_response_basic() -> None:
    candidates = bi.map_dnb_response(DNB_SAMPLE_XML)
    assert len(candidates) == 1
    c = candidates[0]
    # The non-sorting markers must not survive into the title.
    assert c.title == "Der Zauberberg"
    assert c.subtitle == "Penguin Klassiker"
    assert c.author == "Thomas Mann"
    assert c.authors == ["Thomas Mann"]
    assert c.publisher == "Penguin"
    assert c.published_year == 2027
    assert c.page_count == 1184
    assert c.language == "DE"
    assert c.isbn == "9783328115458"
    # 689 restates 650, so tags must not be doubled.
    assert c.tags == "Deutsche Literatur"
    assert c.blurb == "Ein Roman über einen Menschen."
    assert c.source == "dnb"
    assert c.cover_url is None


def test_map_dnb_response_uses_first_245_with_a_title() -> None:
    """245 is non-repeating; the first field carrying a $a is the title.

    The first indicator only says whether a title added entry is made, so it must not be
    used to rank candidate titles.
    """
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Erster Titel</subfield>
        </datafield>
        <datafield tag="245" ind1="0" ind2="0">
          <subfield code="a">Zweiter Titel</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].title == "Erster Titel"


def test_map_dnb_response_skips_245_without_a_title() -> None:
    """A 245 with no $a is not a title, so the record is still imported."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="b">Nur ein Resttitel</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Tatsächlicher Titel</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].title == "Tatsächlicher Titel"


def test_map_dnb_response_strips_nonfiling_markers() -> None:
    """U+0098 and U+009C are DNB non-sorting markers, not part of the title."""
    xml = _dnb_record(f"""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">\u0098Der\u009c Zauberberg</subfield>
        </datafield>
    """)
    c = bi.map_dnb_response(xml)[0]
    assert c.title == "Der Zauberberg"
    assert "\u0098" not in c.title


def test_map_dnb_response_skips_non_author_1xx() -> None:
    """A 1XX coded as editor or translator is a contributor, not the book author."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="100" ind1="1" ind2=" ">
          <subfield code="a">Herausgeber, Hans</subfield>
          <subfield code="4">edt</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Anthologie</subfield>
        </datafield>
    """)
    c = bi.map_dnb_response(xml)[0]
    assert c.authors is None
    assert c.author is None


def test_map_dnb_response_falls_back_to_corporate_author() -> None:
    """A work with no personal name still has a 110 corporate author."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="110" ind1="2" ind2=" ">
          <subfield code="a">Deutsche Akademie</subfield>
          <subfield code="4">aut</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Bericht</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].authors == ["Deutsche Akademie"]


def test_map_dnb_response_ignores_invalid_isbn_field() -> None:
    """A 020 with a $q note records an ISBN the DNB itself says is wrong.

    $9 then normalizes that bad value, so the whole field has to be dropped: importing
    it would attach the book to an ISBN that identifies something else.
    """
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="020" ind1=" " ind2=" ">
          <subfield code="z">9783161484100</subfield>
          <subfield code="q">falsche ISBN in Vorlage</subfield>
          <subfield code="9">978-3-16-148410-0</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Kochbuch</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].isbn is None


def test_map_dnb_response_keeps_isbn_from_other_valid_field() -> None:
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="020" ind1=" " ind2=" ">
          <subfield code="z">1111111111111</subfield>
          <subfield code="q">falsche ISBN in Vorlage</subfield>
        </datafield>
        <datafield tag="020" ind1=" " ind2=" ">
          <subfield code="a">9783328115458</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Der Zauberberg</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].isbn == "9783328115458"


def test_map_dnb_response_appends_author_coded_co_authors() -> None:
    """The DNB puts co-authors in 700 added entries, so they must be collected.

    Editors, translators and illustrators are far more common in 700 than authors are, so
    only fields explicitly coded as authors may be added.
    """
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="100" ind1="1" ind2=" ">
          <subfield code="a">Angermann, Detlef</subfield>
          <subfield code="4">aut</subfield>
        </datafield>
        <datafield tag="700" ind1="1" ind2=" ">
          <subfield code="a">Seitz, Florian</subfield>
          <subfield code="4">aut</subfield>
        </datafield>
        <datafield tag="700" ind1="1" ind2=" ">
          <subfield code="a">Hugentobler, Urs</subfield>
          <subfield code="4">aut</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Mission Erde</subfield>
        </datafield>
    """)
    c = bi.map_dnb_response(xml)[0]
    assert c.authors == ["Detlef Angermann", "Florian Seitz", "Urs Hugentobler"]
    assert c.author == "Detlef Angermann"


@pytest.mark.parametrize("role, name", [
    ("edt", "Herausgeber, Hans"),
    ("trl", "Übersetzer, Inge"),
    ("ill", "Illustrator, Piet"),
    ("art", "Künstler, Karl"),
])
def test_map_dnb_response_skips_non_author_coauthors(role: str, name: str) -> None:
    """A 700 coded as anything but an author is a contributor, not a co-author."""
    xml = _dnb_record(f"""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="100" ind1="1" ind2=" ">
          <subfield code="a">Mann, Thomas</subfield>
          <subfield code="4">aut</subfield>
        </datafield>
        <datafield tag="700" ind1="1" ind2=" ">
          <subfield code="a">{name}</subfield>
          <subfield code="4">{role}</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Anthologie</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].authors == ["Thomas Mann"]


def test_map_dnb_response_ignores_uncoded_700() -> None:
    """A 700 with no relator is not safe to call an author, unlike an uncoded 1XX.

    The 1XX main entry is the record's own statement of who wrote the book. A 700 is an
    added entry, and the DNB codes every one of them, so an uncoded 700 is ambiguous.
    """
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="100" ind1="1" ind2=" ">
          <subfield code="a">Mann, Thomas</subfield>
          <subfield code="4">aut</subfield>
        </datafield>
        <datafield tag="700" ind1="1" ind2=" ">
          <subfield code="a">Uncodierter Name</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Anthologie</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].authors == ["Thomas Mann"]


def test_map_dnb_response_handles_undated_publication() -> None:
    """German records without a year carry "o.J." (ohne Jahr) or "n.d." instead."""
    for placeholder in ("o.J.", "n.d.", "[o.J.]", "o. J."):
        xml = _dnb_record(f"""
            <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
            <datafield tag="264" ind1=" " ind2="1">
              <subfield code="b">Verlag</subfield>
              <subfield code="c">{placeholder}</subfield>
            </datafield>
            <datafield tag="245" ind1="1" ind2="0">
              <subfield code="a">Ohne Jahresangabe</subfield>
            </datafield>
        """)
        c = bi.map_dnb_response(xml)[0]
        assert c.publisher == "Verlag", placeholder
        assert c.published_year is None, placeholder


def test_map_dnb_response_accepts_uncoded_main_entry() -> None:
    """An uncoded 1XX is still the main entry, so it is accepted as the author."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="100" ind1="1" ind2=" ">
          <subfield code="a">Anonymus</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Ohne Verfasserangabe</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].authors == ["Anonymus"]


def test_map_dnb_response_uses_260_for_older_records() -> None:
    """Older records carry the publication statement in 260, which has no indicator."""
    xml = _dnb_record("""
        <controlfield tag="008">990101s1990    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="260" ind1=" " ind2=" ">
          <subfield code="a">Weimar</subfield>
          <subfield code="b">Verlag</subfield>
          <subfield code="c">1990</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Altbestand</subfield>
        </datafield>
    """)
    c = bi.map_dnb_response(xml)[0]
    assert c.publisher == "Verlag"
    assert c.published_year == 1990


def test_map_dnb_response_ignores_copyright_statement() -> None:
    """264 with second indicator 4 is the copyright statement, not the publication."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="264" ind1=" " ind2="4">
          <subfield code="b">Reclam</subfield>
          <subfield code="c">©1999</subfield>
        </datafield>
        <datafield tag="264" ind1=" " ind2="1">
          <subfield code="a">München</subfield>
          <subfield code="b">Hanser</subfield>
          <subfield code="c">2027</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Neuauflage</subfield>
        </datafield>
    """)
    c = bi.map_dnb_response(xml)[0]
    assert c.publisher == "Hanser"
    assert c.published_year == 2027


def test_map_dnb_response_accepts_264_without_indicator() -> None:
    """A 264 with no second indicator is still the only publication statement."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="264" ind1=" ">
          <subfield code="b">Selfpublisher</subfield>
          <subfield code="c">2020</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Eigenverlag</subfield>
        </datafield>
    """)
    c = bi.map_dnb_response(xml)[0]
    assert c.publisher == "Selfpublisher"
    assert c.published_year == 2020


def test_map_dnb_response_normalizes_isbn10() -> None:
    """ISBNs are normalized to ISBN-13 so they match every other source's output."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="020" ind1=" " ind2=" ">
          <subfield code="a">3328115455</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Der Zauberberg</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].isbn == "9783328115458"


def test_map_dnb_response_normalizes_hyphenated_isbn_from_subfield_9() -> None:
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="020" ind1=" " ind2=" ">
          <subfield code="9">978-3-328-11545-8</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Der Zauberberg</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].isbn == "9783328115458"


def test_map_dnb_response_discards_unparseable_isbn() -> None:
    """An ISBN that cannot be normalized is dropped rather than stored verbatim."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="020" ind1=" " ind2=" ">
          <subfield code="a">keine-nummer</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Titel ohne ISBN</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].isbn is None


def test_map_dnb_response_caps_subject_headings() -> None:
    """Tags are capped at three like the BnF and Library of Congress providers."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="650" ind1=" " ind2=" ">
          <subfield code="a">Erstes</subfield>
        </datafield>
        <datafield tag="650" ind1=" " ind2=" ">
          <subfield code="a">Zweites</subfield>
        </datafield>
        <datafield tag="650" ind1=" " ind2=" ">
          <subfield code="a">Drittes</subfield>
        </datafield>
        <datafield tag="650" ind1=" " ind2=" ">
          <subfield code="a">Viertes</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">Viele Schlagwörter</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].tags == "Erstes, Zweites, Drittes"


def test_parse_dnb_page_count_does_not_backtrack() -> None:
    """A long run with no page-count keyword must not cost quadratic time.

    The old lazy pattern spent ~360 ms on this input; the bounded one must stay flat, so
    a hostile 300$a cannot stall a search.
    """
    import time

    for payload in ("1" + " " * 5000, "1" + "9" * 5000, "1.1.1." * 1000):
        start = time.perf_counter()
        assert bi._parse_dnb_page_count(payload) is None
        assert (time.perf_counter() - start) < 0.25, payload[:16]


def test_map_dnb_response_unwraps_supplied_publisher_and_year() -> None:
    """Square brackets mark a value the cataloguer supplied rather than transcribed.

    The title keeps its brackets because there they are part of the title itself: the
    Library of Congress documents titles such as `24500$a[Man smoking at window]`.
    """
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">[Lisboa]</subfield>
        </datafield>
        <datafield tag="264" ind1=" " ind2="1">
          <subfield code="a">[Lisboa]</subfield>
          <subfield code="b">[Editora]</subfield>
          <subfield code="c">[2026]</subfield>
        </datafield>
    """)
    c = bi.map_dnb_response(xml)[0]
    assert c.title == "[Lisboa]"
    assert c.publisher == "Editora"
    assert c.published_year == 2026


def test_map_dnb_response_reads_language_from_008() -> None:
    """Records without a 041 still carry the language in the 008 fixed field."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||por  </controlfield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">A montanha</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].language == "PT"


def test_map_dnb_response_prefers_041_over_008() -> None:
    """041$a is the language of the text; 008 can disagree on translated works."""
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="041" ind1=" " ind2=" ">
          <subfield code="a">por</subfield>
          <subfield code="h">ger</subfield>
        </datafield>
        <datafield tag="245" ind1="1" ind2="0">
          <subfield code="a">A montanha</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml)[0].language == "PT"


def test_map_dnb_response_no_title_is_skipped() -> None:
    xml = _dnb_record("""
        <controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="100" ind1="1" ind2=" ">
          <subfield code="a">Mann, Thomas</subfield>
        </datafield>
    """)
    assert bi.map_dnb_response(xml) == []


def test_map_dnb_response_empty() -> None:
    xml = """<?xml version="1.0"?>
<searchRetrieveResponse xmlns="http://www.loc.gov/zing/srw/">
  <numberOfRecords>0</numberOfRecords>
</searchRetrieveResponse>"""
    assert bi.map_dnb_response(xml) == []


def test_map_dnb_response_malformed_xml() -> None:
    assert bi.map_dnb_response("<not-xml") == []


def test_map_dnb_response_rejects_entity_expansion() -> None:
    """A hostile SRU payload must not be expanded, and must yield no candidates."""
    payload = _BILLION_LAUGHS.replace(
        "<mods:titleInfo><mods:title>&lol3;</mods:title></mods:titleInfo>",
        f"""<controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="245" ind1="1" ind2="0"><subfield code="a">&lol3;</subfield></datafield>""",
    )
    assert bi.map_dnb_response(payload) == []


def test_map_dnb_response_rejects_external_entity() -> None:
    """External entity references must not be resolved to local files."""
    payload = _XXE_FILE_READ.replace(
        "<mods:titleInfo><mods:title>&xxe;</mods:title></mods:titleInfo>",
        f"""<controlfield tag="008">260331s2027    gw ||||| |||| 00||||ger  </controlfield>
        <datafield tag="245" ind1="1" ind2="0"><subfield code="a">&xxe;</subfield></datafield>""",
    )
    assert bi.map_dnb_response(payload) == []


@pytest.mark.parametrize("raw, expected", [
    ("Mann, Thomas.", "Thomas Mann"),
    ("Popper, Karl R.", "Karl R. Popper"),
    ("Goethe, Johann Wolfgang von", "Johann Wolfgang von Goethe"),
    ("Beethoven, Ludwig van", "Ludwig van Beethoven"),
    ("Einstein, Albert", "Albert Einstein"),
    ("  Surname  ", "Surname"),
    # strip(" ,;") removes a dangling separator, so these never reach the split.
    ("Ludwig van Beethoven, ", "Ludwig van Beethoven"),
    ("Surname,", "Surname"),
    (",Forename", "Forename"),
    ("Beethoven, L.", "L. Beethoven"),
    # A name that is not inverted carries no inversion punctuation, so titles and
    # abbreviations keep their periods whatever their length.
    ("Dr.", "Dr."),
    ("Prof.", "Prof."),
    ("MSc.", "MSc."),
    ("BSc.", "BSc."),
    ("Ab.", "Ab."),
    ("R.", "R."),
    ("Prof. Dr. Schmidt", "Prof. Dr. Schmidt"),
    ("Deutsche Akademie der Wissenschaften", "Deutsche Akademie der Wissenschaften"),
])
def test_reverse_dnb_name(raw: str, expected: str) -> None:
    """1XX names are catalogued inverted and must read naturally once reversed."""
    assert bi._reverse_dnb_name(raw) == expected


@pytest.mark.parametrize("text, expected", [
    ("1184 Seiten", 1184),
    ("1.184 Seiten", 1184),
    ("1 184 Seiten", 1184),
    ("1,184 Seiten", 1184),
    ("1 184 Seiten", 1184),
    ("926 pages", 926),
    ("416 sidor", 416),
    ("XXXIX, 601 S.", 601),
    ("XXIV, 601 S.", 601),
    ("219 Seiten", 219),
    ("12 Seiten", 12),
    ("Bd. 1 184 Seiten", 1184),
    # A decimal must be rejected, not read as a page count.
    ("1.5 pages", None),
    ("1,5 sidor", None),
    ("1,23 Seiten", None),
    ("1 Band", None),
    ("", None),
])
def test_parse_dnb_page_count(text: str, expected: int | None) -> None:
    """Extent statements are localized; only the arabic page count is usable."""
    assert bi._parse_dnb_page_count(text) == expected


def _dnb_client(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.anyio
async def test_search_dnb_isbn_query() -> None:
    """An ISBN search queries the num index with the normalized ISBN-13."""
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, text=DNB_SAMPLE_XML)

    async with _dnb_client(handler) as client:
        candidates = await bi._search_dnb("978-3-328-11545-8", "isbn", client)

    assert seen["query"] == "num=9783328115458"
    assert seen["recordSchema"] == "MARC21-xml"
    assert seen["version"] == "1.1"
    assert candidates[0].title == "Der Zauberberg"


@pytest.mark.anyio
async def test_search_dnb_title_query() -> None:
    """A title search is quoted so "and" or "or" in it is not read as a CQL operator."""
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, text="<searchRetrieveResponse/>")

    async with _dnb_client(handler) as client:
        await bi._search_dnb("Das Maß der Erde", "title", client)

    assert seen["query"] == 'tit="Das Maß der Erde"'


@pytest.mark.anyio
async def test_search_dnb_sanitizes_cql_term() -> None:
    """A quote in the query must not terminate the CQL string early."""
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, text="<searchRetrieveResponse/>")

    async with _dnb_client(handler) as client:
        await bi._search_dnb('Der "Zauberberg', "title", client)

    assert seen["query"] == 'tit="Der Zauberberg"'


@pytest.mark.anyio
async def test_search_dnb_empty_title_returns_no_request() -> None:
    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover
        raise AssertionError("no request should be sent")

    async with _dnb_client(handler) as client:
        assert await bi._search_dnb('"', "title", client) == []


@pytest.mark.anyio
async def test_search_dnb_invalid_isbn_returns_no_request() -> None:
    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover
        raise AssertionError("no request should be sent")

    async with _dnb_client(handler) as client:
        assert await bi._search_dnb("not-an-isbn", "isbn", client) == []


@pytest.mark.parametrize("status_code", sorted(bi._RETRYABLE_STATUSES))
@pytest.mark.anyio
async def test_search_dnb_retries_retryable_status(
    monkeypatch: pytest.MonkeyPatch, status_code: int
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [_source_response(status_code), _source_response(200)]

    results = await bi._search_dnb("Faust", "title", fake_client)

    assert results == []
    assert fake_client.get.call_count == 2
    sleep.assert_awaited_once_with(bi._RETRY_BASE_DELAY)


@pytest.mark.anyio
async def test_search_dnb_retries_a_rate_limit_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.side_effect = [
        _source_response(429) for _ in range(bi._RATE_LIMIT_ATTEMPT_LIMIT)
    ]

    with pytest.raises(bi.SourceBackendError) as excinfo:
        await bi._search_dnb("Faust", "title", fake_client)

    assert excinfo.value.reason == "rate_limited"
    assert fake_client.get.call_count == 2
    sleep.assert_awaited_once_with(bi._RETRY_BASE_DELAY)


@pytest.mark.anyio
async def test_search_dnb_does_not_retry_a_non_retryable_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sleep = _patch_retry_delays(monkeypatch)
    fake_client = AsyncMock()
    fake_client.get.return_value = _source_response(400)

    with pytest.raises(bi.SourceBackendError) as excinfo:
        await bi._search_dnb("Faust", "title", fake_client)

    assert excinfo.value.reason == "unexpected_response"
    assert fake_client.get.call_count == 1
    sleep.assert_not_awaited()


@pytest.mark.anyio
async def test_search_dnb_raises_backend_error_on_http_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_retry_delays(monkeypatch)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="unavailable")

    async with _dnb_client(handler) as client:
        with pytest.raises(bi.SourceBackendError) as excinfo:
            await bi._search_dnb("Faust", "title", client)

    assert excinfo.value.source == "dnb"
    assert excinfo.value.status_code == 503


@pytest.mark.anyio
async def test_search_dnb_raises_backend_error_on_transport_failure() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom")

    async with _dnb_client(handler) as client:
        with pytest.raises(bi.SourceBackendError) as excinfo:
            await bi._search_dnb("Faust", "title", client)

    assert excinfo.value.source == "dnb"
    assert excinfo.value.reason == "unreachable"


@pytest.mark.anyio
async def test_dnb_is_reported_in_progress_events(monkeypatch: pytest.MonkeyPatch) -> None:
    """A finished DNB search reports its own stage with a result count."""
    monkeypatch.setattr(bi, "_search_open_library", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_bnf", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_inventaire", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_loc", AsyncMock(return_value=[]))
    monkeypatch.setattr(bi, "_search_dnb", AsyncMock(return_value=[BookImportCandidate(
        title="Der Zauberberg", source="dnb",
    )]))

    events = []
    async for e in bi.search_with_progress("Der Zauberberg", "title"):
        events.append(e)

    assert any(e.get("stage") == "dnb" and e.get("status") == "searching" for e in events)
    assert any(e.get("stage") == "dnb" and e.get("status") == "done" and e.get("count") == 1
               for e in events)
    complete = [e for e in events if e.get("stage") == "complete"][0]
    assert complete["results"][0]["source"] == "dnb"


def test_dnb_is_skipped_when_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bi.settings, "dnb_import_search_enabled", False)
    spec = next(s for s in bi._build_sources("") if s.stage == "dnb")
    assert spec.enabled() is False
    assert spec.display_name == "Deutsche Nationalbibliothek"


# ── Open Library subtitle field ────────────────────────────────────────────────

#: Every field Open Library is asked for. It only returns what the ``fields``
#: parameter names, so a missing name here is a permanently empty column, and a
#: dropped one is a silent regression in the candidates.
OPEN_LIBRARY_REQUESTED_FIELDS: set[str] = {
    "title",
    "author_name",
    "isbn",
    "publisher",
    "first_publish_year",
    "number_of_pages_median",
    "subject",
    "cover_i",
    "language",
    "subtitle",
    # The two series fields. A field outside this list is never returned, so an
    # unrequested series is indistinguishable from a book with no series.
    "series_name",
    "series_position",
}


def _open_library_transport(seen: dict) -> httpx.MockTransport:
    """Record the outgoing ``fields`` parameter and answer with no docs."""

    def handler(request: httpx.Request) -> httpx.Response:
        seen["fields"] = request.url.params.get("fields", "")
        seen["limit"] = request.url.params.get("limit", "")
        return httpx.Response(200, json={"docs": []})

    return httpx.MockTransport(handler)


@pytest.mark.parametrize(
    ("query", "search_type", "expected_limit"),
    [
        ("9781234567897", "isbn", "5"),
        ("Dune", "title", "10"),
    ],
)
@pytest.mark.anyio
async def test_search_open_library_requests_the_subtitle_and_series_fields(
    query: str, search_type: str, expected_limit: str
) -> None:
    """An unrequested field is always empty, whatever the docs would have carried.

    The asserted set is every field ``map_open_library`` reads, subtitle and the
    ``series_name``/``series_position`` pair included, and it is checked in both
    query branches, because the two ``fields`` strings are written out separately.
    """
    seen: dict = {}

    async with httpx.AsyncClient(transport=_open_library_transport(seen)) as client:
        await bi._search_open_library(query, search_type, client)

    assert set(seen["fields"].split(",")) == OPEN_LIBRARY_REQUESTED_FIELDS
    # The two branches differ only in query and limit, both unchanged here.
    assert seen["limit"] == expected_limit


@pytest.mark.parametrize(
    ("doc", "expected"),
    [
        ({"title": "Dune", "subtitle": "The Saga of Dune"}, "The Saga of Dune"),
        # No subtitle in the doc, and an empty one, both stay unset rather than
        # becoming an empty string the import form would show.
        ({"title": "Dune"}, None),
        ({"title": "Dune", "subtitle": ""}, None),
        # A whitespace-only subtitle is different: a non-empty string is truthy, so the
        # mapper's `or None` keeps it and it would be stored as a blank subtitle. This
        # row records what the code does today rather than what it ideally would, so
        # trimming here stays a decision someone takes on purpose.
        ({"title": "Dune", "subtitle": "   "}, "   "),
    ],
)
def test_map_open_library_carries_the_subtitle(doc: dict, expected: str | None) -> None:
    assert bi.map_open_library(doc).subtitle == expected


# ── Series and volume from Open Library (plan 93, 7.1) ───────────────────────

#: Every value ``_parse_series_position`` has to survive. D20 makes "never
#: raises" a requirement rather than a nicety: inside ``_search_open_library``
#: the mapping runs after the request handler, at
#: ``backend/app/services/book_import.py``'s list comprehension over the docs,
#: so one raise there is turned into one source-wide ``backend_error`` event by
#: the source runner and every Open Library candidate for that search is lost.
#: The expected column is what the parser answers, not a wish: the plan fixes
#: the digit-run rule, the nine-character cap, and the span refusal.
SERIES_POSITION_CASES: list[tuple[str, object, int | None]] = [
    # D20's junk list.
    ("none", None, None),
    ("list", ["1"], None),
    ("int", 1, None),
    ("float", 1.0, None),
    ("bool", True, None),
    ("empty string", "", None),
    ("roman numeral only", "Vol. I", None),
    ("volume with parenthetical", "1 (of 5)", 1),
    ("french tome", "t. 3", 3),
    ("twenty digit string", "12345678901234567890", None),
    # The measured Open Library shapes: a digit run on its own.
    ("bare digit run", "1", 1),
    ("numbered prefix", "no. 12", 12),
    ("trailing punctuation", "7.", 7),
    ("surrounding spaces", " 7 ", 7),
    ("zero is a volume", "0", 0),
    ("nine digits is at the cap", "123456789", 123456789),
    ("ten digits is past the cap", "1234567890", None),
    # A span is not a position: storing 1 for a "1-7" box set is the
    # wrong-volume guess D8 refuses. A span is also written with more than one
    # kind of dash, so the refusal has to know the whole dash set.
    ("span", "1-7", None),
    ("span with spaces", "1 - 7", None),
    ("span after words", "Book 1-12", None),
    # The dashes are written as escapes so the file holds no literal dash
    # characters: U+2013, U+2014 and U+2212 are what catalogues actually print.
    ("en dash span", "1\u20137", None),
    ("en dash span with spaces", "1 \u2013 7", None),
    ("em dash span", "1\u20147", None),
    ("minus sign span", "1\u22127", None),
    # A digit run that a dash or minus sign sits in front of states a negative
    # position, and no path may store one: the schemas refuse a negative volume
    # outright (D8), so reading "-3" as its own absolute value 3 invents a volume
    # for a book that says it has none. All four characters are here, because the
    # set behind the guard is the same set in both roles, and a battery that tried
    # only two of them in this role would let a guard narrowed to hyphen-minus pass.
    ("dash before the digits", "tome -3", None),
    ("leading minus", "-3", None),
    ("spaced leading minus", " -3", None),
    ("unicode minus before the digits", "\u22123", None),
    ("en dash before the digits", "\u20133", None),
    ("em dash before the digits", "\u20143", None),
    ("en dash before a spaced digit", "tome \u2013 3", None),
    ("em dash before a spaced digit", "tome \u2014 3", None),
    ("dash before a spaced digit", "tome - 3", None),
    # A dash with no digit behind it ranges nothing, so it stays a position.
    ("trailing dash", "3-", 3),
    ("no digits at all", "vol. one", None),
]


@pytest.mark.parametrize(
    ("label", "value", "expected"),
    SERIES_POSITION_CASES,
    ids=[case[0] for case in SERIES_POSITION_CASES],
)
def test_parse_series_position_answers_every_input(label: str, value: object, expected: int | None) -> None:
    """The position parser is total: an answer for every input, a raise for none."""
    assert bi._parse_series_position(value) == expected


@pytest.mark.parametrize(
    ("doc", "expected_series", "expected_volume"),
    [
        # The measured shape: both fields are lists, entry 0 is the value.
        (
            {"title": "Stone", "series_name": ["Harry Potter"], "series_position": ["1"]},
            "Harry Potter",
            1,
        ),
        # Several names is routine for box sets: entry 0 wins (D10).
        (
            {"title": "Stone", "series_name": ["Harry Potter", "Harry Potter Collection"],
             "series_position": ["1", "1"]},
            "Harry Potter",
            1,
        ),
        # Absent, empty, and unusable entries all mean "this source says nothing".
        ({"title": "Stone"}, None, None),
        ({"title": "Stone", "series_name": [], "series_position": []}, None, None),
        ({"title": "Stone", "series_name": [None], "series_position": [None]}, None, None),
        ({"title": "Stone", "series_name": ["   "], "series_position": [""]}, None, None),
        # A bare string is not a list, so it is never indexed into: entry 0 of
        # "Harry Potter" would otherwise store the letter "H".
        ({"title": "Stone", "series_name": "Harry Potter"}, None, None),
        ({"title": "Stone", "series_position": "3"}, None, None),
        ({"title": "Stone", "series_name": ["Potter"], "series_position": [3]}, "Potter", None),
        # A span names no single volume.
        (
            {"title": "Stone", "series_name": ["Harry Potter"], "series_position": ["1-7"]},
            "Harry Potter",
            None,
        ),
        # Surrounding spaces go, the way every other path that stores a series
        # trims it, so one series cannot become two.
        (
            {"title": "Stone", "series_name": ["  Discworld  "], "series_position": [" 8 "]},
            "Discworld",
            8,
        ),
        # A name longer than the 255 characters the column holds cannot be
        # built into a candidate at all: SQLModel validates on construction, so
        # passing it through would raise inside the mapper and cost the whole
        # source its results. Refusing it costs one book its series.
        ({"title": "Stone", "series_name": ["A" * 256]}, None, None),
        ({"title": "Stone", "series_name": ["A" * 255]}, "A" * 255, None),
    ],
)
def test_map_open_library_carries_the_series_and_volume(
    doc: dict, expected_series: str | None, expected_volume: int | None
) -> None:
    candidate = bi.map_open_library(doc)
    assert candidate.series == expected_series
    assert candidate.volume_number == expected_volume


def test_map_open_library_logs_the_discarded_series_names(caplog: pytest.LogCaptureFixture) -> None:
    """D10: the extra names are logged at debug level, never dropped in silence.

    Asserted as "the discarded names appear", not as one exact rendering: how the
    list is written is the logging module's business, and a test that restates
    ``['B', 'C']`` breaks on any unrelated change to the message.
    """
    with caplog.at_level("DEBUG", logger="app.services.book_import"):
        candidate = bi.map_open_library(
            {"title": "Omnibus", "isbn": ["9781234567897"], "series_name": ["Keeper", "Second Name", "Third Name"]}
        )
    assert candidate.series == "Keeper"
    messages = [record.message for record in caplog.records if "Discarded extra series names" in record.message]
    assert messages, "the discarded names were dropped without a log line"
    logged = " ".join(messages)
    assert "Second Name" in logged
    assert "Third Name" in logged


def test_log_discarded_series_names_copies_nothing_when_debug_is_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The discarded tail is only sliced when something will read it.

    ``logger.debug`` evaluates its arguments before the level check, so the
    ``value[1:]`` copy is built per multi-series book per search even though the
    line is dropped. A list subclass counts the slices, which is the only way to
    see the copy at all: nothing about the logged text changes either way.
    """
    calls: list[int] = []

    class _CountingNames(list):
        def __getitem__(self, index: object) -> object:
            if isinstance(index, slice):
                calls.append(1)
            return list.__getitem__(self, index)

    monkeypatch.setattr(bi.logger, "isEnabledFor", lambda _level: False)
    names = _CountingNames(["First", "Second", "Third"])
    bi._log_discarded_series_names(names, "Omnibus")
    assert calls == [], "the discarded tail was copied for a logger that drops it"

    monkeypatch.setattr(bi.logger, "isEnabledFor", lambda _level: True)
    bi._log_discarded_series_names(names, "Omnibus")
    assert len(calls) == 1, "with debug on, the tail should be built exactly once"


def test_map_open_library_logs_a_refused_series_span(caplog: pytest.LogCaptureFixture) -> None:
    """The span refusal is the one case where a position was there and went unused."""
    with caplog.at_level("DEBUG", logger="app.services.book_import"):
        candidate = bi.map_open_library(
            {"title": "Box", "series_name": ["Discworld"], "series_position": ["1-7"]}
        )
    assert candidate.volume_number is None
    assert any("span" in record.message.lower() for record in caplog.records)


# ── Series and volume from Hardcover (plan 93, 7.2) ──────────────────────────

#: The GraphQL selection has to ask for the series or the mapper never sees one,
#: and the name is one level down: a ``book_series`` row carries ``position`` and
#: the ``series`` it points at, and only that ``series`` carries ``name``. Asking
#: for a ``name`` on the row itself is a schema error, which makes Hardcover
#: answer the whole request with ``errors`` and return nothing at all.
def test_hardcover_query_selects_the_series_name_and_position() -> None:
    selection = " ".join(bi.HARDCOVER_BOOK_MAPPINGS_QUERY.split())
    assert "book_series {" in selection
    assert re.search(r"book_series \{ [^}]*series \{ name \}[^}]*position[^}]*\}", selection)


#: Entry shapes the two sources have been seen to hand over. ``_first_series_name``
#: is shared, because Open Library reports ``series_name`` as a list of bare
#: strings while Hardcover reports ``book_series`` rows, so the one reader has to
#: answer both without ever indexing into a string.
@pytest.mark.parametrize(
    ("value", "expected"),
    [
        # Hardcover's real row: the name sits inside the ``series`` the row points at.
        ([{"position": 8.0, "series": {"name": "Discworld"}}], "Discworld"),
        # A row that names itself, the flatter shape the plan allows for.
        ([{"name": "Discworld", "position": 8}], "Discworld"),
        # Open Library reports the name directly.
        (["Harry Potter"], "Harry Potter"),
        # Several names: entry 0 wins, the rest are logged by the mapper (D10).
        (["A", "B"], "A"),
        ([{"name": "A"}, {"name": "B"}], "A"),
        # Surrounding spaces go, the way every other path that stores a series
        # trims it, so one series cannot become two by accident.
        (["  Discworld  "], "Discworld"),
        # Nothing usable, in all the ways a payload can be unusable.
        (None, None),
        ([], None),
        ("Discworld", None),
        ([None], None),
        ([1], None),
        (["   "], None),
        ([{"position": 1}], None),
        ([{"name": None}], None),
        ([{"name": 7}], None),
        ([{"series": None}], None),
        ([{"series": "Discworld"}], None),
        ([{"series": {}}], None),
        # A name longer than the 255 characters the column holds cannot be built
        # into a candidate at all: SQLModel validates on construction, so handing
        # it on would raise inside the mapper and cost the whole source its
        # results. Refusing it costs one book its series.
        (["A" * 255], "A" * 255),
        (["A" * 256], None),
    ],
)
def test_first_series_name_reads_every_entry(value: object, expected: str | None) -> None:
    assert bi._first_series_name(value) == expected


def test_first_series_name_keeps_strict_entry_zero_by_design() -> None:
    """An empty entry 0 costs the name even when a later entry holds one.

    This is the intended behaviour, not a bug to fix, and it is the cost of a
    deliberate ruling. ``series_name`` and ``series_position`` arrive as two
    independent lists, so the only pairing that can be trusted is entry 0 of each.
    Picking the first *usable* entry of each list independently can join one
    volume's name to another volume's position, and a book in the wrong series is
    a worse outcome than a book with no series. ``["", "Discworld"]`` therefore
    stores no name, and the discarded entries are logged.
    """
    assert bi._first_series_name(["", "Discworld"]) is None
    assert bi._first_series_position(["", "3"]) is None


#: The same for the position of a Hardcover row, whose values are numbers rather
#: than the free text Open Library reports.
@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ([{"position": 8.0, "series": {"name": "S"}}], 8),
        ([{"position": 8, "series": {"name": "S"}}], 8),
        ([{"position": "3", "series": {"name": "S"}}], 3),
        ([{"position": "no. 12"}], 12),
        ([{"position": 0}], 0),
        ([{"position": -1}], None),
        ([{"position": 0.5}], None),
        ([{"position": 2.5}], None),
        ([{"position": "1-7"}], None),
        ([{"position": True}], None),
        ([{"position": None}], None),
        ([{}], None),
        (["1"], None),
        ([None], None),
        ([], None),
        (None, None),
        ("3", None),
    ],
)
def test_first_hardcover_series_position_reads_entry_zero(value: object, expected: int | None) -> None:
    assert bi._first_hardcover_series_position(value) == expected


@pytest.mark.parametrize(
    ("position", "expected"),
    [
        (1, 1),
        (8.0, 8),
        ("3", 3),
        ("no. 12", 12),
        (0, 0),
        (True, None),
        (False, None),
        (None, None),
        (-1, None),
        (-0.5, None),
        (0.5, None),
        (2.5, None),
        ("1-7", None),
        ("Vol. I", None),
        (["1"], None),
        ({"position": 1}, None),
        (1234567890, None),
        # The cap is a numeric bound, not a string length: Python 3.14 refuses to
        # turn an int with more than 4300 digits into a string at all, so a length
        # check would raise on the very value the guard exists to refuse. These
        # carry an explicit id because pytest would otherwise stringify them.
        pytest.param(10**10, None, id="ten billion is past the cap"),
        pytest.param(10**5000, None, id="five thousand digit int"),
        pytest.param(-(10**5000), None, id="negative five thousand digit int"),
        (1e30, None),
        # The float specials the helper's "never raises" promise covers. nan and
        # the infinities fail the whole-number test rather than the range test;
        # negative zero is zero, and zero is a volume (D8), so it is kept.
        (float("inf"), None),
        pytest.param(float("-inf"), None, id="negative infinity"),
        (float("nan"), None),
        pytest.param(-0.0, 0, id="negative zero is zero and zero is a volume"),
        (123456789, 123456789),
        (123456789.0, 123456789),
    ],
)
def test_hardcover_position_is_also_total(position: object, expected: int | None) -> None:
    """A surprise in a Hardcover position costs the volume, never the source."""
    assert bi._hardcover_series_position(position) == expected


def test_map_hardcover_carries_the_series_and_volume() -> None:
    edition = {
        "title": "Mort",
        "book": {
            "book_series": [{"position": 8.0, "series": {"name": "Discworld"}}],
        },
    }
    candidate = bi.map_hardcover(edition)
    assert candidate is not None
    assert candidate.series == "Discworld"
    assert candidate.volume_number == 8


def test_map_hardcover_without_a_series_block_still_maps() -> None:
    """An edition that reports no book block maps with both fields unset."""
    candidate = bi.map_hardcover({"title": "Book"})
    assert candidate is not None
    assert candidate.series is None
    assert candidate.volume_number is None


#: The series rows one Hardcover book carries, in the shape its API reports them:
#: the name sits one level down, inside the ``series`` each row points at.
_DISCWORLD_ROWS: list[dict] = [{"position": 8, "series": {"name": "Discworld"}}]


@pytest.mark.parametrize(
    ("book_node", "expected"),
    [
        # An explicit "book": null keeps the key, so a ``.get("book", {})`` default
        # does not apply and the value is None: the shape this helper exists for.
        (None, None),
        ("Discworld", None),
        ([{"position": 1}], None),
        ({}, None),
        ({"book_series": None}, None),
        # A key spelled almost right is not the key, and a node whose rows hang off
        # some other key has no series here. This row is what the previous revision
        # of the positive case could not see: its input and its expectation were the
        # same literal, so it passed for any implementation that handed the value
        # back untouched, including one reading the wrong key off a dict.
        ({"bookSeries": _DISCWORLD_ROWS}, None),
        # The one row that expects a value. The node carries sibling keys, so an
        # implementation returning what it was handed fails this row rather than
        # passing it: what it was handed is the node, and the node is not the rows.
        ({"id": "OL3418893M", "title": "Mort", "book_series": _DISCWORLD_ROWS}, _DISCWORLD_ROWS),
    ],
)
def test_hardcover_series_rows_reads_a_book_node_without_raising(
    book_node: object, expected: object
) -> None:
    """The series read this feature added is total for any book node.

    Two things are pinned here, and they are different. Nothing may raise, whatever
    the node holds, because a null book node has to cost a candidate its series and
    nothing more: ``map_hardcover`` runs bare in its loop and ``_search_hardcover``
    turns any exception into an empty result, so one odd edition would otherwise
    discard the whole Hardcover search. And the rows do arrive when they are there,
    under that key and not a near miss, which is the half an all-``None`` table
    cannot show.

    Scope note: the taggings and description reads in ``map_hardcover`` have the
    same shape and run before this one. They are tracked as a separate follow-up,
    and the next test pins what that leaves broken, so this passing test is not
    evidence that the null path is finished work.
    """
    assert bi._hardcover_series_rows(book_node) == expected


def test_map_hardcover_still_crashes_on_the_taggings_read_for_a_null_book() -> None:
    """The tracked follow-up, pinned so its blast radius stays visible.

    A null book node still raises, and the raise is the pre-existing taggings
    read, which runs first. That line and the description read next to it are the
    two line fix this round deliberately left out of the feature commit; the
    series read above no longer needs it. When those lines are hardened, this test
    is the one to delete, and the candidate it mentions should then map with both
    series fields unset.
    """
    source_lines, start_line = inspect.getsourcelines(bi.map_hardcover)
    taggings_offset = next(
        index
        for index, line in enumerate(source_lines)
        if line.strip().startswith("taggings = edition.get(")
    )
    _TAGGINGS_READ_LINE = start_line + taggings_offset

    with pytest.raises(AttributeError) as exc_info:
        bi.map_hardcover({"title": "Stone", "book": None, "publishers": [], "editions": []})
    frames = traceback.extract_tb(exc_info.value.__traceback__)
    assert frames[-1].lineno == _TAGGINGS_READ_LINE, (
        "the null book crash moved off the taggings read; harden that read and "
        "the description read next to it, then delete this test"
    )


def test_map_hardcover_reads_series_rows_through_the_total_helper() -> None:
    """The series line goes through the total helper, not the unsafe inline shape.

    The null book path cannot be observed through ``map_hardcover`` at all, because
    the taggings read in the test above raises first. So the line this plan added is
    pinned by its shape: the ``book_series`` key is read through
    ``_hardcover_series_rows``, and the two unsafe ``edition.get("book", {})`` reads
    that remain are exactly the tracked pair, with nothing this plan added among
    them.
    """
    source = inspect.getsource(bi.map_hardcover)
    helper_calls = [line.strip() for line in source.splitlines() if "_hardcover_series_rows(" in line]
    assert len(helper_calls) == 1, helper_calls
    assert '.get("book_series")' not in source, (
        "the inline book_series read is back, and it is the shape that turns an "
        "explicit null book node into an AttributeError that costs the whole search"
    )
    unsafe_read_targets = sorted(
        line.strip().split("=")[0].strip()
        for line in source.splitlines()
        if 'edition.get("book", {}).get' in line
    )
    assert unsafe_read_targets == ["blurb", "taggings"], unsafe_read_targets


def test_map_hardcover_ignores_a_series_on_the_edition_level() -> None:
    """The series hangs off the book, so a stray key beside it is not read."""
    candidate = bi.map_hardcover({"title": "Book", "book_series": [{"name": "Nope"}]})
    assert candidate is not None
    assert candidate.series is None


def test_map_hardcover_logs_the_discarded_series_names(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level("DEBUG", logger="app.services.book_import"):
        candidate = bi.map_hardcover(
            {
                "title": "Omnibus",
                "isbn_13": "9781234567897",
                "book": {
                    "book_series": [
                        {"name": "A", "position": 1},
                        {"name": "B", "position": 1},
                    ]
                },
            }
        )
    assert candidate is not None
    assert candidate.series == "A"
    assert any(
        "Discarded extra series names" in record.message for record in caplog.records
    )


# ── Per-source request timeouts ────────────────────────────────────────────────

#: The timeout of the client these tests inject into the source search functions.
#: The cases below that expect this value therefore prove one thing only: a source
#: adds no ``timeout=`` of its own on top of the client it was handed. They cannot
#: see the budget the production code asks httpx for, because that budget is not
#: what they inject. That budget is pinned by
#: ``test_the_production_clients_ask_httpx_for_ten_seconds`` and by
#: ``test_the_import_router_clients_ask_httpx_for_ten_seconds``.
INJECTED_CLIENT_TIMEOUT_SECONDS: float = 10.0

# Retuning an import search budget: the production value is written at four sites that
# must move together, backend/app/services/book_import.py:325 and :478 plus
# backend/app/routers/import_.py:52 and :82, and the two pin tests named above. There
# is no config setting for it. The constant just above is a test control value, not the
# production budget.

#: Registry stage (plus ``google_books``, the fallback that is not in
#: ``_build_sources``) mapped to the search function behind it. The two differ in
#: name for the Library of Congress, whose stage is ``library_of_congress`` while its
#: function is ``_search_loc``, so the mapping is spelled out rather than derived.
SOURCE_SEARCH_FUNCTIONS: dict[str, str] = {
    "open_library": "_search_open_library",
    "bnf": "_search_bnf",
    "inventaire": "_search_inventaire",
    "library_of_congress": "_search_loc",
    "dnb": "_search_dnb",
}

#: One row per import source: the stage as ``_build_sources`` names it, the search
#: type to send, and the effective timeout that source's request must carry. The two
#: credentialed sources (Google Books, Hardcover) are reached with a dummy credential
#: because neither searches without one.
TIMEOUT_CASES: tuple[tuple[str, str, float], ...] = (
    ("open_library", "title", INJECTED_CLIENT_TIMEOUT_SECONDS),
    ("bnf", "title", 15.0),
    ("inventaire", "isbn", INJECTED_CLIENT_TIMEOUT_SECONDS),
    ("library_of_congress", "title", 5.0),
    ("dnb", "title", INJECTED_CLIENT_TIMEOUT_SECONDS),
    ("hardcover", "title", INJECTED_CLIENT_TIMEOUT_SECONDS),
    ("google_books", "title", INJECTED_CLIENT_TIMEOUT_SECONDS),
)


def _timeout_recorder() -> tuple[list[dict], httpx.MockTransport]:
    """Capture the effective timeout of each request, answering with empty results.

    httpx writes the timeout it will really use into ``request.extensions``, so what
    is recorded here distinguishes a per-request override from the injected client
    default. Every answer is empty, which keeps the reach of the cases narrow on
    purpose: a Google Books result list with volumes would go on to probe cover image
    sizes, and that second family of requests is not what is being checked here.
    """
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append({"url": str(request.url), "timeout": dict(request.extensions.get("timeout") or {})})
        host = request.url.host or ""
        if "openlibrary" in host or "googleapis" in host:
            # One body serves both JSON sources.
            return httpx.Response(200, json={"docs": [], "items": [], "totalItems": 0})
        if "inventaire" in host:
            return httpx.Response(200, json={})
        if "hardcover" in host:
            # A GraphQL search with no hits: one request, no book_mappings follow-up.
            return httpx.Response(
                200, json={"data": {"search": {"results": {"found": 0, "hits": []}}}}
            )
        return httpx.Response(200, text="<searchRetrieveResponse/>")

    return seen, httpx.MockTransport(handler)


@pytest.mark.parametrize("search_type", ["title", "isbn"])
@pytest.mark.anyio
async def test_search_bnf_uses_its_own_timeout(search_type: str) -> None:
    """BnF needs more than the injected budget, or French results are dropped."""
    seen, transport = _timeout_recorder()

    async with httpx.AsyncClient(
        transport=transport, timeout=INJECTED_CLIENT_TIMEOUT_SECONDS
    ) as client:
        await bi._search_bnf(
            "9782070612508" if search_type == "isbn" else "L'heure du Sud",
            search_type,
            client,
        )

    assert len(seen) == 1, "exactly one BnF request should be issued"
    assert seen[0]["url"].startswith(bi.BNF_SRU_URL)
    # The mutation this catches is the ``timeout=_BNF_TIMEOUT_SECONDS`` kwarg being
    # deleted from the BnF request: the effective timeout then falls back to the
    # client's, and this assertion sees it. Checking the constant as well would detect
    # nothing extra, since a deleted kwarg leaves the constant untouched at 15.0.
    assert seen[0]["timeout"] == {key: 15.0 for key in ("connect", "read", "write", "pool")}


@pytest.mark.parametrize(("stage", "search_type", "expected_seconds"), list(TIMEOUT_CASES))
@pytest.mark.anyio
async def test_only_bnf_and_loc_override_the_injected_client_timeout(
    stage: str, search_type: str, expected_seconds: float
) -> None:
    """The two sources with a stated reason to differ are the only two that do.

    What a case proves is that the source issues its search request with no
    ``timeout=`` of its own, so it carries the injected client's default. Only the
    search request of each source is covered: the answers here are empty, so a
    follow-up request family such as the Google Books cover probe never fires.
    """
    seen, transport = _timeout_recorder()
    query = "9782070612508" if search_type == "isbn" else "Dune"

    async with httpx.AsyncClient(
        transport=transport, timeout=INJECTED_CLIENT_TIMEOUT_SECONDS
    ) as client:
        if stage == "google_books":
            await bi._search_google_books(query, search_type, "dummy-key", client)
        elif stage == "hardcover":
            await bi._search_hardcover(query, search_type, "dummy-token", client)
        else:
            await getattr(bi, SOURCE_SEARCH_FUNCTIONS[stage])(query, search_type, client)

    assert len(seen) == 1, f"{stage} should issue exactly one request"
    assert seen[0]["timeout"] == {
        key: expected_seconds for key in ("connect", "read", "write", "pool")
    }


def test_the_timeout_cases_cover_every_import_source() -> None:
    """A new import source must join ``TIMEOUT_CASES`` rather than escape this guard."""
    covered = {stage for stage, _, _ in TIMEOUT_CASES}
    registered = {spec.stage for spec in bi._build_sources("dummy-token")}
    assert covered == registered | {"google_books"}


#: The kwargs every production shared-client site passes today, exactly ``timeout``
#: and ``headers``: backend/app/services/book_import.py:325 and :478, and
#: backend/app/routers/import_.py:52 and :82. The assertion below enforces that shape
#: because a client built with extra machinery (``event_hooks``, ``transport``,
#: ``mounts``, ``limits``, ``proxy``) is no longer the plain shared client whose budget
#: this test is about, and a budget routed through one of those knobs, an event hook
#: rewriting the read leg for instance, is invisible to an assertion on the timeout
#: kwarg alone.
SHARED_CLIENT_KWARG_NAMES: set[str] = {"timeout", "headers"}

#: The four legs an httpx timeout resolves to, compared individually.
TIMEOUT_LEG_NAMES: tuple[str, ...] = ("connect", "read", "write", "pool")


def _client_construction_recorder() -> tuple[list[dict], type[httpx.AsyncClient]]:
    """Record the position args and kwargs of every client built while installed."""
    constructions: list[dict] = []

    class _RecordingClient(httpx.AsyncClient):
        def __init__(self, *args, **kwargs) -> None:
            constructions.append({"args": args, "kwargs": dict(kwargs)})
            super().__init__(*args, **kwargs)

    return constructions, _RecordingClient


def _assert_one_plain_ten_second_client(constructions: list[dict], label: str) -> None:
    """Assert the clients recorded since the last mark are one plain 10 second build.

    ``label`` names the call those constructions are attributed to, so a client built
    somewhere else cannot stand in for the one this step was about. The timeout is read
    through ``httpx.Timeout(...).as_dict()`` on purpose: the semantically identical
    ``httpx.Timeout(10.0)`` then passes, while a timeout whose legs differ does not. Per
    leg budgets are a different policy from one shared budget, so changing to one has to
    fail here and be decided on rather than slip through.
    """
    assert len(constructions) == 1, (
        f"{label} should build exactly one client, saw {len(constructions)}"
    )
    (construction,) = constructions
    assert construction["args"] == ()
    assert set(construction["kwargs"]) == SHARED_CLIENT_KWARG_NAMES
    legs = httpx.Timeout(construction["kwargs"]["timeout"]).as_dict()
    assert legs == {name: 10.0 for name in TIMEOUT_LEG_NAMES}


@pytest.mark.anyio
async def test_the_production_clients_ask_httpx_for_ten_seconds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pin the shared budget ``search`` and ``search_with_progress`` hand httpx.

    Expecting the value from a constant the code also reads would be a tautology: the
    mutation of turning every shared ``timeout=10.0`` into ``timeout=99.0`` would stay
    green. Each call is therefore driven on its own and its own construction asserted,
    and the construction is checked as a shape (args, kwargs names, every timeout leg)
    rather than as one float.
    """
    constructions, recorder = _client_construction_recorder()
    monkeypatch.setattr(httpx, "AsyncClient", recorder)
    for name in (
        "_search_open_library",
        "_search_bnf",
        "_search_inventaire",
        "_search_loc",
        "_search_dnb",
        "_search_hardcover",
        "_search_google_books",
    ):
        monkeypatch.setattr(bi, name, AsyncMock(return_value=[]))

    await bi.search("Dune", "title", api_key="")
    _assert_one_plain_ten_second_client(constructions[0:1], "search()")
    after_search = len(constructions)

    async for _ in bi.search_with_progress("Dune", "title", api_key=""):
        pass
    _assert_one_plain_ten_second_client(constructions[after_search:], "search_with_progress()")

    # Attribution above says each call got its own client; this says nothing else built
    # one behind their backs.
    assert len(constructions) == 2, "only the two driven calls should build a client"


@pytest.mark.anyio
async def test_the_import_router_clients_ask_httpx_for_ten_seconds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The two import endpoints build a client of their own, so pin those too.

    The endpoint functions are called directly with a stand-in user, which keeps the
    auth dependency and the database out of the way: neither endpoint's client is built
    through HTTP or session scaffolding, only around the search call. The stream
    endpoint builds its client inside its generator, so its construction is only
    recorded once the response body is consumed.
    """
    from app.routers import import_ as import_router

    constructions, recorder = _client_construction_recorder()
    monkeypatch.setattr(httpx, "AsyncClient", recorder)
    monkeypatch.setattr(bi, "search", AsyncMock(return_value=[]))

    async def _no_progress_events(*_args, **_kwargs):
        return
        yield  # pragma: no cover - makes this an (empty) async generator

    monkeypatch.setattr(bi, "search_with_progress", _no_progress_events)

    user = MagicMock()
    await import_router.search_books("Dune", "title", user)
    _assert_one_plain_ten_second_client(constructions[0:1], "search_books()")
    after_search = len(constructions)

    response = await import_router.search_books_stream("Dune", "title", "auto", user)
    async for _ in response.body_iterator:
        pass
    _assert_one_plain_ten_second_client(
        constructions[after_search:], "search_books_stream() event generator"
    )

    assert len(constructions) == 2, "only the two endpoints should build a client"
