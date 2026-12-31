"""Tests for the data hygiene endpoints."""

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pytest import MonkeyPatch
from sqlalchemy import text
from sqlmodel import Session, col, select

from app.models import Author, Book, BookAuthor, Medium, ReadingStatus, SERIES_MAX_LENGTH, User
from app.routers import hygiene as hygiene_router
from app.schemas import HygieneAttribute
from app.services.authors import normalize_author_list


def _create_book(session: Session, user_id: int, **overrides: object) -> Book:
    """Create a test book with sensible defaults.

    The ``author`` override is applied through the author relation table, so an
    empty string or None leaves the book without authors.
    """
    raw_author: object = overrides.pop("author", "Test Author")
    defaults: dict = {
        "title": "Test Book",
        "isbn": None,
        "publisher": "Test Publisher",
        "published_year": 2020,
        "page_count": 200,
        "language": "EN",
        "subtitle": None,
        "blurb": "A test book.",
        "cover_url": None,
        "reading_status": ReadingStatus.want_to_read,
        "medium": Medium.print,
        "user_id": user_id,
    }
    defaults.update(overrides)
    book = Book(**defaults)
    session.add(book)
    session.commit()
    session.refresh(book)

    names: list[str] = (
        [str(raw_author).strip()]
        if isinstance(raw_author, str) and str(raw_author).strip()
        else []
    )
    if names and book.id is not None:
        for name in names:
            author = session.exec(
                select(Author).where(Author.user_id == user_id, Author.name == name)
            ).first()
            if author is None:
                author = Author(user_id=user_id, name=name)
                session.add(author)
                session.flush()
            assert author.id is not None
            session.add(BookAuthor(book_id=book.id, author_id=author.id))
        session.commit()
        session.refresh(book)
    return book


class TestListMissing:
    def test_missing_no_filters(self, client: TestClient, session: Session) -> None:
        """Returns all books with any missing attribute."""
        user_id = 1
        _create_book(session, user_id, title="Complete Book", isbn="1111111111", blurb="desc", subtitle="sub", cover_url="/covers/x.jpg", language="EN", publisher="Pub", published_year=2020, page_count=200)
        _create_book(session, user_id, title="Missing Author", author="", isbn="2222222222", blurb="desc", subtitle="sub", cover_url="/covers/x.jpg", language="EN", publisher="Pub", published_year=2020, page_count=200)
        _create_book(session, user_id, title="Missing ISBN", author="Author", blurb="desc", subtitle="sub", cover_url="/covers/x.jpg", language="EN", publisher="Pub", published_year=2020, page_count=200)

        resp = client.get("/api/hygiene/missing")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 2
        titles = {b["title"] for b in data["books"]}
        assert "Missing Author" in titles
        assert "Missing ISBN" in titles
        assert "Complete Book" not in titles

    def test_missing_single_attribute(self, client: TestClient, session: Session) -> None:
        """Filter by one attribute only."""
        user_id = 1
        _create_book(session, user_id, title="Missing Author", author="", isbn="1234567890")
        _create_book(session, user_id, title="Missing ISBN", isbn=None, author="Author A")
        _create_book(session, user_id, title="Has Both", author="Author B", isbn="123")

        resp = client.get("/api/hygiene/missing?attributes=isbn&match=all")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 1
        assert data["books"][0]["title"] == "Missing ISBN"

    def test_missing_match_any(self, client: TestClient, session: Session) -> None:
        """match=any returns books missing ANY of the requested attributes."""
        user_id = 1
        _create_book(session, user_id, title="Missing Author", author="")
        _create_book(session, user_id, title="Missing Both", author="", isbn=None)

        resp = client.get("/api/hygiene/missing?attributes=author,isbn&match=any")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 2

    def test_missing_pagination(self, client: TestClient, session: Session) -> None:
        """offset and limit work correctly."""
        user_id = 1
        for i in range(5):
            _create_book(session, user_id, title=f"Missing {i}", author="", isbn=None)

        resp = client.get("/api/hygiene/missing?limit=2&offset=1")
        assert resp.status_code == 200
        data = resp.json()
        assert len(data["books"]) == 2
        assert data["total"] == 5

    def test_missing_total_counts(self, client: TestClient, session: Session) -> None:
        """total_missing_per_attribute accurately counts missing values."""
        user_id = 1
        _create_book(session, user_id, title="B1", author="", isbn="111")
        _create_book(session, user_id, title="B2", author="", isbn="222")
        _create_book(session, user_id, title="B3", isbn=None, author="Author")

        resp = client.get("/api/hygiene/missing?attributes=author,isbn")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total_missing_per_attribute"]["author"] == 2
        assert data["total_missing_per_attribute"]["isbn"] == 1

    def test_missing_respects_user_scoping(self, client: TestClient, session: Session, create_user_with_key) -> None:
        """User A's missing books don't include user B's books."""
        user2, key2 = create_user_with_key(email="other@example.com")
        _create_book(session, 1, title="User1 Missing Author", author="")
        _create_book(session, user2.id, title="User2 Missing Author", author="")

        resp = client.get("/api/hygiene/missing?attributes=author")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 1
        assert data["books"][0]["title"] == "User1 Missing Author"

    def test_missing_empty_author_treated_as_missing(self, client: TestClient, session: Session) -> None:
        """Empty string author is treated as missing."""
        user_id = 1
        _create_book(session, user_id, title="Empty Author", author="")
        _create_book(session, user_id, title="None Author", author=None)

        resp = client.get("/api/hygiene/missing?attributes=author")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 2

    def test_missing_page_count_zero_treated_as_missing(self, client: TestClient, session: Session) -> None:
        """page_count of 0 is treated as missing."""
        user_id = 1
        _create_book(session, user_id, title="Zero Pages", page_count=0, author="Author")
        _create_book(session, user_id, title="Has Pages", page_count=300, author="Author")

        resp = client.get("/api/hygiene/missing?attributes=page_count")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 1
        assert data["books"][0]["title"] == "Zero Pages"

    def test_missing_medium(self, client: TestClient, session: Session) -> None:
        """Medium is reported as missing when it has not been set."""
        user_id = 1
        _create_book(session, user_id, title="Print book", medium=Medium.print)
        _create_book(session, user_id, title="Missing medium", medium=None)

        resp = client.get("/api/hygiene/missing?attributes=medium")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 1
        assert data["books"][0]["title"] == "Missing medium"
        assert data["total_missing_per_attribute"]["medium"] == 1


