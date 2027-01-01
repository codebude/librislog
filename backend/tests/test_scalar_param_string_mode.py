"""Pins Pydantic string-mode validation of individual request parameters, the
change FastAPI 0.169.1 made (upstream PR 17043).

Under 0.169.1 every request parameter is validated by Pydantic in string mode, so a
query value reaches validation as the raw text the client sent, a value that cannot
be parsed is refused with 422, and the error body names the offending parameter in
its ``loc``. This module pins the client-visible half of that in the two shapes this
API actually has: the ``limit`` and ``offset`` bounds of the book list route, whose
errors arrive with ``loc`` ``["query", ...]``, and ``volume_number``, whose errors
arrive with ``loc`` ``["body", ...]`` because it is a request model field and never a
query parameter.

There is deliberately no ``?volume_number=`` case here. ``GET /api/books`` declares no
volume filter, so such a query names a parameter nothing in the route parses, and the
answer Starlette gives for an unknown query parameter is not a promise this API makes.

The pinned sites, all read from the source in this repository:

================================================  ======================================================
Request                                           Constraint declaration
================================================  ======================================================
``GET /api/books`` ``offset``                     ``app/routers/books.py:237`` (``ge=0``)
``GET /api/books`` ``limit``                      ``app/routers/books.py:238`` (``ge=1``, ``le=200``)
``POST /api/books`` ``volume_number``             ``app/schemas.py:151`` (``ge=0``)
``PATCH /api/books/{book_id}`` ``volume_number``  ``app/schemas.py:211`` (``ge=0``)
``POST /api/import`` ``candidate``                ``app/schemas.py:268`` (``ge=0``), refusal at ``:291``
================================================  ======================================================

Guarantees held elsewhere are not repeated, one place per guarantee: the negative
volume refusal on create and on update is ``tests/test_books.py:163`` and ``:172``,
the boolean refusal on both is ``tests/test_books.py:181`` and ``:191``, the accepted
zero and positive volumes on both are ``tests/test_books.py:233`` and ``:242``,
clearing a volume with ``null`` is ``tests/test_books.py:84``, and the refused unknown
``sort`` value is ``tests/test_search_query.py:210``.
"""

from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

#: The book list route: the only place these tests find scalar query parameters, and
#: where a created book is read back from.
BOOK_LIST = "/api/books"
#: Candidate confirm: persists one import candidate as a book.
IMPORT_CONFIRM = "/api/import"


# ── helpers ───────────────────────────────────────────────────────────────────


def _error_for(response: httpx.Response, loc: list[str]) -> dict[str, Any]:
    """Return the one validation error whose ``loc`` equals *loc*.

    Selecting the error by its ``loc`` is the point of this module: an assertion on
    the status alone would pass on a refusal that names some other field entirely.
    """
    detail = response.json()["detail"]
    matches = [item for item in detail if list(item["loc"]) == loc]
    assert len(matches) == 1, f"expected exactly one error for {loc}, got: {detail}"
    return matches[0]


def _book_payload(**overrides: Any) -> dict[str, Any]:
    """A valid ``BookCreate`` body with *overrides* applied."""
    return {"title": "Test Book", "author": "Test Author", "page_count": 100, **overrides}


def _confirm_volume_number(client: TestClient, volume_number: Any) -> httpx.Response:
    """Confirm one import candidate whose only interesting field is the volume."""
    candidate = {"title": "Dune", "page_count": 412, "source": "open_library"}
    return client.post(
        IMPORT_CONFIRM,
        json={"candidate": {**candidate, "volume_number": volume_number}},
    )


def _stored_volume_numbers(client: TestClient) -> list[int | None]:
    """The volumes of every book in this test's library."""
    return [book["volume_number"] for book in client.get(BOOK_LIST).json()["books"]]


# ── candidate confirm: volume_number on POST /api/import ─────────────────────


@pytest.mark.parametrize("volume_number", [True, False])
def test_candidate_confirm_refuses_boolean_volume_number(
    client: TestClient, volume_number: bool
) -> None:
    """``"volume_number": true`` is refused on candidate confirm, it is not volume 1."""
    # ``BookImportCandidate.reject_bool_volume_number`` (``app/schemas.py:291``) runs
    # before Pydantic's string-mode int coercion. The error type is asserted next to
    # the status because ``value_error`` is that validator speaking rather than the
    # ``ge`` bound, which is the difference the v1.15.0 release note promises here.
    response = _confirm_volume_number(client, volume_number)

    assert response.status_code == 422
    assert _error_for(response, ["body", "candidate", "volume_number"])["type"] == "value_error"
    assert _stored_volume_numbers(client) == [], "a refused confirm must store nothing"


