"""
Tests for the book import service and import API endpoints.

HTTP calls are intercepted with monkeypatch — no real network requests are made.
All test functions are modular (no classes).
"""

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
import httpx
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from pytest import MonkeyPatch
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.models import SERIES_MAX_LENGTH
from app.routers import import_ as import_router
from app.schemas import BookImportCandidate
from app.services import book_import
from app.services import cover_import
from app.services.cover_import import MAX_REDIRECT_HOPS


@pytest.fixture(autouse=True)
def _only_legacy_sources(monkeypatch: MonkeyPatch) -> None:
    """Run this module's tests with only Open Library, Hardcover and Google Books active.

    The tests here predate the BnF / Inventaire / Library of Congress / DNB providers and
    assert on exact result counts from the original two parallel sources. Disabling
    the newer keyless providers keeps those expectations valid and keeps the suite
    free of real network calls. Their own behaviour is covered in test_book_import.py.
    """
    monkeypatch.setattr(settings, "bnf_import_search_enabled", False)
    monkeypatch.setattr(settings, "inventaire_import_search_enabled", False)
    monkeypatch.setattr(settings, "library_of_congress_import_search_enabled", False)
    monkeypatch.setattr(settings, "dnb_import_search_enabled", False)
    # Hardcover and Google Books ship disabled; these tests still exercise them.
    monkeypatch.setattr(settings, "hardcover_import_search_enabled", True)
    monkeypatch.setattr(settings, "google_books_import_search_enabled", True)


# ── Fake response data ─────────────────────────────────────────────────────────

OPEN_LIBRARY_DUNE_DOC = {
    "title": "Dune",
    "author_name": ["Frank Herbert"],
    "isbn": ["9780441013593", "0441013597"],
    "language": ["eng"],
    "publisher": ["Ace Books", "Chilton Books"],
    "first_publish_year": 1965,
    "number_of_pages_median": 412,
    "subject": ["Science Fiction", "Ecology", "Fantasy"],
    "cover_i": 11481354,
}

GOOGLE_BOOKS_FOUNDATION_ITEM = {
    "volumeInfo": {
        "title": "Foundation",
        "authors": ["Isaac Asimov"],
        "industryIdentifiers": [
            {"type": "ISBN_13", "identifier": "9780553293357"},
            {"type": "ISBN_10", "identifier": "0553293354"},
        ],
        "publisher": "Bantam Books",
        "publishedDate": "1991",
        "language": "en",
        "pageCount": 255,
        "categories": ["Science Fiction"],
        "imageLinks": {"thumbnail": "http://books.google.com/thumbnail.jpg"},
    }
}


# ── map_open_library unit tests ────────────────────────────────────────────────

def test_map_open_library_fields() -> None:
    result = book_import.map_open_library(OPEN_LIBRARY_DUNE_DOC)
    assert result.title == "Dune"
    assert result.author == "Frank Herbert"
    assert result.isbn == "9780441013593"  # ISBN-13 preferred
    assert result.published_year == 1965
    assert result.page_count == 412
    assert result.language == "EN"
    assert result.publisher == "Ace Books"
    assert result.tags is not None
    assert "Science Fiction" in result.tags
    assert result.cover_url == "https://covers.openlibrary.org/b/id/11481354-L.jpg"
    assert result.source == "open_library"


def test_map_open_library_missing_optional_fields() -> None:
    minimal = {"title": "Minimal Book"}
    result = book_import.map_open_library(minimal)
    assert result.title == "Minimal Book"
    assert result.author is None
    assert result.isbn is None
    assert result.cover_url is None
    assert result.language is None
    assert result.publisher is None
    assert result.tags is None
    assert result.source == "open_library"


def test_map_open_library_tags_capped_at_three() -> None:
    doc = {"title": "X", "subject": ["A", "B", "C", "D", "E"]}
    result = book_import.map_open_library(doc)
    assert result.tags == "A, B, C"


# ── map_google_books unit tests ───────────────────────────────────────────────

def test_map_google_books_fields() -> None:
    result = book_import.map_google_books(GOOGLE_BOOKS_FOUNDATION_ITEM)
    assert result.title == "Foundation"
    assert result.author == "Isaac Asimov"
    assert result.isbn == "9780553293357"  # ISBN-13 preferred
    assert result.publisher == "Bantam Books"
    assert result.published_year == 1991
    assert result.page_count == 255
    assert result.language == "EN"
    assert result.tags == "Science Fiction"
    assert result.cover_url == "https://books.google.com/thumbnail.jpg"  # https upgraded
    assert result.source == "google_books"


def test_map_google_books_missing_optional_fields() -> None:
    minimal = {"volumeInfo": {"title": "Minimal"}}
    result = book_import.map_google_books(minimal)
    assert result.title == "Minimal"
    assert result.author is None
    assert result.isbn is None
    assert result.cover_url is None
    assert result.language is None
    assert result.published_year is None
    assert result.source == "google_books"


def test_normalize_language_code_converts_iso_639_2_to_iso_639_1() -> None:
    assert book_import._normalize_language_code("eng") == "EN"
    assert book_import._normalize_language_code("fra") == "FR"


def test_normalize_language_code_keeps_iso_639_1_uppercase() -> None:
    assert book_import._normalize_language_code("en") == "EN"
    assert book_import._normalize_language_code(" De ") == "DE"


def test_normalize_language_code_rejects_invalid_values() -> None:
    assert book_import._normalize_language_code(None) is None
    assert book_import._normalize_language_code("") is None
    assert book_import._normalize_language_code("123") is None
    assert book_import._normalize_language_code("english") is None
    assert book_import._normalize_language_code("zzz") is None


def test_map_google_books_prefers_isbn13_over_isbn10() -> None:
    item = {
        "volumeInfo": {
            "title": "T",
            "industryIdentifiers": [
                {"type": "ISBN_10", "identifier": "0553293354"},
                {"type": "ISBN_13", "identifier": "9780553293357"},
            ],
        }
    }
    result = book_import.map_google_books(item)
    assert result.isbn == "9780553293357"


def test_map_google_books_published_year_partial_date() -> None:
    item = {"volumeInfo": {"title": "T", "publishedDate": "1991-06"}}
    result = book_import.map_google_books(item)
    assert result.published_year == 1991


# ── search() integration tests using monkeypatch ──────────────────────────────

@pytest.fixture()
def fake_ol_result() -> list[BookImportCandidate]:
    return [book_import.map_open_library(OPEN_LIBRARY_DUNE_DOC)]


@pytest.fixture()
def fake_gb_result() -> list[BookImportCandidate]:
    return [book_import.map_google_books(GOOGLE_BOOKS_FOUNDATION_ITEM)]