class TestBatchUpdate:
    def test_batch_update_single_field(self, client: TestClient, session: Session) -> None:
        """Happy path: updates multiple books."""
        user_id = 1
        b1 = _create_book(session, user_id, title="B1", author="Old")
        b2 = _create_book(session, user_id, title="B2", author="Old")

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id, b2.id],
            "field": "author",
            "value": "New Author",
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["updated"] == 2
        assert data["skipped"] == 0

        session.refresh(b1)
        session.refresh(b2)
        author_names = list(
            session.exec(
                select(Author.name)
                .join(BookAuthor, col(BookAuthor.author_id) == col(Author.id))
                .where(BookAuthor.book_id == b1.id)
            ).all()
        )
        assert author_names == ["New Author"]
        author_names = list(
            session.exec(
                select(Author.name)
                .join(BookAuthor, col(BookAuthor.author_id) == col(Author.id))
                .where(BookAuthor.book_id == b2.id)
            ).all()
        )
        assert author_names == ["New Author"]

    def test_batch_update_too_many_ids(self, client: TestClient, session: Session) -> None:
        """Rejects more than 500 book IDs."""
        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": list(range(501)),
            "field": "author",
            "value": "X",
        })
        assert resp.status_code == 422
        assert "500" in resp.json()["detail"]

    def test_batch_update_empty_ids(self, client: TestClient, session: Session) -> None:
        """Rejects empty book_ids."""
        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [],
            "field": "author",
            "value": "X",
        })
        assert resp.status_code == 422

    def test_batch_update_invalid_field_type(self, client: TestClient, session: Session) -> None:
        """Rejects invalid value for published_year."""
        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [1],
            "field": "published_year",
            "value": "not-a-year",
        })
        assert resp.status_code == 422

    def test_batch_update_partial_skipped(self, client: TestClient, session: Session) -> None:
        """Books that already have the target value are reported as skipped."""
        user_id = 1
        b1 = _create_book(session, user_id, title="B1", author="Already Set")
        b2 = _create_book(session, user_id, title="B2", author="Old")

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id, b2.id],
            "field": "author",
            "value": "Already Set",
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["updated"] == 1
        assert data["skipped"] == 1
        assert b1.id in data["skipped_ids"]

    def test_batch_update_unauthorized_book(self, client: TestClient, session: Session, create_user_with_key) -> None:
        """Trying to update a book owned by another user returns 404."""
        user2, _ = create_user_with_key(email="other@example.com")
        b2 = _create_book(session, user2.id, title="Other's Book", author="Old")

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b2.id],
            "field": "author",
            "value": "X",
        })
        assert resp.status_code == 404

    def test_batch_update_clears_field(self, client: TestClient, session: Session) -> None:
        """Setting value to null clears the field."""
        user_id = 1
        b1 = _create_book(session, user_id, title="B1", isbn="12345")

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "isbn",
            "value": None,
        })
        assert resp.status_code == 200
        session.refresh(b1)
        assert b1.isbn is None

    def test_batch_update_invalid_language(self, client: TestClient, session: Session) -> None:
        """Invalid language code returns 422."""
        user_id = 1
        b1 = _create_book(session, user_id, title="B1", language=None)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "language",
            "value": "ABC",
        })
        assert resp.status_code == 422

    def test_batch_update_valid_language(self, client: TestClient, session: Session) -> None:
        """Valid language code is normalized to uppercase."""
        user_id = 1
        b1 = _create_book(session, user_id, title="B1", language=None)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "language",
            "value": "de",
        })
        assert resp.status_code == 200
        session.refresh(b1)
        assert b1.language == "DE"

    def test_batch_update_page_count(self, client: TestClient, session: Session) -> None:
        """Setting page_count to a value requires non-negative integer."""
        user_id = 1
        b1 = _create_book(session, user_id, title="B1", page_count=0)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "page_count",
            "value": -1,
        })
        assert resp.status_code == 422

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "page_count",
            "value": 250,
        })
        assert resp.status_code == 200
        session.refresh(b1)
        assert b1.page_count == 250

    def test_batch_update_page_count_beyond_sqlite_range(
        self, client: TestClient, session: Session
    ) -> None:
        """A page count beyond SQLite's signed 64-bit range is a 422, not a 500.

        Since #157 is fixed the browser can deliver such a digit string; the
        bulk write used to overflow the INTEGER column and surface the broad
        database-error 500. The existing detail string must be reused so no new
        message reaches the frontend, and the library reads fine afterwards.
        """
        b1 = _create_book(session, 1, title="B1", page_count=0)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "page_count",
            "value": 99999999999999999999,
        })
        assert resp.status_code == 422
        assert resp.json()["detail"] == "page_count must be a positive integer"

        session.refresh(b1)
        assert b1.page_count == 0

        resp = client.get("/api/books")
        assert resp.status_code == 200

    def test_batch_update_cover_url_valid(self, client: TestClient, session: Session, monkeypatch) -> None:
        """Valid external cover URL is downloaded and stored as local path."""
        async def _fake_download(url: str, covers_dir: str, http_client: object, user_id: int) -> str:
            return "1__cover.jpg"
        monkeypatch.setattr(hygiene_router, "import_cover_from_url", _fake_download)

        b1 = _create_book(session, 1, title="B1", cover_url=None)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "cover_url",
            "value": "https://example.com/cover.jpg",
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["updated"] == 1
        assert data["skipped"] == 0
        session.refresh(b1)
        assert b1.cover_url == "/api/covers/1__cover.jpg"

    def test_batch_update_cover_url_invalid(self, client: TestClient, session: Session) -> None:
        """Non-external cover URL is rejected."""
        b1 = _create_book(session, 1, title="B1", cover_url=None)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "cover_url",
            "value": "data:image/png;base64,iVBORw0KGgo=",
        })
        assert resp.status_code == 422

    def test_batch_update_cover_url_download_fails(self, client: TestClient, session: Session, monkeypatch) -> None:
        """When download fails, cover_url is set to None."""
        async def _fake_download(url: str, covers_dir: str, http_client: object, user_id: int) -> None:
            return None
        monkeypatch.setattr(hygiene_router, "import_cover_from_url", _fake_download)

        b1 = _create_book(session, 1, title="B1", cover_url=None)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "cover_url",
            "value": "https://example.com/fail.jpg",
        })
        assert resp.status_code == 200
        session.refresh(b1)
        assert b1.cover_url is None

    def test_batch_update_cover_url_none(self, client: TestClient, session: Session) -> None:
        """Setting cover_url to None clears it."""
        b1 = _create_book(session, 1, title="B1", cover_url="/api/covers/old.jpg")

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "cover_url",
            "value": None,
        })
        assert resp.status_code == 200
        session.refresh(b1)
        assert b1.cover_url is None

    def test_batch_update_cover_url_already_set(self, client: TestClient, session: Session, monkeypatch) -> None:
        """Book already has the target cover path — skipped after download."""
        async def _fake_download(url: str, covers_dir: str, http_client: object, user_id: int) -> str:
            return "1__same.jpg"
        monkeypatch.setattr(hygiene_router, "import_cover_from_url", _fake_download)

        b1 = _create_book(session, 1, title="B1", cover_url="/api/covers/1__same.jpg")

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "cover_url",
            "value": "https://example.com/same.jpg",
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["updated"] == 0
        assert data["skipped"] == 1
        assert b1.id in data["skipped_ids"]

    def test_batch_update_author_empty(self, client: TestClient, session: Session) -> None:
        """Setting author to whitespace should be rejected."""
        b1 = _create_book(session, 1, title="B1", author="Old")
        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "author",
            "value": "   ",
        })
        assert resp.status_code == 422
        assert "author must not be empty" in resp.json()["detail"]

    def test_batch_update_published_year_success(self, client: TestClient, session: Session) -> None:
        """published_year up to 2099 can be set."""
        b1 = _create_book(session, 1, title="B1", published_year=2020)
        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "published_year",
            "value": 2099,
        })
        assert resp.status_code == 200
        session.refresh(b1)
        assert b1.published_year == 2099

    def test_batch_update_published_year_too_large(self, client: TestClient, session: Session) -> None:
        """published_year greater than 2099 should be rejected."""
        b1 = _create_book(session, 1, title="B1", published_year=2020)
        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "published_year",
            "value": 2100,
        })
        assert resp.status_code == 422
        assert "no greater than 2099" in resp.json()["detail"]

    def test_batch_update_database_error(self, client: TestClient, session: Session, monkeypatch: MonkeyPatch) -> None:
        """A database error during the update should return 500."""
        from sqlalchemy.sql.dml import Update

        b1 = _create_book(session, 1, title="B1", published_year=2020)
        original_exec = session.exec

        def fake_exec(statement, *args, **kwargs):
            if isinstance(statement, Update):
                raise Exception("database error")
            return original_exec(statement, *args, **kwargs)

        monkeypatch.setattr(session, "exec", fake_exec)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "published_year",
            "value": 2021,
        })
        assert resp.status_code == 500
        assert resp.json()["detail"] == "Batch update failed due to a database error"

    def test_batch_update_duplicate_isbn_returns_409(
        self, client: TestClient, session: Session, caplog: pytest.LogCaptureFixture
    ) -> None:
        """An ISBN another of the user's books holds is a 409, not a 500.

        The bulk write trips ``uq_book_user_id_isbn``; books.py and
        import_.py already answer that conflict with 409 and the exact
        detail the frontend maps to ``error.isbnAlreadyExists``, so the
        batch endpoint must use the same conversion. A duplicate ISBN is an
        expected outcome, so the database-error log line must not fire.
        """
        keeper = _create_book(session, 1, title="Keeper", isbn="1111111111")
        dupe = _create_book(session, 1, title="Dupe", isbn="2222222222")

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [dupe.id],
            "field": "isbn",
            "value": "1111111111",
        })

        assert resp.status_code == 409
        assert resp.json()["detail"] == "This ISBN is already used by another book."
        assert "Batch update failed" not in caplog.text

        session.refresh(keeper)
        session.refresh(dupe)
        assert keeper.isbn == "1111111111"
        assert dupe.isbn == "2222222222"
        assert client.get("/api/books").status_code == 200

    def test_batch_update_non_isbn_integrity_error_keeps_500(
        self,
        client: TestClient,
        session: Session,
        monkeypatch: MonkeyPatch,
        caplog: pytest.LogCaptureFixture,
    ) -> None:
        """An IntegrityError that is not the ISBN conflict keeps the 500 path.

        The ISBN conversion must not widen or narrow the existing catch: any
        other integrity failure is still handed to the shared conflict helper,
        left unconverted by it, and answers the broad database error with its
        ordinary log line.

        Two things make this pin the ``except IntegrityError`` branch rather
        than the broad ``except Exception`` under it. The failure is genuine:
        clearing ``page_count`` writes ``NULL`` into the NOT NULL
        ``book.page_count`` column, so the database itself rejects the bulk
        write with an integrity error no ISBN rule can match, instead of a
        fabricated exception raised around the statement. And the shared helper
        is spied on: both branches answer the same status, detail and log line,
        so without asserting that the branch consulted the helper, deleting the
        branch would leave this test green.
        """
        from sqlalchemy.exc import IntegrityError

        book = _create_book(session, 1, title="B1", page_count=320)

        consulted: list[IntegrityError] = []
        real_helper = hygiene_router.raise_integrity_conflict

        def spy_helper(exc: IntegrityError) -> None:
            consulted.append(exc)
            real_helper(exc)

        monkeypatch.setattr(hygiene_router, "raise_integrity_conflict", spy_helper)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [book.id],
            "field": "page_count",
            "value": None,
        })

        assert resp.status_code == 500
        assert resp.json()["detail"] == "Batch update failed due to a database error"
        assert "Batch update failed for 1 books" in caplog.text

        # The branch ran: it consulted the shared helper exactly once, and the
        # helper refused to convert the violation and re-raised it untouched.
        assert len(consulted) == 1
        assert "page_count" in str(consulted[0].orig)

        # Nothing was written: the branch rolled the attempt back.
        session.refresh(book)
        assert book.page_count == 320


