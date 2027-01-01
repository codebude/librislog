"""Tests for field-specific search parsing and book search and sort behavior."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import event
from sqlmodel import Session

from app.schemas import BookImportCandidate
from app.services.search import parse_search_query


def _terms(query: str) -> list[tuple[str | None, str, bool]]:
    return [(t.field, t.value, t.negated) for t in parse_search_query(query)]


def _create_book(client: TestClient, **kwargs: Any) -> dict[str, Any]:
    """Create a book through the API and return its response body."""
    payload: dict[str, Any] = {"title": "Test Book", "author": "Test Author", "page_count": 100, **kwargs}
    response = client.post("/api/books", json=payload)
    assert response.status_code == 201
    return response.json()


def test_parse_unprefixed_only() -> None:
    assert _terms("dune") == [(None, "dune", False)]


def test_parse_single_field() -> None:
    assert _terms("author:Marlen") == [("author", "Marlen", False)]
    assert _terms("series:Dune") == [("series", "Dune", False)]


def test_parse_quoted_multiword() -> None:
    assert _terms('author:"Marlen Haushofer"') == [("author", "Marlen Haushofer", False)]


def test_parse_multiple_fields() -> None:
    assert _terms("author:Dittert title:fragezeichen") == [
        ("author", "Dittert", False),
        ("title", "fragezeichen", False),
    ]


def test_parse_mixed_prefixed_and_unprefixed() -> None:
    assert _terms("fragezeichen author:Dittert") == [
        (None, "fragezeichen", False),
        ("author", "Dittert", False),
    ]


def test_parse_unknown_prefix_kept_in_unprefixed() -> None:
    assert _terms("foo:bar") == [(None, "foo:bar", False)]


def test_parse_unclosed_quote() -> None:
    assert _terms('author:"Marlen') == [("author", "Marlen", False)]


def test_parse_empty_quoted_value() -> None:
    assert _terms('author:""') == []


def test_parse_case_insensitive_prefix() -> None:
    assert _terms("Author:Marlen") == [("author", "Marlen", False)]
    assert _terms("TITLE:dune") == [("title", "dune", False)]


def test_parse_escaped_quote() -> None:
    assert _terms(r'author:"O\"Brian"') == [("author", 'O"Brian', False)]


def test_parse_negated_field_term() -> None:
    assert _terms("-tag:audi") == [("tag", "audi", True)]
    assert _terms("-series:Dune") == [("series", "Dune", True)]


def test_parse_negated_quoted_unprefixed() -> None:
    assert _terms('"cars" -"mercedes benz"') == [
        (None, "cars", False),
        (None, "mercedes benz", True),
    ]


def test_parse_negated_single_unprefixed() -> None:
    assert _terms("-cars") == [(None, "cars", True)]


def test_parse_mixed_positive_and_negated() -> None:
    assert _terms("tag:cars -tag:audi") == [
        ("tag", "cars", False),
        ("tag", "audi", True),
    ]


def test_parse_lone_negation() -> None:
    assert _terms("-") == []


def test_parse_bare_prefix() -> None:
    # A bare prefix without a value is treated as literal unprefixed text.
    assert _terms("author:") == [(None, "author:", False)]


def test_parse_all_supported_prefixes() -> None:
    query = (
        "author:a title:t publisher:p series:s tag:g language:en possession:owned "
        "medium:audiobook notes:n description:d"
    )
    fields = [t.field for t in parse_search_query(query)]
    assert fields == [
        "author",
        "title",
        "publisher",
        "series",
        "tag",
        "language",
        "possession",
        "medium",
        "notes",
        "description",
    ]


def test_possession_condition_accepts_enum_values() -> None:
    from app.services.search import _possession_condition

    assert _possession_condition("owned") is not None
    assert _possession_condition("Im Besitz") is not None
    assert _possession_condition("digital_access") is not None
    assert _possession_condition("to acquire") is not None
    assert _possession_condition("owned") is not None
    assert _possession_condition("not_owned_anymore") is not None
    assert _possession_condition("not owned anymore") is not None
    assert _possession_condition("Nicht mehr im Besitz") is not None
    assert _possession_condition("不再拥有") is not None


def test_possession_condition_rejects_unknown_value() -> None:
    from app.services.search import _possession_condition

    assert _possession_condition("not-a-status") is None
    # No informal aliases: only the enum key, its spaced form, and localized labels match.
    assert _possession_condition("sold") is None
    assert _possession_condition("not owned") is None


def test_medium_condition_accepts_display_and_key_values() -> None:
    from app.services.search import _medium_condition

    assert _medium_condition("Audiobook") is not None
    assert _medium_condition("Hörbuch") is not None
    assert _medium_condition("comic_graphic_novel") is not None
    assert _medium_condition("Comic / Graphic Novel") is not None
    assert _medium_condition("unknown") is None


def test_parse_negated_medium_term() -> None:
    assert _terms("-medium:print") == [("medium", "print", True)]


def test_rating_condition_accepts_exact_and_comparisons() -> None:
    from app.services.search import _rating_condition

    assert _rating_condition("4") is not None
    assert _rating_condition("4.5") is not None
    assert _rating_condition("=4.5") is not None
    assert _rating_condition(">=4.5") is not None
    assert _rating_condition(">4") is not None
    assert _rating_condition("<=3.5") is not None
    assert _rating_condition("<2") is not None


def test_rating_condition_rejects_invalid_values() -> None:
    from app.services.search import _rating_condition

    assert _rating_condition("bogus") is None
    assert _rating_condition("") is None
    assert _rating_condition(">=") is None
    assert _rating_condition("NaN") is None


def test_rating_condition_rejects_out_of_range_operands() -> None:
    from app.services.search import _rating_condition

    # Raw range is enforced by normalize_rating: huge, below-minimum, and
    # above-maximum operands are invalid (no uncaught decimal errors).
    for value in ("1e30", ">1e30", "0.95", "<=5.1", ">=0", "0", "6"):
        assert _rating_condition(value) is None, value


def test_series_prefix_does_not_widen_unprefixed_search(client: TestClient) -> None:
    _create_book(client, title="Series only", series="Token Saga")
    _create_book(client, title="Token title", series="Other")
    _create_book(client, title="Blurb match", blurb="Token blurb", series="Other")
    _create_book(client, title="Notes only", notes="Token notes", series="Other")

    bare_response = client.get("/api/books", params={"q": "Token"})
    assert bare_response.status_code == 200
    bare_titles = {book["title"] for book in bare_response.json()["books"]}
    assert bare_titles == {"Token title", "Blurb match"}

    prefixed_response = client.get("/api/books", params={"q": "series:token"})
    assert prefixed_response.status_code == 200
    assert [book["title"] for book in prefixed_response.json()["books"]] == ["Series only"]


def test_series_sort_option_is_accepted_and_unknown_sort_is_rejected(client: TestClient) -> None:
    series_response = client.get("/api/books", params={"sort": "series"})
    assert series_response.status_code == 200

    unknown_response = client.get("/api/books", params={"sort": "unknown"})
    assert unknown_response.status_code == 422


def test_series_sort_direction_volume_order_and_null_placement(client: TestClient) -> None:
    _create_book(client, title="Beta two", series="Beta", volume_number=2)
    _create_book(client, title="No series")
    _create_book(client, title="Alpha no volume", series="Alpha")
    _create_book(client, title="Beta one", series="Beta", volume_number=1)
    _create_book(client, title="Alpha two", series="Alpha", volume_number=2)
    _create_book(client, title="Beta no volume", series="Beta")
    _create_book(client, title="Alpha one", series="Alpha", volume_number=1)

    ascending_response = client.get("/api/books", params={"sort": "series", "order": "asc"})
    descending_response = client.get("/api/books", params={"sort": "series", "order": "desc"})
    assert ascending_response.status_code == 200
    assert descending_response.status_code == 200
    ascending_books = ascending_response.json()["books"]
    descending_books = descending_response.json()["books"]

    assert [book["series"] for book in ascending_books if book["volume_number"] == 1] == ["Alpha", "Beta"]
    assert [book["series"] for book in descending_books if book["volume_number"] == 1] == ["Beta", "Alpha"]

    for books in (ascending_books, descending_books):
        for series_name in ("Alpha", "Beta"):
            assert [book["volume_number"] for book in books if book["series"] == series_name] == [1, 2, None]

    assert [
        (books[-1]["title"], books[-1]["series"], books[-1]["volume_number"])
        for books in (ascending_books, descending_books)
    ] == [("No series", None, None), ("No series", None, None)]


def test_series_sort_uses_id_to_break_volume_ties(client: TestClient, session: Session) -> None:
    equal_volume_first = _create_book(client, title="Equal first", series="Alpha", volume_number=1)
    null_volume_first = _create_book(client, title="Null first", series="Beta")
    equal_volume_second = _create_book(client, title="Equal second", series="Alpha", volume_number=1)
    null_volume_second = _create_book(client, title="Null second", series="Beta")

    statements: list[str] = []

    def record_statement(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        statements.append(statement)

    engine = session.get_bind()
    event.listen(engine, "before_cursor_execute", record_statement)
    try:
        response = client.get("/api/books", params={"sort": "series", "order": "asc"})
    finally:
        event.remove(engine, "before_cursor_execute", record_statement)

    assert response.status_code == 200
    assert [book["id"] for book in response.json()["books"]] == [
        equal_volume_first["id"],
        equal_volume_second["id"],
        null_volume_first["id"],
        null_volume_second["id"],
    ]
    order_queries = [
        statement
        for statement in statements
        if "FROM book" in statement and "ORDER BY book.series" in statement
    ]
    assert len(order_queries) == 1, statements
    assert "book.id ASC" in order_queries[0].rsplit("ORDER BY", 1)[1]


def test_series_sort_with_status_and_smart_sort_uses_status_default(client: TestClient) -> None:
    _create_book(
        client,
        title="Alpha older",
        series="Alpha",
        reading_status="currently_reading",
        date_started="2024-01-01",
    )
    _create_book(
        client,
        title="Zulu newer",
        series="Zulu",
        reading_status="currently_reading",
        date_started="2024-02-01",
    )

    response = client.get(
        "/api/books",
        params={
            "status": "currently_reading",
            "sort": "series",
            "order": "asc",
            "smart_sort": "true",
        },
    )

    assert response.status_code == 200
    assert [book["title"] for book in response.json()["books"]] == ["Zulu newer", "Alpha older"]


def test_series_sort_with_status_and_smart_sort_disabled_uses_series(client: TestClient) -> None:
    _create_book(
        client,
        title="Alpha older",
        series="Alpha",
        reading_status="currently_reading",
        date_started="2024-01-01",
    )
    _create_book(
        client,
        title="Zulu newer",
        series="Zulu",
        reading_status="currently_reading",
        date_started="2024-02-01",
    )

    response = client.get(
        "/api/books",
        params={
            "status": "currently_reading",
            "sort": "series",
            "order": "asc",
            "smart_sort": "false",
        },
    )

    assert response.status_code == 200
    assert [book["title"] for book in response.json()["books"]] == ["Alpha older", "Zulu newer"]


def test_series_sort_applies_offset_before_limit(client: TestClient) -> None:
    _create_book(client, title="Alpha one", series="Alpha", volume_number=1)
    _create_book(client, title="Alpha two", series="Alpha", volume_number=2)
    _create_book(client, title="Beta one", series="Beta", volume_number=1)
    _create_book(client, title="No series")

    response = client.get(
        "/api/books",
        params={"sort": "series", "order": "asc", "offset": 1, "limit": 2},
    )

    assert response.status_code == 200
    assert response.json()["total"] == 4
    assert [book["title"] for book in response.json()["books"]] == ["Alpha two", "Beta one"]


def test_update_book_rejects_series_over_255_characters(client: TestClient) -> None:
    book = _create_book(client)

    response = client.patch(f"/api/books/{book['id']}", json={"series": "x" * 256})

    assert response.status_code == 422
    assert any(item["loc"] == ["body", "series"] for item in response.json()["detail"])


def test_book_import_candidate_carries_capped_series_and_volume_number() -> None:
    candidate = BookImportCandidate(
        title="Dune",
        source="open_library",
        series="Dune",
        volume_number=2,
    )
    assert candidate.series == "Dune"
    assert candidate.volume_number == 2

    with pytest.raises(ValidationError) as exc_info:
        BookImportCandidate(title="Invalid", source="open_library", series="x" * 256)
    assert any(
        error["loc"] == ("series",) and error["type"] == "string_too_long"
        for error in exc_info.value.errors()
    )


def test_negated_series_prefix_includes_books_without_series(client: TestClient) -> None:
    """Pin _ilike's contract: missing values do not match, so negation includes them."""
    _create_book(client, title="Matching", series="Some Saga")
    _create_book(client, title="Other", series="Other Saga")
    _create_book(client, title="No series")

    response = client.get("/api/books", params={"q": "-series:some"})

    assert response.status_code == 200
    assert [book["title"] for book in response.json()["books"]] == ["No series", "Other"]


def test_series_prefix_supports_quoted_multiword_values(client: TestClient) -> None:
    _create_book(client, title="Matching", series="Two Words")
    _create_book(client, title="Partial", series="Two")
    _create_book(client, title="Other", series="Other Saga")

    response = client.get("/api/books", params={"q": 'series:"Two Words"'})

    assert response.status_code == 200
    assert [book["title"] for book in response.json()["books"]] == ["Matching"]