@pytest.mark.anyio
async def test_search_returns_open_library_results(monkeypatch: MonkeyPatch, fake_ol_result: list[BookImportCandidate]) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return fake_ol_result

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)

    results = await book_import.search("dune", "title")
    assert len(results) == 1
    assert results[0].title == "Dune"
    assert results[0].source == "open_library"


@pytest.mark.anyio
async def test_search_falls_back_to_google_books_when_ol_empty(monkeypatch: MonkeyPatch, fake_gb_result: list[BookImportCandidate]) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return []

    async def fake_gb(query: str, search_type: str, api_key: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return fake_gb_result

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)
    monkeypatch.setattr(book_import, "_search_google_books", fake_gb)

    # api_key must be non-empty — the real API requires a key and the guard
    # skips the fallback when none is configured.
    results = await book_import.search("foundation", "title", api_key="test-key")
    assert len(results) == 1
    assert results[0].source == "google_books"


@pytest.mark.anyio
async def test_search_returns_empty_when_both_fail(monkeypatch: MonkeyPatch) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return []

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)

    results = await book_import.search("unknownxyz", "title")
    assert results == []


# ── map_hardcover unit tests ──────────────────────────────────────────────────

HARDCOVER_EDITION = {
    "title": "Dune",
    "subtitle": None,
    "isbn_13": "9780441013593",
    "pages": 412,
    "release_date": "1965-08-01",
    "image": {"url": "https://assets.hardcover.app/editions/123/cover.jpg"},
    "publisher": {"name": "Ace Books"},
    "language": {"code2": "en"},
    "book": {
        "description": "A science fiction novel.",
        "taggings": [
            {"tag": {"tag": "Science Fiction"}},
            {"tag": {"tag": "Ecology"}},
        ],
    },
    "contributions": [
        {"author": {"name": "Frank Herbert"}},
    ],
}


def test_map_hardcover_fields() -> None:
    result = book_import.map_hardcover(HARDCOVER_EDITION)
    assert result is not None
    assert result.title == "Dune"
    assert result.author == "Frank Herbert"
    assert result.isbn == "9780441013593"
    assert result.published_year == 1965
    assert result.page_count == 412
    assert result.language == "EN"
    assert result.publisher == "Ace Books"
    assert result.tags == "Science Fiction, Ecology"
    assert result.cover_url == "https://assets.hardcover.app/editions/123/cover.jpg"
    assert result.blurb == "A science fiction novel."
    assert result.source == "hardcover"


def test_map_hardcover_missing_title() -> None:
    result = book_import.map_hardcover({"title": ""})
    assert result is None


def test_map_hardcover_missing_optional() -> None:
    minimal = {"title": "Minimal"}
    result = book_import.map_hardcover(minimal)
    assert result is not None
    assert result.title == "Minimal"
    assert result.author is None
    assert result.isbn is None
    assert result.cover_url is None
    assert result.publisher is None
    assert result.published_year is None
    assert result.page_count is None
    assert result.language is None
    assert result.tags is None
    assert result.blurb is None


def test_map_hardcover_tags_capped() -> None:
    edition = {"title": "X", "book": {"taggings": [
        {"tag": {"tag": "A"}}, {"tag": {"tag": "B"}},
        {"tag": {"tag": "C"}}, {"tag": {"tag": "D"}},
    ]}}
    result = book_import.map_hardcover(edition)
    assert result is not None
    assert result.tags == "A, B, C"


def test_map_hardcover_language_uppercased() -> None:
    edition = {"title": "X", "language": {"code2": "de"}}
    result = book_import.map_hardcover(edition)
    assert result is not None
    assert result.language == "DE"


# ── _merge_results unit tests ─────────────────────────────────────────────────

def _make_candidate(
    title: str,
    isbn: str | None = None,
    pages: int | None = None,
    lang: str | None = None,
    source: str = "open_library",
) -> BookImportCandidate:
    """Create a BookImportCandidate with default values for reuse in merge tests."""
    return BookImportCandidate(
        title=title,
        author="Author",
        isbn=isbn,
        page_count=pages,
        language=lang,
        source=source,
    )


def test_merge_results_preserves_all_candidates() -> None:
    a = _make_candidate("Dune", "9780441013593", 412, "EN")
    b = _make_candidate("Dune", "9780441013593", 412, "EN", source="hardcover")
    result = book_import._merge_results([a], [b])
    assert len(result) == 2
    assert result[0] is a
    assert result[1] is b


def test_merge_results_preserves_order() -> None:
    ol = _make_candidate("OL Book", "9781111111111", 200, "EN")
    hc = _make_candidate("HC Book", "9782222222222", 300, "DE", source="hardcover")
    gb = _make_candidate("GB Book", "9783333333333", 250, "FR", source="google_books")
    result = book_import._merge_results([ol], [hc, gb])
    assert len(result) == 3
    assert result[0].title == "OL Book"
    assert result[1].title == "HC Book"
    assert result[2].title == "GB Book"


# ── _hardcover_dedup_key tests ───────────────────────────────────────────────

def test_hardcover_dedup_key() -> None:
    edition = {"isbn_13": "9780441013593", "pages": 412, "language": {"code2": "en"}}
    key = book_import._hardcover_dedup_key(edition)
    assert key == ("9780441013593", 412, "en")


def test_hardcover_dedup_key_no_isbn() -> None:
    key = book_import._hardcover_dedup_key({"pages": 412})
    assert key is None


# ── search() with hardcover ──────────────────────────────────────────────────

@pytest.mark.anyio
async def test_search_runs_hardcover_in_parallel(monkeypatch: MonkeyPatch) -> None:
    ol_called = False
    hc_called = False

    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        nonlocal ol_called
        ol_called = True
        return [book_import.map_open_library(OPEN_LIBRARY_DUNE_DOC)]

    async def fake_hc(query: str, search_type: str, api_token: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        nonlocal hc_called
        hc_called = True
        return []

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)
    monkeypatch.setattr(book_import, "_search_hardcover", fake_hc)

    results = await book_import.search("dune", "title", hardcover_api_token="test-token")
    assert ol_called
    assert hc_called
    assert len(results) == 1


@pytest.mark.anyio
async def test_search_merges_ol_and_hc_results(monkeypatch: MonkeyPatch) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return [_make_candidate("OL Book", "9781111111111", 200, "EN")]

    async def fake_hc(query: str, search_type: str, api_token: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return [_make_candidate("HC Book", "9782222222222", 300, "DE")]

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)
    monkeypatch.setattr(book_import, "_search_hardcover", fake_hc)

    results = await book_import.search("test", "title", hardcover_api_token="token")
    assert len(results) == 2
    assert results[0].title == "OL Book"
    assert results[1].title == "HC Book"