def _raw_medium(session: Session, book_id: int) -> object:
    """Read ``book.medium`` straight from the column, bypassing the ORM enum."""
    return session.connection().execute(
        text("SELECT medium FROM book WHERE id = :id"), {"id": book_id}
    ).scalar()


class TestBatchUpdateMedium:
    """Batch medium updates validate against the Medium enum (issue #156)."""

    INVALID_DETAIL = (
        "Medium must be one of: Print, eBook, Audiobook, "
        "Comic / Graphic Novel, Magazine / Newspaper."
    )

    @pytest.mark.parametrize(
        ("sent", "member"),
        [
            ("Print", Medium.print),
            ("eBook", Medium.ebook),
            ("Audiobook", Medium.audiobook),
            ("Comic / Graphic Novel", Medium.comic_graphic_novel),
            ("Magazine / Newspaper", Medium.magazine_newspaper),
            ("print", Medium.print),
            ("ebook", Medium.ebook),
            ("audiobook", Medium.audiobook),
            ("comic_graphic_novel", Medium.comic_graphic_novel),
            ("magazine_newspaper", Medium.magazine_newspaper),
        ],
    )
    def test_batch_update_medium_accepts_all_valid_values(
        self, client: TestClient, session: Session, sent: str, member: Medium
    ) -> None:
        """Pin (green before the fix): display values and enum keys are accepted.

        The API must report the medium and the column must hold the enum name.
        """
        book = _create_book(session, 1, title="Medium Target", medium=None)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [book.id],
            "field": "medium",
            "value": sent,
        })
        assert resp.status_code == 200
        assert resp.json()["updated"] == 1

        session.refresh(book)
        assert book.medium == member
        assert _raw_medium(session, book.id) == member.name

        resp = client.get(f"/api/books/{book.id}")
        assert resp.status_code == 200
        assert resp.json()["medium"] == member.value

    def test_batch_update_medium_invalid_value_rejected(
        self, client: TestClient, session: Session
    ) -> None:
        """Regression test for #156: an unknown medium is a 422, not a poison pill.

        Before the fix this wrote the string into the enum column (200), and
        every later read of the Book model raised LookupError (500).
        """
        b1 = _create_book(session, 1, title="B1", medium=Medium.print)
        b2 = _create_book(session, 1, title="B2", medium=Medium.ebook)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id, b2.id],
            "field": "medium",
            "value": "Stupid-medium",
        })
        assert resp.status_code == 422
        assert resp.json()["detail"] == self.INVALID_DETAIL

        assert _raw_medium(session, b1.id) == "print"
        assert _raw_medium(session, b2.id) == "ebook"

        resp = client.get("/api/books")
        assert resp.status_code == 200

    @pytest.mark.parametrize("value", ["", "   ", 350])
    def test_batch_update_medium_empty_or_numeric_rejected(
        self, client: TestClient, session: Session, value: object
    ) -> None:
        """Empty, whitespace-only, and integer mediums are 422s; the value stays."""
        book = _create_book(session, 1, title="B1", medium=Medium.print)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [book.id],
            "field": "medium",
            "value": value,
        })
        assert resp.status_code == 422
        assert _raw_medium(session, book.id) == "print"

    def test_batch_update_medium_strips_whitespace(
        self, client: TestClient, session: Session
    ) -> None:
        """A padded display value resolves to the enum member."""
        book = _create_book(session, 1, title="B1", medium=None)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [book.id],
            "field": "medium",
            "value": " Print ",
        })
        assert resp.status_code == 200
        session.refresh(book)
        assert book.medium == Medium.print
        assert _raw_medium(session, book.id) == "print"

    def test_batch_update_medium_null_clears(
        self, client: TestClient, session: Session
    ) -> None:
        """Pin: value null clears the medium. API-only, unreachable from the UI.

        The batch bar's medium select treats its empty option as a placeholder,
        never as a mass clear.
        """
        book = _create_book(session, 1, title="B1", medium=Medium.print)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [book.id],
            "field": "medium",
            "value": None,
        })
        assert resp.status_code == 200
        session.refresh(book)
        assert book.medium is None
        assert _raw_medium(session, book.id) is None

    def test_batch_update_medium_key_form_already_matching_skipped(
        self, client: TestClient, session: Session
    ) -> None:
        """An enum-key value that already matches is reported as skipped.

        Before the fix the raw key string never compared equal to the stored
        enum member, so already-correct rows were rewritten (updated == 1).
        """
        book = _create_book(session, 1, title="B1", medium=Medium.ebook)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [book.id],
            "field": "medium",
            "value": "ebook",
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["updated"] == 0
        assert data["skipped"] == 1
        assert book.id in data["skipped_ids"]

    def test_batch_update_medium_display_form_already_matching_skipped(
        self, client: TestClient, session: Session
    ) -> None:
        """Pin (green before the fix): the display-form variant also skips."""
        book = _create_book(session, 1, title="B1", medium=Medium.ebook)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [book.id],
            "field": "medium",
            "value": "eBook",
        })
        assert resp.status_code == 200
        data = resp.json()
        assert data["updated"] == 0
        assert data["skipped"] == 1
        assert book.id in data["skipped_ids"]