def test_candidate_confirm_refuses_negative_volume_number(client: TestClient) -> None:
    """A negative volume is refused by the ``ge=0`` bound at ``app/schemas.py:268``."""
    # The bound is the same one create and update declare, so a candidate that
    # arrives from an external source with a negative volume cannot be confirmed.
    response = _confirm_volume_number(client, -1)

    assert response.status_code == 422
    error = _error_for(response, ["body", "candidate", "volume_number"])
    assert error["type"] == "greater_than_equal"
    assert error["ctx"] == {"ge": 0}
    assert _stored_volume_numbers(client) == []


def test_candidate_confirm_refuses_fractional_volume_number(client: TestClient) -> None:
    """``1.5`` is refused outright on confirm, it is not truncated to 1."""
    # ``int_from_float`` is what a JSON number with a fractional part gets, as
    # opposed to the ``int_parsing`` a string gets, see the create cases below.
    response = _confirm_volume_number(client, 1.5)

    assert response.status_code == 422
    assert (
        _error_for(response, ["body", "candidate", "volume_number"])["type"] == "int_from_float"
    )
    assert _stored_volume_numbers(client) == []


@pytest.mark.parametrize("volume_number", [0, 5])
def test_candidate_confirm_accepts_zero_and_positive_volume_number(
    client: TestClient, volume_number: int
) -> None:
    """The pairing for the confirm refusals: zero and a positive volume are stored."""
    # Zero is a legal volume, and this is the confirm path rather than the create
    # path ``tests/test_books.py:233`` already holds, so it is pinned here.
    response = _confirm_volume_number(client, volume_number)

    assert response.status_code == 201
    assert response.json()["volume_number"] == volume_number
    assert _stored_volume_numbers(client) == [volume_number]


# ── volume_number on create and update: the unpinned scalar halves ───────────


def test_create_book_refuses_fractional_volume_number(client: TestClient) -> None:
    """A JSON number with a fractional part is refused on create, not truncated."""
    # ``BookCreate`` declares ``Optional[int]`` at ``app/schemas.py:151``; the
    # fractional half of that was unpinned, only negative and boolean were not.
    response = client.post(BOOK_LIST, json=_book_payload(volume_number=1.5))

    assert response.status_code == 422
    assert _error_for(response, ["body", "volume_number"])["type"] == "int_from_float"
    assert _stored_volume_numbers(client) == []


def test_update_book_refuses_fractional_volume_number(client: TestClient) -> None:
    """``PATCH`` refuses a fractional volume and the stored value survives."""
    created = client.post(BOOK_LIST, json=_book_payload(volume_number=7)).json()

    response = client.patch(f"{BOOK_LIST}/{created['id']}", json={"volume_number": 1.5})

    assert response.status_code == 422
    assert _error_for(response, ["body", "volume_number"])["type"] == "int_from_float"
    assert client.get(f"{BOOK_LIST}/{created['id']}").json()["volume_number"] == 7


def test_create_book_coerces_a_numeric_string_volume_number(client: TestClient) -> None:
    """``"3"`` is accepted and stored as the number 3, which is string mode working."""
    # The coercion half of the pair: without an accepted case this module would only
    # ever assert blanket rejection, and a stricter Pydantic mode would then look
    # like a passing suite.
    response = client.post(BOOK_LIST, json=_book_payload(volume_number="3"))

    assert response.status_code == 201
    assert response.json()["volume_number"] == 3


def test_update_book_coerces_a_numeric_string_volume_number(client: TestClient) -> None:
    """``PATCH`` coerces the same text, and the coerced number is what is stored."""
    created = client.post(BOOK_LIST, json=_book_payload(volume_number=7)).json()

    response = client.patch(f"{BOOK_LIST}/{created['id']}", json={"volume_number": "3"})

    assert response.status_code == 200
    assert response.json()["volume_number"] == 3
    assert client.get(f"{BOOK_LIST}/{created['id']}").json()["volume_number"] == 3