@pytest.mark.anyio
async def test_search_hardcover_skipped_without_token(monkeypatch: MonkeyPatch) -> None:
    hc_called = False

    async def fake_hc(query: str, search_type: str, api_token: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:  # pragma: no cover
        nonlocal hc_called
        hc_called = True
        return []

    monkeypatch.setattr(book_import, "_search_hardcover", fake_hc)

    await book_import.search("dune", "title")
    assert not hc_called


# ── search_with_progress() with hardcover ────────────────────────────────────

@pytest.mark.anyio
async def test_search_with_progress_runs_hc_in_parallel(monkeypatch: MonkeyPatch, fake_ol_result: list[BookImportCandidate]) -> None:
    hc_called = False

    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return fake_ol_result

    async def fake_hc(query: str, search_type: str, api_token: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        nonlocal hc_called
        hc_called = True
        return []

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)
    monkeypatch.setattr(book_import, "_search_hardcover", fake_hc)

    events = []
    async for event in book_import.search_with_progress("dune", "title", hardcover_api_token="token"):
        events.append(event)

    stages = [(e["stage"], e.get("status")) for e in events if e["stage"] != "complete"]
    assert ("open_library", "done") in stages
    assert ("hardcover", "done") in stages
    assert hc_called


@pytest.mark.anyio
async def test_search_with_progress_hc_skipped_no_token(monkeypatch: MonkeyPatch, fake_ol_result: list[BookImportCandidate]) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return fake_ol_result

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)

    events = []
    async for event in book_import.search_with_progress("dune", "title"):
        events.append(event)

    stages = [(e["stage"], e.get("status")) for e in events if e["stage"] != "complete"]
    assert ("hardcover", "skipped") in stages


@pytest.mark.anyio
async def test_search_with_progress_hc_error_graceful(monkeypatch: MonkeyPatch) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return []

    async def fake_hc(query: str, search_type: str, api_token: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        raise RuntimeError("API down")

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)
    monkeypatch.setattr(book_import, "_search_hardcover", fake_hc)

    events = []
    async for event in book_import.search_with_progress("test", "title", hardcover_api_token="token"):
        events.append(event)

    stages_by_stage = {e["stage"]: e for e in events if "stage" in e and e["stage"] != "complete"}
    assert stages_by_stage["hardcover"]["status"] == "error"


# ── _search_hardcover ISBN path tests ──────────────────────────────────────