class TestListMissingEdgeCases:
    def test_missing_empty_attribute_part_skipped(self, client: TestClient, session: Session) -> None:
        """Empty parts in the attributes list are ignored."""
        _create_book(session, 1, title="Missing ISBN", isbn=None, author="Author")
        resp = client.get("/api/hygiene/missing?attributes=isbn,,&match=all")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 1

    def test_missing_unknown_attribute_returns_422(self, client: TestClient) -> None:
        """Unknown attribute names return a 422 error."""
        resp = client.get("/api/hygiene/missing?attributes=unknown")
        assert resp.status_code == 422
        assert "Unknown attribute" in resp.json()["detail"]

    def test_missing_only_empty_attributes_returns_422(self, client: TestClient) -> None:
        """A list containing only empty attribute names is rejected."""
        resp = client.get("/api/hygiene/missing?attributes=,,&match=all")
        assert resp.status_code == 422
        assert "At least one attribute" in resp.json()["detail"]


# The shapes that must read as missing per attribute: NULL everywhere, the
# empty string and whitespace-only strings wherever the column can hold
# one, and 0 for the two integer attributes. author has no value shape: its
# absence is the missing case. The whitespace-only shapes pin that the
# Python and SQL readings strip the identical character set; a tab or a
# newline must not count as missing on one side only.
_MISSING_SHAPES: dict[HygieneAttribute, list[object]] = {
    HygieneAttribute.author: [None],
    HygieneAttribute.isbn: [None, "", " ", "\t", "\n"],
    HygieneAttribute.publisher: [None, "", " ", "\t", "\n"],
    HygieneAttribute.published_year: [None, 0],
    HygieneAttribute.blurb: [None, "", " ", "\t", "\n"],
    HygieneAttribute.language: [None, "", " ", "\t", "\n"],
    HygieneAttribute.subtitle: [None, "", " ", "\t", "\n"],
    # ``page_count`` is NOT NULL and a None override reaches the column as 0,
    # measured: assigning None leaves the model and the column both reading 0.
    # The 0 shape is therefore the one that carries this attribute, and a None
    # entry here would seed the same row twice. ``published_year`` is nullable,
    # so both shapes are live for it.
    HygieneAttribute.page_count: [0],
    HygieneAttribute.cover_url: [None, "", " ", "\t", "\n"],
    HygieneAttribute.medium: [None],
}