@pytest.mark.parametrize("volume_number", ["abc", "1.5"])
def test_create_book_refuses_a_non_numeric_string_volume_number(
    client: TestClient, volume_number: str
) -> None:
    """Text that is not a whole number is refused, and quoted back as text."""
    # ``int_parsing`` rather than ``int_from_float`` is the string-mode signature,
    # and the ``input`` still holds the text, which is why ``"1.5"`` and ``1.5`` are
    # two different client-visible errors for one field.
    response = client.post(BOOK_LIST, json=_book_payload(volume_number=volume_number))

    assert response.status_code == 422
    error = _error_for(response, ["body", "volume_number"])
    assert error["type"] == "int_parsing"
    assert error["input"] == volume_number
    assert _stored_volume_numbers(client) == []


@pytest.mark.parametrize("volume_number", ["abc", "1.5"])
def test_update_book_refuses_a_non_numeric_string_volume_number(
    client: TestClient, volume_number: str
) -> None:
    """``PATCH`` refuses the same text and leaves the stored volume untouched."""
    created = client.post(BOOK_LIST, json=_book_payload(volume_number=7)).json()

    response = client.patch(
        f"{BOOK_LIST}/{created['id']}", json={"volume_number": volume_number}
    )

    assert response.status_code == 422
    error = _error_for(response, ["body", "volume_number"])
    assert error["type"] == "int_parsing"
    assert error["input"] == volume_number
    assert client.get(f"{BOOK_LIST}/{created['id']}").json()["volume_number"] == 7


# ── the scalar query parameters the list route really declares ───────────────


@pytest.mark.parametrize("limit", ["abc", "1.5"])
def test_books_list_refuses_a_non_numeric_limit(client: TestClient, limit: str) -> None:
    """A non-numeric ``limit`` is a 422 whose ``loc`` names the query parameter."""
    # The pairing with the body cases above: same string-mode refusal, but the
    # ``loc`` is ``["query", "limit"]`` and the ``input`` is raw text, because a
    # query value is a string before Pydantic ever sees it.
    response = client.get(BOOK_LIST, params={"limit": limit})

    assert response.status_code == 422
    error = _error_for(response, ["query", "limit"])
    assert error["type"] == "int_parsing"
    assert error["input"] == limit


@pytest.mark.parametrize("offset", ["abc", "1.5"])
def test_books_list_refuses_a_non_numeric_offset(client: TestClient, offset: str) -> None:
    """A non-numeric ``offset`` is refused the same way, naming ``offset``."""
    response = client.get(BOOK_LIST, params={"offset": offset})

    assert response.status_code == 422
    error = _error_for(response, ["query", "offset"])
    assert error["type"] == "int_parsing"
    assert error["input"] == offset


def test_books_list_refuses_a_zero_limit(client: TestClient) -> None:
    """``limit`` declares ``ge=1`` at ``app/routers/books.py:238``, so 0 is refused."""
    response = client.get(BOOK_LIST, params={"limit": "0"})

    assert response.status_code == 422
    error = _error_for(response, ["query", "limit"])
    assert error["type"] == "greater_than_equal"
    assert error["ctx"] == {"ge": 1}
    assert error["input"] == "0", "the bound is checked against the query text"


def test_books_list_refuses_a_limit_above_its_maximum(client: TestClient) -> None:
    """One above the declared ``le=200`` is refused, by the bound and not by chance."""
    response = client.get(BOOK_LIST, params={"limit": "201"})

    assert response.status_code == 422
    error = _error_for(response, ["query", "limit"])
    assert error["type"] == "less_than_equal"
    assert error["ctx"] == {"le": 200}
    assert error["input"] == "201"


def test_books_list_refuses_a_negative_offset(client: TestClient) -> None:
    """``offset`` declares ``ge=0`` at ``app/routers/books.py:237``, so -1 is refused."""
    response = client.get(BOOK_LIST, params={"offset": "-1"})

    assert response.status_code == 422
    error = _error_for(response, ["query", "offset"])
    assert error["type"] == "greater_than_equal"
    assert error["ctx"] == {"ge": 0}
    assert error["input"] == "-1"


@pytest.mark.parametrize(
    "params",
    [{"limit": "200"}, {"offset": "0"}, {"limit": "200", "offset": "0"}],
    ids=["limit-at-maximum", "offset-at-minimum", "both-at-bounds"],
)
def test_books_list_accepts_its_declared_boundaries(
    client: TestClient, params: dict[str, str]
) -> None:
    """The accepted edges of both bounds, so the refusals above are bounds, not bans."""
    for title in ("First Book", "Second Book"):
        assert client.post(BOOK_LIST, json=_book_payload(title=title)).status_code == 201

    response = client.get(BOOK_LIST, params=params)

    assert response.status_code == 200, response.text
    assert len(response.json()["books"]) == 2, "the accepted request has to reach the route"