@pytest.mark.anyio
async def test_search_hardcover_isbn_path(monkeypatch: MonkeyPatch) -> None:
    called_with: dict[str, list[str]] = {}

    async def fake_hc_fetch(isbns: list[str], token: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        called_with["isbns"] = isbns
        return [BookImportCandidate(title="Dune", isbn="9780441013593", source="hardcover")]

    monkeypatch.setattr(book_import, "_hardcover_fetch_books", fake_hc_fetch)

    async with httpx.AsyncClient() as client:
        results = await book_import._search_hardcover("9780441013593", "isbn", "token", client)

    assert called_with.get("isbns") == ["9780441013593"]
    assert len(results) == 1
    assert results[0].isbn == "9780441013593"


@pytest.mark.anyio
async def test_search_hardcover_isbn_invalid(monkeypatch: MonkeyPatch) -> None:
    called = False

    async def fake_hc_fetch(isbns: list[str], token: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:  # pragma: no cover
        nonlocal called
        called = True
        return []

    monkeypatch.setattr(book_import, "_hardcover_fetch_books", fake_hc_fetch)

    async with httpx.AsyncClient() as client:
        results = await book_import._search_hardcover("not-an-isbn", "isbn", "token", client)

    assert results == []
    assert not called


@pytest.mark.anyio
async def test_search_hardcover_isbn_not_found(monkeypatch: MonkeyPatch) -> None:
    async def fake_hc_fetch(isbns: list[str], token: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return []

    monkeypatch.setattr(book_import, "_hardcover_fetch_books", fake_hc_fetch)

    async with httpx.AsyncClient() as client:
        results = await book_import._search_hardcover("9780000000000", "isbn", "token", client)

    assert results == []


# ── search() with hardcover exception handling ──────────────────────────────

@pytest.mark.anyio
async def test_search_hardcover_exception_ol_still_works(monkeypatch: MonkeyPatch, fake_ol_result: list[BookImportCandidate]) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return fake_ol_result

    async def fake_hc_exc(query: str, search_type: str, api_token: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        raise RuntimeError("HC temporary failure")

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)
    monkeypatch.setattr(book_import, "_search_hardcover", fake_hc_exc)

    results = await book_import.search("dune", "title", hardcover_api_token="token")
    assert len(results) == 1
    assert results[0].source == "open_library"
    assert results[0].title == "Dune"


# ── Import API endpoint tests ─────────────────────────────────────────────────

def test_import_search_endpoint(client: TestClient, monkeypatch: MonkeyPatch) -> None:
    async def fake_search(query: str, search_type: str, *, api_key: str | None, hardcover_api_token: str | None, http_client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return [book_import.map_open_library(OPEN_LIBRARY_DUNE_DOC)]

    monkeypatch.setattr(book_import, "search", fake_search)

    resp = client.get("/api/import/search?q=dune&type=title")
    assert resp.status_code == 200
    data = resp.json()
    assert len(data) == 1
    assert data[0]["title"] == "Dune"
    assert data[0]["source"] == "open_library"


def test_import_search_requires_query(client: TestClient) -> None:
    resp = client.get("/api/import/search")
    assert resp.status_code == 422


def test_import_book_creates_entry(client: TestClient) -> None:
    payload = {
        "candidate": {
            "title": "Dune",
            # The subtitle is the one field Open Library only reports when the search
            # asked for it, so this is the round trip that proves an imported
            # candidate's subtitle is stored on the book rather than dropped at the
            # candidate.
            "subtitle": "A Novel",
            "author": "Frank Herbert",
            "isbn": "9780441013593",
            "cover_url": "https://covers.openlibrary.org/b/id/11481354-M.jpg",
            "publisher": "Ace Books",
            "published_year": 1965,
            "page_count": 412,
            "language": "EN",
            "tags": "Science Fiction",
            # The two series fields are the pair a source mapper can now fill, so
            # this is the round trip that proves an imported candidate's series
            # and volume reach the book instead of stopping at the candidate.
            "series": "Earthsea",
            "volume_number": 1,
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 201
    data = resp.json()
    assert data["title"] == "Dune"
    assert data["subtitle"] == "A Novel"
    assert data["isbn"] == "9780441013593"
    assert data["language"] == "EN"
    assert data["series"] == "Earthsea"
    assert data["volume_number"] == 1
    assert data["reading_status"] == "want_to_read"
    assert data["id"] is not None


def test_import_candidate_series_is_trimmed_before_the_length_cap() -> None:
    """A candidate's series follows the same rule as a typed one (plan 93 D12).

    Trimming runs before ``max_length``, so a padded name is stored trimmed and a
    name that only exceeds the limit because of its padding is accepted. A
    whitespace-only name is no name at all, and a name over the limit still is
    refused.
    """
    assert BookImportCandidate(title="T", source="open_library", series="  Dune  ").series == "Dune"
    assert BookImportCandidate(title="T", source="open_library", series=" \t ").series is None
    padded = "  " + "x" * SERIES_MAX_LENGTH + "  "
    candidate = BookImportCandidate(title="T", source="open_library", series=padded)
    assert candidate.series == "x" * SERIES_MAX_LENGTH
    with pytest.raises(ValidationError):
        BookImportCandidate(title="T", source="open_library", series="x" * (SERIES_MAX_LENGTH + 1))


def test_import_candidate_refuses_boolean_volume_number() -> None:
    """``True`` is not volume 1: the candidate refuses a boolean outright."""
    for boolean in (True, False):
        with pytest.raises(ValidationError):
            BookImportCandidate(title="T", source="open_library", volume_number=boolean)


def test_import_book_stores_trimmed_series(client: TestClient) -> None:
    """The padding a source or a client sent is gone before the book is written."""
    payload = {
        "candidate": {
            "title": "Padded Series",
            "author": "Author",
            "page_count": 100,
            "series": "  The Padded Saga  ",
            "volume_number": 2,
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 201
    assert resp.json()["series"] == "The Padded Saga"
    assert resp.json()["volume_number"] == 2


def test_import_book_stores_volume_number_zero(client: TestClient) -> None:
    """Volume 0 is a value (D8), so an import that carries one stores 0, not null.

    The guard this pins is any ``... or None`` style collapse on the way from the
    candidate to the book: a falsy-but-real volume disappearing there leaves a book
    with no place in its series, which is indistinguishable from never having had
    one.
    """
    payload = {
        "candidate": {
            "title": "Volume Zero",
            "author": "Author",
            "page_count": 100,
            "series": "Starts at Zero",
            "volume_number": 0,
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 201
    assert resp.json()["volume_number"] == 0
    fetched = client.get(f"/api/books/{resp.json()['id']}")
    assert fetched.json()["volume_number"] == 0
    assert fetched.json()["series"] == "Starts at Zero"


def test_import_book_rejects_boolean_volume_number_with_422(client: TestClient) -> None:
    """The route that made a boolean reachable answers 422 rather than storing 1."""
    payload = {
        "candidate": {
            "title": "Boolean Volume",
            "author": "Author",
            "page_count": 100,
            "volume_number": True,
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 422
    assert any("volume_number" in str(item.get("loc", "")) for item in resp.json()["detail"])


def test_import_book_duplicate_isbn_returns_409(client: TestClient) -> None:
    payload = {
        "candidate": {
            "title": "Dune",
            "isbn": "9780441013593",
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    client.post("/api/import", json=payload)
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 409


def test_import_book_without_isbn_allows_duplicates(client: TestClient) -> None:
    """Books without ISBN can be added multiple times (no unique constraint)."""
    payload = {
        "candidate": {
            "title": "Unknown Book",
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    r1 = client.post("/api/import", json=payload)
    r2 = client.post("/api/import", json=payload)
    assert r1.status_code == 201
    assert r2.status_code == 201


def test_import_book_with_reading_status(client: TestClient) -> None:
    payload = {
        "candidate": {
            "title": "Foundation",
            "isbn": "9780553293357",
            "source": "google_books",
        },
        "reading_status": "read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 201
    assert resp.json()["reading_status"] == "read"


# ── search_with_progress() tests ──────────────────────────────────────────────

@pytest.mark.anyio
async def test_search_with_progress_open_library_success(monkeypatch: MonkeyPatch, fake_ol_result: list[BookImportCandidate]) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return fake_ol_result

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)

    events = []
    async for event in book_import.search_with_progress("dune", "title"):
        events.append(event)

    stages = [(e["stage"], e.get("status")) for e in events]
    assert ("open_library", "searching") in stages
    assert ("open_library", "done") in stages
    assert ("hardcover", "skipped") in stages
    complete = next(e for e in events if e.get("stage") == "complete")
    assert len(complete["results"]) == 1
    assert complete["results"][0]["title"] == "Dune"
    # Google Books events should NOT be present
    assert not any(e.get("stage") == "google_books" for e in events)


@pytest.mark.anyio
async def test_search_with_progress_falls_back_to_google(monkeypatch: MonkeyPatch, fake_gb_result: list[BookImportCandidate]) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return []

    async def fake_gb(query: str, search_type: str, api_key: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return fake_gb_result

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)
    monkeypatch.setattr(book_import, "_search_google_books", fake_gb)

    events = []
    async for event in book_import.search_with_progress("foundation", "title", api_key="test-key"):
        events.append(event)

    stages = [(e["stage"], e.get("status")) for e in events]
    assert ("open_library", "searching") in stages
    assert ("open_library", "done") in stages
    assert ("google_books", "searching") in stages
    assert ("google_books", "done") in stages
    ol_done = next(e for e in events if e.get("stage") == "open_library" and e.get("status") == "done")
    assert ol_done["count"] == 0
    gb_done = next(e for e in events if e.get("stage") == "google_books" and e.get("status") == "done")
    assert gb_done["count"] == 1
    complete = next(e for e in events if e.get("stage") == "complete")
    assert complete["results"][0]["source"] == "google_books"


@pytest.mark.anyio
async def test_search_with_progress_skips_google_without_key(monkeypatch: MonkeyPatch) -> None:
    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        return []

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)

    events = []
    async for event in book_import.search_with_progress("anything", "title"):
        events.append(event)

    skipped = next((e for e in events if e.get("stage") == "google_books"), None)
    assert skipped is not None
    assert skipped["status"] == "skipped"
    assert skipped["reason"] == "no_api_key"
    complete = next(e for e in events if e.get("stage") == "complete")
    assert complete["results"] == []


@pytest.mark.anyio
async def test_search_with_progress_google_only_runs_google(monkeypatch: MonkeyPatch, fake_gb_result: list[BookImportCandidate]) -> None:
    calls: dict[str, int] = {"ol": 0, "gb": 0}

    async def fake_ol(query: str, search_type: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:  # pragma: no cover
        calls["ol"] += 1
        return []

    async def fake_gb(query: str, search_type: str, api_key: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:
        calls["gb"] += 1
        return fake_gb_result

    monkeypatch.setattr(book_import, "_search_open_library", fake_ol)
    monkeypatch.setattr(book_import, "_search_google_books", fake_gb)

    events = []
    async for event in book_import.search_with_progress(
        "foundation", "title", api_key="test-key", mode="google_only"
    ):
        events.append(event)

    stages = [(e["stage"], e.get("status")) for e in events if e.get("stage") != "complete"]
    assert ("google_books", "searching") in stages
    assert ("google_books", "done") in stages
    assert calls["ol"] == 0
    assert calls["gb"] == 1
    complete = next(e for e in events if e.get("stage") == "complete")
    assert complete["results"][0]["source"] == "google_books"


@pytest.mark.anyio
async def test_search_with_progress_google_only_without_key_skips(monkeypatch: MonkeyPatch) -> None:
    calls: dict[str, int] = {"gb": 0}

    async def fake_gb(query: str, search_type: str, api_key: str, client: httpx.AsyncClient) -> list[BookImportCandidate]:  # pragma: no cover
        calls["gb"] += 1
        return []

    monkeypatch.setattr(book_import, "_search_google_books", fake_gb)

    events = []
    async for event in book_import.search_with_progress("foundation", "title", mode="google_only"):
        events.append(event)

    skipped = next(e for e in events if e.get("stage") == "google_books")
    assert skipped["status"] == "skipped"
    assert skipped["reason"] == "no_api_key"
    complete = next(e for e in events if e.get("stage") == "complete")
    assert complete["results"] == []
    assert calls["gb"] == 0


# ── Stream endpoint tests ──────────────────────────────────────────────────────

def _parse_sse(text: str) -> list[dict]:
    """Parse SSE response body into a list of event dicts."""
    import json as _json
    events: list[dict] = []
    for line in text.splitlines():
        if line.startswith("data: "):
            payload = line[6:].strip()
            if payload:
                events.append(_json.loads(payload))
    return events


def test_search_stream_endpoint(client: TestClient, monkeypatch: MonkeyPatch) -> None:
    observed_mode: dict[str, str | None] = {"value": None}

    async def fake_search_with_progress(query: str, search_type: str, *, api_key: str | None, hardcover_api_token: str | None, mode: str, http_client: httpx.AsyncClient) -> AsyncIterator[dict]:
        observed_mode["value"] = mode
        yield {"stage": "open_library", "status": "searching"}
        yield {"stage": "open_library", "status": "done", "count": 1}
        yield {
            "stage": "complete",
            "results": [book_import.map_open_library(OPEN_LIBRARY_DUNE_DOC).model_dump()],
        }

    monkeypatch.setattr(book_import, "search_with_progress", fake_search_with_progress)

    resp = client.get("/api/import/search/stream?q=dune&type=title")
    assert resp.status_code == 200
    assert "text/event-stream" in resp.headers["content-type"]

    events = _parse_sse(resp.text)
    assert events[0] == {"stage": "open_library", "status": "searching"}
    assert events[1] == {"stage": "open_library", "status": "done", "count": 1}
    complete = events[2]
    assert complete["stage"] == "complete"
    assert complete["results"][0]["title"] == "Dune"
    assert observed_mode["value"] == "auto"


def test_search_stream_endpoint_forwards_google_only_mode(client: TestClient, monkeypatch: MonkeyPatch) -> None:
    observed_mode: dict[str, str | None] = {"value": None}

    async def fake_search_with_progress(query: str, search_type: str, *, api_key: str | None, hardcover_api_token: str | None, mode: str, http_client: httpx.AsyncClient) -> AsyncIterator[dict]:
        observed_mode["value"] = mode
        yield {"stage": "google_books", "status": "searching"}
        yield {"stage": "google_books", "status": "done", "count": 0}
        yield {"stage": "complete", "results": []}

    monkeypatch.setattr(book_import, "search_with_progress", fake_search_with_progress)

    resp = client.get("/api/import/search/stream?q=dune&type=title&mode=google_only")
    assert resp.status_code == 200
    assert observed_mode["value"] == "google_only"


def test_search_stream_endpoint_requires_query(client: TestClient) -> None:
    resp = client.get("/api/import/search/stream")
    assert resp.status_code == 422


# ── _best_google_books_cover() tests ─────────────────────────────────────────

class _FakeResponse:
    """Minimal fake for httpx responses used in cover-resolution tests."""

    def __init__(self, status_code: int = 200, headers: dict[str, str] | None = None, body: dict[str, Any] | None = None) -> None:
        self.status_code: int = status_code
        self.headers: dict[str, str] = headers or {}
        self._body: dict[str, Any] = body or {}
        self.is_success: bool = 200 <= status_code < 300

    def raise_for_status(self) -> None:
        if not self.is_success:
            raise httpx.HTTPStatusError("error", request=None, response=self)  # ty: ignore[invalid-argument-type]

    def json(self) -> dict[str, Any]:
        return self._body


class _FakeClient:
    """Fake httpx.AsyncClient that returns pre-registered responses by URL."""

    def __init__(self, get_map: dict[str, _FakeResponse] | None = None, head_map: dict[str, _FakeResponse] | None = None) -> None:
        self._get: dict[str, _FakeResponse] = get_map or {}
        self._head: dict[str, _FakeResponse] = head_map or {}

    async def get(self, url: str, **_kwargs: Any) -> _FakeResponse:
        resp = self._get.get(url)
        if resp is None:
            return _FakeResponse(404)
        return resp

    async def head(self, url: str, **_kwargs: Any) -> _FakeResponse:
        resp = self._head.get(url)
        if resp is None:
            return _FakeResponse(404)  # pragma: no cover
        return resp


_LARGE_URL = "https://books.google.com/large.jpg"
_MEDIUM_URL = "https://books.google.com/medium.jpg"
_THUMB_URL  = "https://books.google.com/thumbnail.jpg"

_VOLUME_ID = "vol123"
_VOLUME_URL = f"https://www.googleapis.com/books/v1/volumes/{_VOLUME_ID}"

_IMAGE_HEADERS = {"content-type": "image/jpeg", "content-length": "50000"}


@pytest.mark.anyio
async def test_best_cover_prefers_large_over_thumbnail(monkeypatch: MonkeyPatch) -> None:
    """When the volume record has a 'large' URL and it validates, use it."""
    _resolve_every_host_publicly(monkeypatch)
    volume_resp = _FakeResponse(200, body={
        "volumeInfo": {
            "imageLinks": {
                "large": _LARGE_URL,
                "thumbnail": _THUMB_URL,
            }
        }
    })
    fake_client = _FakeClient(
        get_map={_VOLUME_URL: volume_resp},
        head_map={
            _LARGE_URL: _FakeResponse(200, headers=_IMAGE_HEADERS),
        },
    )
    result = await book_import._best_google_books_cover(_VOLUME_ID, _THUMB_URL, fake_client)  # ty: ignore[invalid-argument-type]
    assert result == _LARGE_URL


@pytest.mark.anyio
async def test_best_cover_falls_back_when_large_too_small(monkeypatch: MonkeyPatch) -> None:
    """If the large URL returns a tiny file (placeholder), fall back to medium."""
    _resolve_every_host_publicly(monkeypatch)
    volume_resp = _FakeResponse(200, body={
        "volumeInfo": {
            "imageLinks": {
                "large": _LARGE_URL,
                "medium": _MEDIUM_URL,
            }
        }
    })
    fake_client = _FakeClient(
        get_map={_VOLUME_URL: volume_resp},
        head_map={
            _LARGE_URL:  _FakeResponse(200, headers={"content-type": "image/jpeg", "content-length": "100"}),
            _MEDIUM_URL: _FakeResponse(200, headers=_IMAGE_HEADERS),
        },
    )
    result = await book_import._best_google_books_cover(_VOLUME_ID, _THUMB_URL, fake_client)  # ty: ignore[invalid-argument-type]
    assert result == _MEDIUM_URL


@pytest.mark.anyio
async def test_best_cover_falls_back_when_large_not_image(monkeypatch: MonkeyPatch) -> None:
    """If the large URL returns non-image content-type (book page), skip it."""
    _resolve_every_host_publicly(monkeypatch)
    volume_resp = _FakeResponse(200, body={
        "volumeInfo": {
            "imageLinks": {
                "large": _LARGE_URL,
                "thumbnail": _THUMB_URL,
            }
        }
    })
    fake_client = _FakeClient(
        get_map={_VOLUME_URL: volume_resp},
        head_map={
            _LARGE_URL: _FakeResponse(200, headers={"content-type": "text/html", "content-length": "50000"}),
            _THUMB_URL: _FakeResponse(200, headers=_IMAGE_HEADERS),
        },
    )
    result = await book_import._best_google_books_cover(_VOLUME_ID, _THUMB_URL, fake_client)  # ty: ignore[invalid-argument-type]
    assert result == _THUMB_URL


@pytest.mark.anyio
async def test_best_cover_uses_fallback_when_volume_fetch_fails(monkeypatch: MonkeyPatch) -> None:
    """If the volume GET fails, fall back to the search-result thumbnail."""
    _resolve_every_host_publicly(monkeypatch)
    fake_client = _FakeClient(
        get_map={},  # volume fetch → 404
        head_map={
            _THUMB_URL: _FakeResponse(200, headers=_IMAGE_HEADERS),
        },
    )
    result = await book_import._best_google_books_cover(_VOLUME_ID, _THUMB_URL, fake_client)  # ty: ignore[invalid-argument-type]
    assert result == _THUMB_URL


@pytest.mark.anyio
async def test_best_cover_upgrades_http_to_https(monkeypatch: MonkeyPatch) -> None:
    """http:// URLs are upgraded to https:// before being returned."""
    _resolve_every_host_publicly(monkeypatch)
    http_thumb = "http://books.google.com/thumbnail.jpg"
    volume_resp = _FakeResponse(200, body={"volumeInfo": {"imageLinks": {}}})
    fake_client = _FakeClient(
        get_map={_VOLUME_URL: volume_resp},
        head_map={
            _THUMB_URL: _FakeResponse(200, headers=_IMAGE_HEADERS),  # https version
        },
    )
    result = await book_import._best_google_books_cover(_VOLUME_ID, http_thumb, fake_client)  # ty: ignore[invalid-argument-type]
    assert result is not None
    assert result.startswith("https://")


@pytest.mark.anyio
async def test_best_cover_returns_none_when_no_candidates() -> None:
    """Returns None when no fallback is provided and volume fetch fails."""
    fake_client = _FakeClient()
    result = await book_import._best_google_books_cover(None, None, fake_client)  # ty: ignore[invalid-argument-type]
    assert result is None


# ── import_book cover-download integration tests ───────────────────────────────

def test_import_book_downloads_cover_locally(client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    """When download_cover succeeds, cover_url is set to the local /api/covers/ path."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))

    async def fake_download(url: str, covers_dir: str, http_client: httpx.AsyncClient, user_id: int | None) -> str | None:
        return "abc123deadbeef.jpg"

    monkeypatch.setattr(import_router, "download_cover", fake_download)

    payload = {
        "candidate": {
            "title": "Dune",
            "isbn": "9780441013593",
            "cover_url": "https://covers.openlibrary.org/b/id/11481354-L.jpg",
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 201
    assert resp.json()["cover_url"] == "/api/covers/abc123deadbeef.jpg"


def test_import_book_cover_failure_skips_cover(client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    """When download_cover returns None, the imported book stores no cover URL."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))

    async def fake_download(url: str, covers_dir: str, http_client: httpx.AsyncClient, user_id: int | None) -> str | None:
        return None  # simulate download failure

    monkeypatch.setattr(import_router, "download_cover", fake_download)

    external_url = "https://covers.openlibrary.org/b/id/11481354-L.jpg"
    payload = {
        "candidate": {
            "title": "Foundation",
            "isbn": "9780553293357",
            "cover_url": external_url,
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 201
    assert resp.json()["cover_url"] is None


def test_import_book_rejects_private_cover_url(client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    """A candidate cover URL pointing at a private address must never be fetched (SSRF)."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    fetched: list[str] = []

    async def fake_download(url: str, covers_dir: str, http_client: httpx.AsyncClient, user_id: int | None) -> str | None:
        fetched.append(url)  # pragma: no cover - must never run
        return "cover.jpg"

    monkeypatch.setattr(import_router, "download_cover", fake_download)

    payload = {
        "candidate": {
            "title": "Internal Service",
            "isbn": "9780000000001",
            "cover_url": "http://169.254.169.254/latest/meta-data/",
            "source": "bnf",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 201
    assert resp.json()["cover_url"] is None
    assert fetched == []


def test_import_book_no_cover_url_skips_download(client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path) -> None:
    """When the candidate has no cover_url, download_cover is never called."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    called: list[str] = []

    async def fake_download(url: str, covers_dir: str, http_client: httpx.AsyncClient, user_id: int | None) -> str | None:  # pragma: no cover
        called.append(url)
        return None

    monkeypatch.setattr(import_router, "download_cover", fake_download)

    payload = {
        "candidate": {
            "title": "No Cover Book",
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 201
    assert resp.json()["cover_url"] is None
    assert called == [], "download_cover should not be called when cover_url is None"


# ── import_book redirect revalidation (SSRF) ─────────────────────────────────

#: Redirect status codes a fake server may answer with.
_FAKE_REDIRECT_STATUSES: frozenset[int] = frozenset({301, 302, 303, 307, 308})

#: A public address every hostname resolves to in these tests, so no DNS is used.
_PUBLIC_IP: str = "93.184.216.34"

#: The cover URL of the import candidate used by the tests below.
_CANDIDATE_COVER_URL: str = "https://covers.example.com/cover.jpg"

#: Body of the fake image response, large enough to pass the cover size check.
_COVER_BODY: bytes = b"X" * 10_000

_COVER_HEADERS: dict[str, str] = {"content-type": "image/jpeg"}


class _FakeRedirectResponse:
    """Minimal httpx response stub for redirect-chain tests."""

    def __init__(self, status_code: int = 200, headers: dict[str, str] | None = None, body: bytes = b"") -> None:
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


class _FakeRedirectClient:
    """Fake ``httpx.AsyncClient`` that records requests and serves route tables.

    Mirrors the client used by ``tests/test_cover_import.py``: it honours the
    ``follow_redirects`` flag it is constructed with, so a client built with
    ``follow_redirects=True`` would fetch a restricted redirect target on its
    own. The restricted-target tests below then record that hop in
    ``requested`` and fail, which keeps this module honest if the router ever
    hands redirect handling back to httpx.
    """

    def __init__(self, routes: dict[str, _FakeRedirectResponse]) -> None:
        self._routes = routes
        self.requested: list[str] = []
        self.follow_redirects = False

    async def __aenter__(self) -> "_FakeRedirectClient":
        return self

    async def __aexit__(self, *_exc_info: object) -> None:
        return None

    async def get(self, url: str, **_kwargs: Any) -> _FakeRedirectResponse:
        current = url
        while True:
            self.requested.append(current)
            response = self._routes.get(current, _FakeRedirectResponse(404, {}, b""))
            location = response.headers.get("location")
            if not (
                self.follow_redirects
                and location
                and response.status_code in _FAKE_REDIRECT_STATUSES
            ):
                return response
            current = _join_like_production(current, str(location))


def _join_like_production(base: str, location: str) -> str:
    """Resolve *location* against *base* the way ``_resolve_redirect`` does.

    Uses ``httpx.URL.join`` rather than ``urllib.parse.urljoin`` so the fake
    exercises the same relative-redirect resolution as the code under test.
    """
    target = httpx.URL(location)
    if target.is_relative_url:
        target = httpx.URL(base).join(target)
    return str(target)


def _chain(hops: int) -> tuple[dict[str, _FakeRedirectResponse], list[str]]:
    """Build a redirect chain of *hops* redirects that ends in an image response."""
    urls = [f"https://covers.example.com/cover-{index}.jpg" for index in range(hops + 1)]
    routes = {url: _redirect(urls[i + 1]) for i, url in enumerate(urls[:-1])}
    routes[urls[-1]] = _image()
    return routes, urls


def _install_fake_client(monkeypatch: MonkeyPatch, client: _FakeRedirectClient) -> dict[str, Any]:
    """Route the cover client of ``import_book`` to *client*.

    Returns the kwargs the router built the client with, so a test can pin the
    redirect policy it asks httpx for.
    """
    captured: dict[str, Any] = {}

    def _factory(**kwargs: Any) -> _FakeRedirectClient:
        captured.update(kwargs)
        client.follow_redirects = bool(kwargs.get("follow_redirects", False))
        return client

    monkeypatch.setattr(import_router.httpx, "AsyncClient", _factory)
    return captured


def _resolve_every_host_publicly(monkeypatch: MonkeyPatch) -> None:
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
    return _FakeRedirectResponse(200, _COVER_HEADERS, _COVER_BODY)


def _stored_cover_names(covers_dir: Path) -> list[str]:
    """Every file name in the cover directory, for "nothing was stored" checks."""
    if not covers_dir.exists():
        return []
    return sorted(p.name for p in covers_dir.iterdir() if p.is_file())


def _import_payload(title: str, isbn: str, cover_url: str) -> dict[str, Any]:
    """An import request body for a candidate with the given cover URL."""
    return {
        "candidate": {
            "title": title,
            "isbn": isbn,
            "cover_url": cover_url,
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }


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
def test_import_book_rejects_cover_redirect_to_restricted_target(
    client: TestClient,
    monkeypatch: MonkeyPatch,
    tmp_path: Path,
    restricted_target: str,
) -> None:
    """A public cover host must not redirect the import endpoint to an internal address."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    fake = _FakeRedirectClient({_CANDIDATE_COVER_URL: _redirect(restricted_target)})
    captured = _install_fake_client(monkeypatch, fake)

    resp = client.post(
        "/api/import",
        json=_import_payload("Redirecting Cover", "9780000000002", _CANDIDATE_COVER_URL),
    )

    assert resp.status_code == 201
    assert resp.json()["cover_url"] is None
    assert captured["follow_redirects"] is False
    assert fake.requested == [_CANDIDATE_COVER_URL], "the restricted redirect was requested"
    assert _stored_cover_names(tmp_path) == []


def test_import_book_follows_cover_redirect_to_other_safe_host(
    client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    """A redirect to another public host is still followed and the cover is stored."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    final_url = "https://cdn.example.org/cover.jpg"
    fake = _FakeRedirectClient({_CANDIDATE_COVER_URL: _redirect(final_url), final_url: _image()})
    _install_fake_client(monkeypatch, fake)

    resp = client.post(
        "/api/import",
        json=_import_payload("Chained Cover", "9780000000003", _CANDIDATE_COVER_URL),
    )

    assert resp.status_code == 201
    cover_url = resp.json()["cover_url"]
    assert cover_url is not None and cover_url.startswith("/api/covers/")
    assert fake.requested == [_CANDIDATE_COVER_URL, final_url]
    stored = _stored_cover_names(tmp_path)
    assert len(stored) == 1
    assert (tmp_path / stored[0]).read_bytes() == _COVER_BODY
    assert cover_url == f"/api/covers/{stored[0]}"


def test_import_book_still_imports_direct_cover_without_redirect(
    client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    """A safe cover URL that does not redirect keeps behaving as before."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    fake = _FakeRedirectClient({_CANDIDATE_COVER_URL: _image()})
    _install_fake_client(monkeypatch, fake)

    resp = client.post(
        "/api/import",
        json=_import_payload("Direct Cover", "9780000000004", _CANDIDATE_COVER_URL),
    )

    assert resp.status_code == 201
    assert resp.json()["cover_url"] is not None
    assert fake.requested == [_CANDIDATE_COVER_URL]


def test_import_book_resolves_relative_cover_redirect(
    client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    """A relative Location is resolved against the URL that redirected, then fetched."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    final_url = "https://covers.example.com/cdn/cover.jpg"
    fake = _FakeRedirectClient({_CANDIDATE_COVER_URL: _redirect("/cdn/cover.jpg"), final_url: _image()})
    _install_fake_client(monkeypatch, fake)

    resp = client.post(
        "/api/import",
        json=_import_payload("Relative Redirect", "9780000000005", _CANDIDATE_COVER_URL),
    )

    assert resp.status_code == 201
    assert resp.json()["cover_url"] == "/api/covers/" + _stored_cover_names(tmp_path)[0]
    assert fake.requested == [_CANDIDATE_COVER_URL, final_url]


def test_import_book_rejects_second_cover_hop_to_restricted_target(
    client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    """A safe first hop that then redirects inward is refused, and nothing is stored."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    safe_hop = "https://cdn.example.org/cover.jpg"
    fake = _FakeRedirectClient({_CANDIDATE_COVER_URL: _redirect(safe_hop), safe_hop: _redirect("http://127.0.0.1:8000/cover.jpg")})
    _install_fake_client(monkeypatch, fake)

    resp = client.post(
        "/api/import",
        json=_import_payload("Two Hop Poison", "9780000000006", _CANDIDATE_COVER_URL),
    )

    assert resp.status_code == 201
    assert resp.json()["cover_url"] is None
    assert fake.requested == [_CANDIDATE_COVER_URL, safe_hop], "the restricted second hop was requested"
    assert _stored_cover_names(tmp_path) == []


def test_import_book_rejects_cover_redirect_chain_beyond_cap(
    client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    """A chain longer than the hop budget is abandoned without storing anything."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    routes, urls = _chain(MAX_REDIRECT_HOPS + 1)
    fake = _FakeRedirectClient(routes)
    _install_fake_client(monkeypatch, fake)

    resp = client.post(
        "/api/import",
        json=_import_payload("Endless Redirect", "9780000000007", urls[0]),
    )

    assert resp.status_code == 201
    assert resp.json()["cover_url"] is None
    assert fake.requested == urls[: MAX_REDIRECT_HOPS + 1]
    assert urls[-1] not in fake.requested
    assert _stored_cover_names(tmp_path) == []


@pytest.mark.parametrize("malformed_port_url", ["http://example.com:99999/cover.jpg", "http://example.com:abc/cover.jpg"])
def test_import_book_refuses_candidate_cover_url_with_malformed_port(
    client: TestClient,
    monkeypatch: MonkeyPatch,
    tmp_path: Path,
    malformed_port_url: str,
) -> None:
    """A malformed port in a candidate cover URL refuses the cover, it does not fail the request."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    fake = _FakeRedirectClient({})
    _install_fake_client(monkeypatch, fake)

    resp = client.post(
        "/api/import",
        json=_import_payload("Bad Port Cover", "9780000000008", malformed_port_url),
    )

    assert resp.status_code == 201
    assert resp.json()["cover_url"] is None
    assert fake.requested == [], "a malformed cover URL must never be requested"


# ── import_book cover URL that cannot be encoded ─────────────────────────────

#: Candidate cover URL whose path carries a lone surrogate escape. The escape is
#: deliberate: it stands for the ``\ud800`` code point that provider or imported
#: JSON data can legitimately contain. The host is public, so the address checks
#: let it through, and only the UTF-8 encoding for the storage digest fails.
_SURROGATE_COVER_URL: str = "https://covers.example.com/\ud800.jpg"


def test_import_book_refuses_candidate_cover_url_that_cannot_be_encoded(
    client: TestClient, monkeypatch: MonkeyPatch, tmp_path: Path
) -> None:
    """An unencodable candidate cover URL refuses the cover, it does not 500."""
    monkeypatch.setattr(settings, "covers_dir", str(tmp_path))
    _resolve_every_host_publicly(monkeypatch)
    fake = _FakeRedirectClient({})
    _install_fake_client(monkeypatch, fake)

    # The body is serialised by hand because httpx would refuse to encode a lone
    # surrogate client side. ``json.dumps`` escapes it to pure ASCII, and the
    # server-side parser turns the escape back into the code point, which is how
    # such a value reaches a string field over HTTP.
    body = json.dumps(
        _import_payload("Surrogate Cover", "9780000000009", _SURROGATE_COVER_URL)
    ).encode("ascii")

    resp = client.post(
        "/api/import",
        content=body,
        headers={"Content-Type": "application/json"},
    )

    assert resp.status_code == 201
    assert resp.json()["cover_url"] is None
    assert fake.requested == [], "an unencodable cover URL must never be requested"
    assert _stored_cover_names(tmp_path) == []


# ── import router unit tests for uncovered lines ───────────────────────────────

def test_normalize_language_empty_string() -> None:
    """Whitespace-only language should be treated as None."""
    assert import_router._normalize_language("   ") is None


def test_normalize_language_invalid_code() -> None:
    """Non-alpha or non-2-char language should raise 422."""
    with pytest.raises(HTTPException) as exc_info:
        import_router._normalize_language("english")
    assert exc_info.value.status_code == 422
    assert "Language must be a 2-letter ISO code" in exc_info.value.detail


def test_raise_integrity_conflict_isbn_unique() -> None:
    """ISBN unique constraint violation should raise 409.

    The helper now lives in app/routers/_integrity.py; reaching it through
    the router module keeps proving that this router calls the shared one.
    """
    exc = IntegrityError("insert", "params", Exception("UNIQUE constraint failed: book.isbn"))
    with pytest.raises(HTTPException) as exc_info:
        import_router.raise_integrity_conflict(exc)
    assert exc_info.value.status_code == 409
    assert "This ISBN is already used by another book." in exc_info.value.detail


def test_raise_integrity_conflict_other() -> None:
    """Non-ISBN integrity error should be re-raised."""
    exc = IntegrityError("insert", "params", Exception("FOREIGN KEY constraint failed"))
    with pytest.raises(IntegrityError):
        try:
            raise exc
        except IntegrityError:
            import_router.raise_integrity_conflict(exc)


def test_import_book_flush_integrity_error(client: TestClient, session: Session, monkeypatch: MonkeyPatch) -> None:
    from sqlalchemy.exc import IntegrityError

    flush_count: list[int] = [0]
    original_flush = session.flush

    def fake_flush(*args: Any, **kwargs: Any) -> None:
        flush_count[0] += 1
        if flush_count[0] == 6:
            raise IntegrityError("insert", "params", Exception("UNIQUE constraint failed: book.isbn"))
        original_flush(*args, **kwargs)

    monkeypatch.setattr(session, "flush", fake_flush)

    payload = {
        "candidate": {
            "title": "Dune",
            "isbn": "9780441013593",
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 409
    assert "This ISBN is already used by another book." in resp.json()["detail"]


def test_import_book_commit_integrity_error(client: TestClient, session: Session, monkeypatch: MonkeyPatch) -> None:
    from sqlalchemy.exc import IntegrityError

    call_count: list[int] = [0]
    original_commit = session.commit

    def fake_commit() -> None:
        call_count[0] += 1
        if call_count[0] == 2:
            raise IntegrityError("insert", "params", Exception("UNIQUE constraint failed: book.isbn"))
        original_commit()

    monkeypatch.setattr(session, "commit", fake_commit)

    payload = {
        "candidate": {
            "title": "Dune",
            "isbn": "9780441013593",
            "source": "open_library",
        },
        "reading_status": "want_to_read",
    }
    resp = client.post("/api/import", json=payload)
    assert resp.status_code == 409
    assert "This ISBN is already used by another book." in resp.json()["detail"]