#: A whitespace character that ``_WHITESPACE_CHARS`` in ``app/routers/hygiene.py``
#: deliberately does not cover, so a string holding only it must read as
#: present. Both readings agree on it, measured on SQLite 3.37 and 3.50 and on
#: CPython: ``"\x0b".strip(" \t\n\r")`` and ``TRIM(X, ' \t\n\r')`` both return
#: the character unchanged. It is the shape that keeps the two definitions from
#: drifting back apart on their notion of whitespace: each language's default
#: strip swallows the character (Python's bare ``str.strip()`` returns the
#: empty string for it, and SQLite's one-argument ``TRIM`` swallows tabs), so
#: the Python side widening to a default strip, or the SQL side losing the
#: second argument of ``func.trim``, splits count, list and badge and this
#: shape is what fails.
_OUTSIDE_WHITESPACE_SET = "\x0b"

#: The attributes whose columns hold text, the only ones that can store a
#: whitespace string at all. author has no value shape, medium is enum valued,
#: and page_count and published_year are integers.
_TEXT_ATTRIBUTES: tuple[HygieneAttribute, ...] = (
    HygieneAttribute.isbn,
    HygieneAttribute.publisher,
    HygieneAttribute.blurb,
    HygieneAttribute.language,
    HygieneAttribute.subtitle,
    HygieneAttribute.cover_url,
)


