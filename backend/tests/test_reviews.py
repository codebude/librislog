"""Tests for the per-book review sub-resource and its cascades."""

from typing import Any

from sqlmodel import Session, select

from app.models import Book, BookReview


def _create_book(client: Any, title: str = "Reviewed Book", **overrides: Any) -> dict[str, Any]:
    """Create a book via the API and return the JSON response."""
    payload = {"title": title, "authors": ["Test Author"], "page_count": 100, **overrides}
    resp = client.post("/api/books", json=payload)
    assert resp.status_code == 201
    return resp.json()


def test_get_review_is_null_before_any_review(client: Any) -> None:
    """A book without a review returns 200 with a null body, not 404."""
    book = _create_book(client)
    resp = client.get(f"/api/books/{book['id']}/review")
    assert resp.status_code == 200
    assert resp.json() is None


def test_put_creates_review_and_get_returns_it(client: Any) -> None:
    """PUT creates the review, and GET then returns the stored fields."""
    book = _create_book(client)
    resp = client.put(
        f"/api/books/{book['id']}/review",
        json={
            "title": "A quiet classic",
            "body": "Loved the **prose** and the pacing.",
            "quote": "All happy families are alike.",
            "contains_spoiler": True,
        },
    )
    assert resp.status_code == 200
    created = resp.json()
    assert created["book_id"] == book["id"]
    assert created["title"] == "A quiet classic"
    assert created["body"] == "Loved the **prose** and the pacing."
    assert created["quote"] == "All happy families are alike."
    assert created["contains_spoiler"] is True
    assert created["created_at"]
    assert created["updated_at"]

    fetched = client.get(f"/api/books/{book['id']}/review")
    assert fetched.status_code == 200
    assert fetched.json()["id"] == created["id"]
    assert fetched.json()["body"] == created["body"]


def test_put_updates_in_place_without_creating_a_second_row(
    client: Any, session: Session
) -> None:
    """A second PUT for the same book replaces the review instead of adding one."""
    book = _create_book(client)
    first = client.put(
        f"/api/books/{book['id']}/review", json={"body": "First version"}
    ).json()

    second = client.put(
        f"/api/books/{book['id']}/review",
        json={"body": "Second version", "title": "Retitled", "contains_spoiler": False},
    )
    assert second.status_code == 200
    updated = second.json()
    assert updated["id"] == first["id"]
    assert updated["body"] == "Second version"
    assert updated["title"] == "Retitled"
    assert updated["contains_spoiler"] is False

    rows = session.exec(select(BookReview).where(BookReview.book_id == book["id"])).all()
    assert len(rows) == 1


def test_put_refreshes_updated_at(session: Session, client: Any, monkeypatch: Any) -> None:
    """The stored updated_at moves forward while created_at stays put."""
    from app.routers import books as books_router

    book = _create_book(client)
    times = iter(["2026-01-01T10:00:00+00:00", "2026-02-01T10:00:00+00:00"])

    class FakeDatetime:
        """Minimal stand-in so each PUT gets a distinct, known timestamp."""

        def __new__(cls, *args: Any, **kwargs: Any) -> Any:
            from datetime import datetime

            return datetime.fromisoformat(next(times))

    monkeypatch.setattr(books_router, "_utcnow", lambda: FakeDatetime())
    created = client.put(
        f"/api/books/{book['id']}/review", json={"body": "Version one"}
    ).json()
    updated = client.put(
        f"/api/books/{book['id']}/review", json={"body": "Version two"}
    ).json()

    assert created["created_at"] == created["updated_at"]
    assert updated["created_at"] == created["created_at"]
    assert updated["updated_at"] > created["updated_at"]


def test_put_rejects_empty_or_whitespace_body(client: Any) -> None:
    """A review body must carry text; whitespace alone is a validation error."""
    book = _create_book(client)
    for body in ("", "   ", "\n\t  \n"):
        resp = client.put(f"/api/books/{book['id']}/review", json={"body": body})
        assert resp.status_code == 422, body
    assert client.get(f"/api/books/{book['id']}/review").json() is None