class TestMissingDefinitionAgreement:
    """The per-attribute count, the filtered list and the badge must agree.

    ``_missing_condition`` (SQL) and ``_compute_missing_attributes``
    (Python) used to be two different definitions of missing, so a book
    with ``published_year = 0`` or an empty string in a text attribute
    badge as missing while the attribute's own filter could not find it.
    For every attribute and every missing shape this pins that all three
    views of missing agree; a book whose values are all present is never
    listed, including a book whose text value is whitespace that the shared
    character set does not cover.
    """

    @pytest.mark.parametrize("attr", list(HygieneAttribute))
    def test_all_views_agree_for_every_missing_shape(
        self, client: TestClient, session: Session, attr: HygieneAttribute
    ) -> None:
        complete: dict[str, object] = {
            "isbn": "9780316999999",
            "publisher": "Complete Publisher",
            "published_year": 2021,
            "blurb": "A complete book.",
            "language": "EN",
            "subtitle": "A subtitle",
            "page_count": 100,
            "cover_url": "/covers/complete.jpg",
            "medium": Medium.print,
            "author": "Complete Author",
        }
        poisoned_ids: list[int] = []
        for index, shape in enumerate(_MISSING_SHAPES[attr]):
            overrides: dict[str, object] = dict(complete)
            # Keep seeded ISBNs unique (uq_book_user_id_isbn) unless the
            # ISBN itself is the attribute being poisoned.
            overrides["isbn"] = f"9780316{index:06d}"
            overrides[attr.value] = shape
            book = _create_book(
                session, 1, title=f"Shape {index} {attr.value}", **overrides
            )
            assert book.id is not None
            poisoned_ids.append(book.id)
        complete_book = _create_book(session, 1, title=f"Complete {attr.value}", **complete)

        # A text attribute also gets a book whose value for it is whitespace
        # that ``_WHITESPACE_CHARS`` does not cover, which must read as present.
        # It carries one unrelated gap so an endpoint can list it at all: a book
        # that is complete but for that attribute never appears in a response,
        # and a book that is never listed can say nothing about its badge.
        whitespace_book: Book | None = None
        if attr in _TEXT_ATTRIBUTES:
            present_overrides: dict[str, object] = dict(complete)
            # Keep the seeded ISBNs unique (uq_book_user_id_isbn) unless the
            # ISBN itself is the attribute being read.
            if attr != HygieneAttribute.isbn:
                present_overrides["isbn"] = "9780316888888"
            present_overrides[attr.value] = _OUTSIDE_WHITESPACE_SET
            gap = (
                HygieneAttribute.subtitle
                if attr != HygieneAttribute.subtitle
                else HygieneAttribute.publisher
            )
            present_overrides[gap.value] = None
            whitespace_book = _create_book(
                session, 1, title=f"Outside the set {attr.value}", **present_overrides
            )
            assert whitespace_book.id is not None

        resp = client.get(f"/api/hygiene/missing?attributes={attr.value}")
        assert resp.status_code == 200
        data = resp.json()
        listed = {b["id"]: b for b in data["books"]}

        # The filtered-list total and the per-attribute count are the same
        # number and cover exactly the seeded shapes. The whitespace book is
        # in the library and in neither number, which is what pins it as
        # present rather than missing.
        assert data["total"] == len(poisoned_ids)
        assert data["total_missing_per_attribute"][attr.value] == len(poisoned_ids)
        # Each poisoned book is in the list and badges the attribute.
        for book_id in poisoned_ids:
            assert book_id in listed
            assert attr.value in listed[book_id]["missing_attributes"]
        # The complete book is in none of the views.
        assert complete_book.id not in listed

        if whitespace_book is not None:
            # Absent from the attribute's own filter.
            assert whitespace_book.id not in listed
            # And its badge says present. The unfiltered request is the only
            # one that lists it, because it is missing something else.
            badge_resp = client.get("/api/hygiene/missing?limit=200")
            assert badge_resp.status_code == 200
            badges = {
                b["id"]: b["missing_attributes"] for b in badge_resp.json()["books"]
            }
            assert whitespace_book.id in badges
            assert attr.value not in badges[whitespace_book.id]


class TestBatchValidatorCoverage:
    """Every HygieneAttribute must have a registered batch validator.

    Issue #156 was an unvalidated attribute reaching the bulk write. The
    validator table in ``app/routers/hygiene.py`` is the guard: adding an
    enum member without a validator must fail the first test, and an
    unregistered field must be refused with a 422 naming it instead of
    passing through to the write.
    """

    def test_every_hygiene_attribute_has_a_registered_validator(self) -> None:
        registered = set(hygiene_router._BATCH_VALIDATORS)
        assert registered == set(HygieneAttribute)

    def test_batch_update_unregistered_field_is_refused_with_422(
        self,
        client: TestClient,
        session: Session,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """A field the table has no validator for is refused by name."""
        b1 = _create_book(session, 1, title="B1")
        reduced = {
            field: validator
            for field, validator in hygiene_router._BATCH_VALIDATORS.items()
            if field != HygieneAttribute.subtitle
        }
        monkeypatch.setattr(hygiene_router, "_BATCH_VALIDATORS", reduced)

        resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": [b1.id],
            "field": "subtitle",
            "value": "Anything at all",
        })

        assert resp.status_code == 422
        assert "subtitle" in resp.json()["detail"]

        session.refresh(b1)
        assert b1.subtitle is None


class TestBulkMetadata:
    def test_series_is_the_only_bulk_metadata_field(self) -> None:
        """Bulk metadata is separate from the missing-attribute enum."""
        from app.schemas import BulkMetadataField

        assert [field.value for field in BulkMetadataField] == ["series"]
        assert set(hygiene_router._BULK_METADATA_VALIDATORS) == set(BulkMetadataField)
        assert "series" not in {field.value for field in HygieneAttribute}

    def test_bulk_metadata_sets_series_on_owned_books(
        self, client: TestClient, session: Session
    ) -> None:
        """A bulk set overwrites different existing values on every owned id."""
        b1 = _create_book(session, 1, title="B1", series="Old Series")
        b2 = _create_book(session, 1, title="B2", series=None)

        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [b1.id, b2.id],
            "field": "series",
            "value": "The Stormlight Archive",
        })

        assert resp.status_code == 200
        assert resp.json() == {"updated": 2, "skipped": 0, "skipped_ids": []}
        session.refresh(b1)
        session.refresh(b2)
        assert b1.series == "The Stormlight Archive"
        assert b2.series == "The Stormlight Archive"

    def test_bulk_metadata_strips_series_whitespace(
        self, client: TestClient, session: Session
    ) -> None:
        book = _create_book(session, 1, series="Before")
        first = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [book.id],
            "field": "series",
            "value": " Dune ",
        })
        session.refresh(book)
        stored_after_set = book.series
        second = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [book.id],
            "field": "series",
            "value": " Dune ",
        })

        assert (
            first.status_code,
            first.json(),
            stored_after_set,
            second.status_code,
            second.json(),
        ) == (
            200,
            {"updated": 1, "skipped": 0, "skipped_ids": []},
            "Dune",
            200,
            {"updated": 0, "skipped": 1, "skipped_ids": [book.id]},
        )

    def test_bulk_metadata_unowned_id_returns_404_and_leaves_it_untouched(
        self, client: TestClient, session: Session, create_user_with_key
    ) -> None:
        """An unowned id aborts the write without changing either library."""
        user2, _key2 = create_user_with_key(email="bulk-other@example.com")
        owned = _create_book(session, 1, title="Owned", series="Before")
        other = _create_book(session, user2.id, title="Other", series="Private")

        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [owned.id, other.id],
            "field": "series",
            "value": "After",
        })

        assert resp.status_code == 404
        assert resp.json() == {"detail": f"Books not found or not owned: [{other.id}]"}
        session.refresh(owned)
        session.refresh(other)
        assert owned.series == "Before"
        assert other.series == "Private"

    def test_bulk_metadata_empty_ids_uses_batch_guard(self, client: TestClient) -> None:
        """The empty selection guard is identical to batch-update."""
        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [],
            "field": "series",
            "value": "Dune",
        })

        assert resp.status_code == 422
        assert resp.json() == {"detail": "book_ids must not be empty"}

    def test_bulk_metadata_over_limit_uses_batch_detail(self, client: TestClient) -> None:
        """The shared over-limit detail keeps the existing frontend mapping."""
        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": list(range(501)),
            "field": "series",
            "value": "Dune",
        })
        batch_resp = client.post("/api/hygiene/batch-update", json={
            "book_ids": list(range(501)),
            "field": "publisher",
            "value": "Dune",
        })

        assert resp.status_code == 422
        assert resp.json() == {"detail": "At most 500 books can be updated at once"}
        assert resp.json()["detail"] == batch_resp.json()["detail"]

    def test_bulk_metadata_rejects_256_character_series(
        self, client: TestClient, session: Session
    ) -> None:
        """The bulk validator applies the same 255 character cap as book writes."""
        book = _create_book(session, 1, series="Before")

        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [book.id],
            "field": "series",
            "value": "x" * 256,
        })

        assert resp.status_code == 422
        assert resp.json() == {"detail": "series must be at most 255 characters"}
        session.refresh(book)
        assert book.series == "Before"

    def test_bulk_metadata_accepts_255_character_series(
        self, client: TestClient, session: Session
    ) -> None:
        """The length cap accepts its exact boundary."""
        book = _create_book(session, 1, series="Before")
        value = "x" * 255

        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [book.id],
            "field": "series",
            "value": value,
        })

        assert resp.status_code == 200
        assert resp.json()["updated"] == 1
        session.refresh(book)
        assert book.series == value

    def test_bulk_metadata_series_cap_applies_after_stripping(
        self, client: TestClient, session: Session
    ) -> None:
        """The bulk cap counts the stripped name, as the single book writes do."""
        padded = _create_book(session, 1, series="Before")
        over = _create_book(session, 1, series="Before")
        accepted = "   " + "x" * 255
        rejected = "   " + "y" * 256

        ok = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [padded.id],
            "field": "series",
            "value": accepted,
        })
        too_long = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [over.id],
            "field": "series",
            "value": rejected,
        })
        session.refresh(padded)
        session.refresh(over)

        assert (ok.status_code, ok.json(), padded.series) == (
            200,
            {"updated": 1, "skipped": 0, "skipped_ids": []},
            "x" * 255,
        )
        assert (too_long.status_code, too_long.json(), over.series) == (
            422,
            {"detail": "series must be at most 255 characters"},
            "Before",
        )

    @pytest.mark.parametrize("value", ["", "   ", "\t\r\n"])
    def test_bulk_metadata_rejects_empty_or_whitespace_series(
        self, client: TestClient, session: Session, value: str
    ) -> None:
        """An empty input cannot accidentally clear a selection."""
        book = _create_book(session, 1, series="Before")

        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [book.id],
            "field": "series",
            "value": value,
        })

        assert resp.status_code == 422
        assert resp.json() == {"detail": "series must not be empty"}
        session.refresh(book)
        assert book.series == "Before"

    def test_bulk_metadata_rejects_non_string_series(
        self, client: TestClient, session: Session
    ) -> None:
        """The series validator does not stringify arbitrary values."""
        book = _create_book(session, 1, series="Before")

        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [book.id],
            "field": "series",
            "value": 42,
        })

        assert resp.status_code == 422
        assert resp.json() == {"detail": "series must be a string"}
        session.refresh(book)
        assert book.series == "Before"

    def test_bulk_metadata_skips_an_exactly_equal_series(
        self, client: TestClient, session: Session
    ) -> None:
        """An already equal value is reported as skipped, not rewritten."""
        book = _create_book(session, 1, series="Dune")

        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [book.id],
            "field": "series",
            "value": "Dune",
        })

        assert resp.status_code == 200
        assert resp.json() == {
            "updated": 0,
            "skipped": 1,
            "skipped_ids": [book.id],
        }

    def test_bulk_metadata_null_clears_series(
        self, client: TestClient, session: Session
    ) -> None:
        """An explicit JSON null clears series, as specified in plan 93."""
        book = _create_book(session, 1, series="Before")

        resp = client.post("/api/hygiene/bulk-metadata", json={
            "book_ids": [book.id],
            "field": "series",
            "value": None,
        })

        assert resp.status_code == 200
        assert resp.json() == {"updated": 1, "skipped": 0, "skipped_ids": []}
        session.refresh(book)
        assert book.series is None


@pytest.mark.anyio
async def test_bulk_series_cap_and_refusal_message_name_the_shared_constant() -> None:
    """The bulk set refuses at the column's limit and says that number out loud.

    Plan 93 fix round item 8: the cap and the sentence that explains it used to be
    two hand-written 255s in the same function, so one could be raised without the
    other following and leave a refusal that names a limit it does not enforce.
    """
    exact = "x" * SERIES_MAX_LENGTH
    assert await hygiene_router._validate_series(exact, None) == exact

    with pytest.raises(HTTPException) as exc_info:
        await hygiene_router._validate_series("x" * (SERIES_MAX_LENGTH + 1), None)
    assert exc_info.value.status_code == 422
    assert exc_info.value.detail == f"series must be at most {SERIES_MAX_LENGTH} characters"