def test_put_enforces_field_length_caps(client: Any) -> None:
    """Title, body, and quote reject values above their documented maximums."""
    book = _create_book(client)
    assert client.put(
        f"/api/books/{book['id']}/review",
        json={"body": "ok", "title": "t" * 201},
    ).status_code == 422
    assert client.put(
        f"/api/books/{book['id']}/review",
        json={"body": "b" * 50_001},
    ).status_code == 422
    assert client.put(
        f"/api/books/{book['id']}/review",
        json={"body": "ok", "quote": "q" * 2_001},
    ).status_code == 422

    # The exact limits are accepted.
    ok = client.put(
        f"/api/books/{book['id']}/review",
        json={"body": "b" * 50_000, "title": "t" * 200, "quote": "q" * 2_000},
    )
    assert ok.status_code == 200
    assert len(ok.json()["body"]) == 50_000


def test_put_strips_optional_fields_to_none(client: Any) -> None:
    """An all-whitespace title or quote is stored as null, not as blanks."""
    book = _create_book(client)
    resp = client.put(
        f"/api/books/{book['id']}/review",
        json={"body": "Body text", "title": "   ", "quote": " \n "},
    )
    assert resp.status_code == 200
    assert resp.json()["title"] is None
    assert resp.json()["quote"] is None


def test_review_endpoints_require_ownership(
    client: Any, create_user_with_key: Any
) -> None:
    """Another user's key gets 404 from every review route of a foreign book."""
    book = _create_book(client)
    _user_b, key_b = create_user_with_key(email="review-other@example.com")
    headers = {"X-API-Key": key_b}

    assert client.get(f"/api/books/{book['id']}/review", headers=headers).status_code == 404
    assert (
        client.put(
            f"/api/books/{book['id']}/review", json={"body": "nope"}, headers=headers
        ).status_code
        == 404
    )
    assert (
        client.delete(f"/api/books/{book['id']}/review", headers=headers).status_code
        == 404
    )
    # The owner still has nothing: the intruder wrote nothing.
    assert client.get(f"/api/books/{book['id']}/review").json() is None


def test_review_endpoints_return_404_for_missing_book(client: Any) -> None:
    """Unknown book ids are a 404 on all three review routes."""
    assert client.get("/api/books/999999/review").status_code == 404
    assert (
        client.put("/api/books/999999/review", json={"body": "text"}).status_code == 404
    )
    assert client.delete("/api/books/999999/review").status_code == 404


def test_delete_removes_review_and_is_idempotent(client: Any) -> None:
    """DELETE returns 204 with or without an existing review."""
    book = _create_book(client)
    client.put(f"/api/books/{book['id']}/review", json={"body": "To be removed"})

    assert client.delete(f"/api/books/{book['id']}/review").status_code == 204
    assert client.get(f"/api/books/{book['id']}/review").json() is None
    # Second delete: still 204, nothing left to remove.
    assert client.delete(f"/api/books/{book['id']}/review").status_code == 204


def test_delete_book_removes_its_review(client: Any, session: Session) -> None:
    """Deleting a book cascades to its review row."""
    book = _create_book(client)
    client.put(f"/api/books/{book['id']}/review", json={"body": "Cascade me"})

    assert client.delete(f"/api/books/{book['id']}").status_code == 204
    assert session.exec(select(BookReview)).all() == []


def test_review_is_not_part_of_book_payload(client: Any) -> None:
    """The book response stays free of review fields (reviews are a sub-resource)."""
    book = _create_book(client)
    client.put(f"/api/books/{book['id']}/review", json={"body": "Hidden from book"})
    fetched = client.get(f"/api/books/{book['id']}").json()
    assert "review" not in fetched
    assert "review_body" not in fetched
    listed = client.get("/api/books").json()
    items = listed["books"] if isinstance(listed, dict) else listed
    assert items, "expected the book list to be populated"
    assert all("review" not in item for item in items)


def test_user_deletion_removes_reviews(client: Any, session: Session) -> None:
    """Wiping reading data also wipes the user's review rows."""
    from app.services.user_deletion import delete_user_reading_data

    book = _create_book(client)
    client.put(f"/api/books/{book['id']}/review", json={"body": "Wipe me"})
    assert len(session.exec(select(BookReview)).all()) == 1

    counts = delete_user_reading_data(session, 1, covers_dir="/tmp/nonexistent-covers")
    session.commit()

    assert counts.reviews == 1
    assert session.exec(select(BookReview)).all() == []
    assert session.exec(select(Book)).all() == []


def test_reading_data_deletion_covers_orphan_review_by_book_id(
    client: Any, session: Session
) -> None:
    """A review row whose user link is broken still goes with the book."""
    from app.services.user_deletion import delete_user_reading_data

    book = _create_book(client)
    client.put(f"/api/books/{book['id']}/review", json={"body": "Orphan me"})
    review = session.exec(select(BookReview)).one()
    review.user_id = 4242
    session.add(review)
    session.commit()

    delete_user_reading_data(session, 1, covers_dir="/tmp/nonexistent-covers")
    session.commit()

    assert session.exec(select(BookReview)).all() == []


def test_body_is_stored_verbatim_including_markup(client: Any) -> None:
    """The API stores markdown as written; markup is neither escaped nor run.

    Sanitizing belongs to whoever draws the text (see
    `frontend/src/lib/utils/markdown.ts`), so a stored body comes back byte for
    byte, `<script>` tag, spoiler pipes, and braces included. Storing a
    "cleaned" body would quietly destroy what the author typed.
    """
    book = _create_book(client)
    raw = "A classic.\n\n<script>alert(1)</script>\n\n||the butler|| and {{x + 1}}"
    resp = client.put(
        f"/api/books/{book['id']}/review",
        json={"body": raw, "title": "  Spaced  "},
    )
    assert resp.status_code == 200
    assert resp.json()["body"] == raw
    assert resp.json()["title"] == "Spaced"
    assert client.get(f"/api/books/{book['id']}/review").json()["body"] == raw


def test_review_body_rejects_values_that_are_not_text(client: Any) -> None:
    """A number or a boolean is refused rather than quietly turned into text.

    `body` is a plain string field, so pydantic answers with a validation error
    instead of storing `"42"` for the number 42 or `"True"` for a boolean.
    """
    book = _create_book(client)
    for value in (42, True, False, ["a line"], {"text": "x"}):
        resp = client.put(f"/api/books/{book['id']}/review", json={"body": value})
        assert resp.status_code == 422, value
        kinds = [item["type"] for item in resp.json()["detail"]]
        assert "string_type" in kinds, (value, kinds)
    assert client.get(f"/api/books/{book['id']}/review").json() is None


def test_review_queries_are_locked_to_the_owner_as_well_as_the_book(
    client: Any, session: Session, create_user_with_key: Any
) -> None:
    """A review row owned by somebody else is unreachable through the book.

    Every lookup in the router filters on `user_id` besides `book_id`, so a row
    that ended up under another account is neither read, replaced, nor deleted
    for a reader who somehow holds the book.
    """
    _other, other_key = create_user_with_key(email="review-rows@example.com")
    book = _create_book(client)
    resp = client.put(f"/api/books/{book['id']}/review", json={"body": "Mine."})
    assert resp.status_code == 200

    # Hand the row to another account. The book stays where it is, so only the
    # second filter keeps the two apart.
    review = session.exec(select(BookReview)).one()
    review.user_id = 2
    session.add(review)
    session.commit()

    assert client.get(f"/api/books/{book['id']}/review").json() is None

    updated = client.put(f"/api/books/{book['id']}/review", json={"body": "Rewritten."})
    assert updated.status_code == 200
    session.expire_all()
    rows = session.exec(select(BookReview)).all()
    # The write created its own row instead of touching the one it cannot see.
    assert len(rows) == 2
    assert {row.user_id for row in rows} == {1, 2}
    assert sorted(row.body for row in rows) == ["Mine.", "Rewritten."]

    assert client.delete(f"/api/books/{book['id']}/review").status_code == 204
    session.expire_all()
    surviving = session.exec(select(BookReview)).all()
    assert [row.body for row in surviving] == ["Mine."]
