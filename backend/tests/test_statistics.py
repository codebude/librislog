import importlib
from collections import Counter
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

from pytest import MonkeyPatch
from sqlmodel import Session, select

from app.models import Book, ReadingProgress, ReadingStatus, UserSettings
from app.schemas import StatisticsRange
from app.services.statistics import _extract_book_level_daily_pages, _statistics_window


def _create_book(client: Any, **overrides: Any) -> dict[str, Any]:
    """Helper to create a book via the API and return the JSON response."""
    payload = {"title": "Book", "author": "Test Author", "page_count": 100, **overrides}
    resp = client.post("/api/books", json=payload)
    assert resp.status_code == 201
    return resp.json()


# The statistics code derives its current month and year from datetime.now(tz)
# (app/services/statistics.py:593, plus app/routers/statistics.py:52 and :127), so a
# test that asserts on a complete month or year list has to control that clock.
# Reading the wall clock instead leaves a race: the API takes its own "now"
# microseconds after the test does, so a month or year boundary crossed in between
# makes the two disagree. The pin below removes that whole class of flakiness and
# lets the assertions use literal expected lists.
# app.routers.statistics is in the list for the two clocks in that module,
# app/routers/statistics.py:52 inside get_gamification and :127 for pages-per-day.
# Neither is reached by a test in this file today, while the clock /api/statistics
# actually uses is app/services/statistics.py:593. The entry is forward-looking: it
# keeps a later gamification or pages-per-day test from pinning one clock only.
_STATISTICS_CLOCK_MODULES = ("app.services.statistics", "app.routers.statistics")


def _pin_clock(
    monkeypatch: MonkeyPatch,
    instant: datetime,
    modules: tuple[str, ...] = _STATISTICS_CLOCK_MODULES,
) -> None:
    """Make ``datetime.now()`` return *instant* inside *modules*, and nowhere else.

    Each module resolves ``datetime`` in its own globals at call time, so replacing
    that single name redirects ``datetime.now(tz)``. Through the patched name the
    constructors, ``combine`` and ``fromisoformat`` keep their semantics, but they
    return instances of the subclass, and so do ``.replace()`` results and
    ``datetime - timedelta``. That is safe here because every value that reaches SQL
    goes through the SQLAlchemy bind processors and ``UtcDateTime``, see
    app/models.py:28-32, which reduce any datetime to naive UTC whatever its class.

    Tests that seed rows through the API also pass ``app.time_utils``, because its
    ``utcnow`` (app/time_utils.py:6) does more than back the ``created_at``
    default_factory. It is also the clock behind the API's future-date rejection:
    app/routers/books.py:51 imports it, :65-67 wraps it as ``_utcnow``, :106 reads it
    inside ``_validate_dates`` and :113 raises the 422 "Date cannot be in the
    future.", and behind the auto-fill of ``date_started`` and ``date_finished`` at
    :97 and :101. Pinning that module therefore puts request-time validation on the
    pinned clock as well, so a test that pins a clock earlier than its own seed dates
    gets a 422 rather than an obvious clock error. The pin is load-bearing only when
    an expectation depends on a timestamp stamped during the request: two tests below
    seed through the API without pinning ``app.time_utils`` and one pins it without
    needing it.
    """
    # A naive instant means system local time to the astimezone call in ``now``
    # below, which would give a wrong month with no error at all.
    assert instant.tzinfo is not None, "_pin_clock needs a timezone-aware instant"

    class PinnedDatetime(datetime):
        """datetime whose only change is a fixed ``now``."""

        @classmethod
        def now(cls, tz=None):
            return instant if tz is None else instant.astimezone(tz)

    for module_name in modules:
        monkeypatch.setattr(importlib.import_module(module_name), "datetime", PinnedDatetime)


def test_statistics_requires_auth(client: Any) -> None:
    client.headers.pop("X-API-Key")
    resp = client.get("/api/statistics")
    assert resp.status_code == 401


def test_statistics_empty_library(client: Any) -> None:
    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    data = resp.json()
    assert data["total_books"] == 0
    assert data["total_authors"] == 0
    assert data["avg_books_per_month"] is None
    assert data["busiest_month"] is None
    assert data["avg_page_count"] is None
    assert data["most_popular_language"] is None
    assert data["status_distribution"] == {
        "want_to_read": 0,
        "currently_reading": 0,
        "read": 0,
        "did_not_finish": 0,
    }
    assert data["acquisition_status_distribution"] == {
        "owned": 0,
        "borrowed": 0,
        "digital_access": 0,
        "to_acquire": 0,
        "not_owned_anymore": 0,
    }
    assert data["page_buckets"] == {"pages_to_read": 0, "pages_read": 0, "pages_wasted": 0}
    assert data["pages_read_per_month"] == []
    assert data["books_finished_per_month"] == []
    assert data["books_finished_per_year"] == []
    assert data["top_authors"] == []


def test_statistics_core_metrics_and_distributions(client: Any, monkeypatch: MonkeyPatch) -> None:
    # Pinned to a month ahead of every seeded finish month, so the literal lists
    # below still prove that the response runs up to the current month, including a
    # trailing year with a zero count. The seeded progress rows are stamped with the
    # same instant (app.time_utils backs the created_at default), so their 20 pages
    # land in the pinned current month, 2027-01.
    _pin_clock(
        monkeypatch,
        datetime(2027, 1, 15, 12, 0, tzinfo=timezone.utc),
        _STATISTICS_CLOCK_MODULES + ("app.time_utils",),
    )
    _create_book(
        client, title="Read Jan 1", author="Author A", cover_url="/api/covers/a1.jpg",
        page_count=100, language="EN", reading_status="read",
        date_started="2026-01-10T10:00:00Z",
        date_finished="2026-01-10T10:00:00Z",
    )
    _create_book(
        client, title="Read Jan 2", author="Author A", cover_url="/api/covers/a2.jpg",
        page_count=200, language="EN", reading_status="read",
        date_started="2026-01-15T10:00:00Z",
        date_finished="2026-01-15T10:00:00Z",
    )
    _create_book(
        client, title="Read Mar", author="Author B",
        page_count=300, language="DE", reading_status="read",
        date_started="2026-03-01T10:00:00Z",
        date_finished="2026-03-01T10:00:00Z",
    )
    _create_book(client, title="Want", author="Author B", page_count=120, language="EN", reading_status="want_to_read")
    dnf = _create_book(client, title="DNF", author="Author A", language="FR", reading_status="did_not_finish")

    client.post(f"/api/books/{dnf['id']}/progress", json={"page": 40})
    client.post(f"/api/books/{dnf['id']}/progress", json={"page": 60})

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    data = resp.json()
    assert data["avg_books_per_month"] == 1.5
    assert data["total_books"] == 5
    assert data["total_authors"] == 2
    assert data["busiest_month"] == "2026-01"
    assert data["busiest_month_count"] == 2
    assert data["avg_page_count"] == 164.0
    assert data["most_popular_language"] == "EN"
    assert data["most_popular_language_count"] == 3
    assert data["status_distribution"] == {
        "want_to_read": 1, "currently_reading": 0, "read": 3, "did_not_finish": 1,
    }
    assert data["page_buckets"] == {"pages_to_read": 120, "pages_read": 600, "pages_wasted": 60}
    months_through_current = [
        "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07",
        "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01",
    ]
    assert data["books_finished_per_month"] == [
        {"month": m, "count": 2 if m == "2026-01" else 1 if m == "2026-03" else 0}
        for m in months_through_current
    ]
    assert data["pages_read_per_month"] == [
        {"month": m, "pages": 300 if m == "2026-01" else 300 if m == "2026-03" else 20 if m == "2027-01" else 0}
        for m in months_through_current
    ]
    assert data["books_finished_per_year"] == [
        {"year": 2026, "count": 3}, {"year": 2027, "count": 0},
    ]
    assert len(data["top_authors"]) == 2
    assert data["top_authors"][0]["author"] == "Author A"
    assert data["top_authors"][0]["book_count"] == 3
    top_a_cover_urls = [cover["cover_url"] for cover in data["top_authors"][0]["covers"]]
    assert "/api/covers/a1.jpg" in top_a_cover_urls
    assert "/api/covers/a2.jpg" in top_a_cover_urls
    assert data["top_authors"][1]["author"] == "Author B"
    assert data["top_authors"][1]["book_count"] == 2


def test_statistics_acquisition_status_distribution(client: Any) -> None:
    _create_book(client, title="Owned 1", acquisition_status="owned")
    _create_book(client, title="Owned 2", acquisition_status="owned")
    _create_book(client, title="Borrowed 1", acquisition_status="borrowed")
    _create_book(client, title="Digital 1", acquisition_status="digital_access")
    _create_book(client, title="To Acquire 1", acquisition_status="to_acquire")
    _create_book(client, title="Sold 1", reading_status="read", acquisition_status="not_owned_anymore")

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    data = resp.json()
    assert data["acquisition_status_distribution"] == {
        "owned": 2,
        "borrowed": 1,
        "digital_access": 1,
        "to_acquire": 1,
        "not_owned_anymore": 1,
    }


def test_statistics_acquisition_status_defaults_to_owned(client: Any) -> None:
    _create_book(client, title="Default 1")
    _create_book(client, title="Default 2")
    _create_book(client, title="Borrowed 1", acquisition_status="borrowed")

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    data = resp.json()
    assert data["acquisition_status_distribution"] == {
        "owned": 2,
        "borrowed": 1,
        "digital_access": 0,
        "to_acquire": 0,
        "not_owned_anymore": 0,
    }


def test_statistics_top_authors_limit_and_tiebreaker(client: Any) -> None:
    _create_book(client, title="A1", author="Author Z", reading_status="read")
    _create_book(client, title="A2", author="Author Z", reading_status="read")
    _create_book(client, title="B1", author="Author A", reading_status="read")
    _create_book(client, title="B2", author="Author A", reading_status="read")
    _create_book(client, title="C1", author="Author B", reading_status="read")
    _create_book(client, title="D1", author="Author C", reading_status="read")

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    top_authors = resp.json()["top_authors"]
    assert len(top_authors) == 3
    assert [entry["author"] for entry in top_authors] == ["Author A", "Author Z", "Author B"]


def test_statistics_top_authors_cover_limit(client: Any) -> None:
    author = "Author Covers"
    for idx in range(1, 8):
        _create_book(client, title=f"Cover {idx}", author=author,
                     cover_url=f"/api/covers/{idx}.jpg", reading_status="read")

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    top_authors = resp.json()["top_authors"]
    assert top_authors[0]["author"] == author
    assert len(top_authors[0]["covers"]) == 5


def test_statistics_top_authors_no_covers(client: Any) -> None:
    _create_book(client, title="No Cover 1", author="No Cover Author", reading_status="read")
    _create_book(client, title="No Cover 2", author="No Cover Author", reading_status="read")

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    top_authors = resp.json()["top_authors"]
    assert top_authors[0]["author"] == "No Cover Author"
    assert len(top_authors[0]["covers"]) == 2
    assert all(c["cover_url"] is None for c in top_authors[0]["covers"])


def test_statistics_timezone_month_bucketing(
    client: Any, session: Session, monkeypatch: MonkeyPatch
) -> None:
    settings = session.exec(select(UserSettings)).first()
    assert settings is not None
    settings.timezone = "America/New_York"
    session.add(settings)
    session.commit()
    # Two guards live in this test and they read different things. The bucket label
    # comes from the zone alone, _month_key uses tz: 2026-05-01T03:00Z is
    # 2026-04-30 in New York, so the count has to land on 2026-04 rather than 2026-05.
    # The end of the month list comes from the statistics clock, current_month_key
    # from datetime.now(tz) in app/services/statistics.py. That second guard is the
    # reason for pinning. With a live datetime.now in the test, UTC and New York
    # disagree about the current month only during the first hours of a month, so the
    # guard sleeps for most of the calendar, which is why the bug only showed up on
    # 2027-01-01, CI run 53062060789, a date that happened to supply the
    # disagreement. Pinning to 2027-01-01T02:00Z bakes the disagreement into the test
    # instead of borrowing it from the date the suite happens to run on: that instant
    # is 2026-12-31T21:00 in New York, so UTC reads January 2027 while the user's
    # zone reads December 2026, whatever today is.
    _pin_clock(
        monkeypatch,
        datetime(2027, 1, 1, 2, 0, tzinfo=timezone.utc),
        _STATISTICS_CLOCK_MODULES + ("app.time_utils",),
    )

    _create_book(client, title="Boundary", reading_status="read",
                 page_count=222, date_started="2026-05-01T03:00:00Z", date_finished="2026-05-01T03:00:00Z")

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    data = resp.json()
    months_through_local_now = [
        "2026-04", "2026-05", "2026-06", "2026-07", "2026-08",
        "2026-09", "2026-10", "2026-11", "2026-12",
    ]
    assert data["books_finished_per_month"] == [
        {"month": m, "count": 1 if m == "2026-04" else 0} for m in months_through_local_now
    ]
    assert data["pages_read_per_month"] == [
        {"month": m, "pages": 222 if m == "2026-04" else 0} for m in months_through_local_now
    ]


def test_statistics_pages_wasted_ignores_non_dnf(client: Any) -> None:
    read = _create_book(client, title="Read", reading_status="read")
    dnf = _create_book(client, title="DNF", reading_status="did_not_finish")
    client.post(f"/api/books/{read['id']}/progress", json={"page": 90})
    client.post(f"/api/books/{dnf['id']}/progress", json={"page": 33})

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    assert resp.json()["page_buckets"]["pages_wasted"] == 33


def test_statistics_invalid_timezone_falls_back_to_utc(
    client: Any, session: Session, monkeypatch: MonkeyPatch,
) -> None:
    settings = session.exec(select(UserSettings)).first()
    assert settings is not None
    settings.timezone = "Mars/OlympusMons"
    session.add(settings)
    session.commit()
    # Pinned one month ahead of the seeded finish month, so the two month buckets
    # below are literal while still proving the list reaches the current month.
    _pin_clock(monkeypatch, datetime(2026, 6, 15, 12, 0, tzinfo=timezone.utc))

    _create_book(client, title="UTC fallback", reading_status="read",
                 page_count=111, date_finished="2026-05-01T00:30:00Z")

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    data = resp.json()
    assert data["books_finished_per_month"] == [
        {"month": "2026-05", "count": 1}, {"month": "2026-06", "count": 0},
    ]


def test_pages_per_day_fallback_books_without_progress(client: Any) -> None:
    """Books marked read with start/finish dates but no progress entries contribute via fallback."""
    _create_book(client, title="Fallback Book", reading_status="read",
                 page_count=300, date_started="2026-05-01T10:00:00Z",
                 date_finished="2026-05-03T10:00:00Z")

    resp = client.get("/api/statistics/pages-per-day?days=730")
    assert resp.status_code == 200
    data = resp.json()["data"]
    dates = {row["date"]: row["pages"] for row in data}
    assert dates.get("2026-05-01") == 100
    assert dates.get("2026-05-02") == 100
    assert dates.get("2026-05-03") == 100


def test_pages_per_day_skips_books_missing_dates_or_pages(client: Any) -> None:
    """Books without date_started, date_finished, or page_count should be skipped in fallback."""
    _create_book(client, title="No Dates", reading_status="read", page_count=100)
    _create_book(client, title="No Pages", reading_status="read",
                 page_count=0,
                 date_started="2026-05-01T10:00:00Z", date_finished="2026-05-02T10:00:00Z")

    resp = client.get("/api/statistics/pages-per-day?days=730")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert len(data) == 0


def test_pages_per_day_skips_inverted_date_range(client: Any, session: Session) -> None:
    """Books with date_finished < date_started should be skipped."""
    book = Book(
        title="Inverted Dates", reading_status="read", page_count=100,
        date_started=datetime(2026, 5, 3, 10, 0, tzinfo=timezone.utc),
        date_finished=datetime(2026, 5, 1, 10, 0, tzinfo=timezone.utc),
        user_id=1,
    )
    session.add(book)
    session.commit()

    resp = client.get("/api/statistics/pages-per-day?days=730")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert len(data) == 0


def test_statistics_books_spanning_multiple_years(client: Any, monkeypatch: MonkeyPatch) -> None:
    """Books finished across year boundaries should trigger month/year rollover logic."""
    # Pinned to mid January 2027 so the expected month list is a literal that spans
    # two year boundaries (2025-12 to 2026-01 in the data, and 2026-12 to 2027-01 in
    # the trailing run of empty buckets up to the current month).
    _pin_clock(monkeypatch, datetime(2027, 1, 15, 12, 0, tzinfo=timezone.utc))
    _create_book(client, title="Dec Book", reading_status="read",
                 page_count=100, date_finished="2025-12-15T10:00:00Z")
    _create_book(client, title="Jan Book", reading_status="read",
                 page_count=200, date_finished="2026-01-10T10:00:00Z")

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    data = resp.json()
    months_through_current = [
        "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
        "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01",
    ]
    assert data["books_finished_per_month"] == [
        {"month": m, "count": 1 if m in ("2025-12", "2026-01") else 0} for m in months_through_current
    ]
    assert data["books_finished_per_year"] == [
        {"year": 2025, "count": 1}, {"year": 2026, "count": 1}, {"year": 2027, "count": 0},
    ]


def test_pages_per_day_counts_single_log_when_started_and_finished_same_day(client: Any, session: Session) -> None:
    date_iso = "2026-05-01T10:00:00Z"
    created = _create_book(client, title="Same-day single log", reading_status="read",
                           page_count=250, date_started=date_iso, date_finished=date_iso)

    book = session.get(Book, created["id"])
    assert book is not None
    assert book.id is not None
    assert book.user_id is not None
    session.add(ReadingProgress(
        book_id=book.id, user_id=book.user_id, page=250,
        created_at=datetime(2026, 5, 1, 10, 0, tzinfo=timezone.utc),
    ))
    session.commit()

    resp = client.get("/api/statistics/pages-per-day?days=730")
    assert resp.status_code == 200
    data = resp.json()["data"]
    target = next((row for row in data if row["date"] == "2026-05-01"), None)
    assert target is not None
    assert target["pages"] == 250


# ── Direct unit tests for _extract_book_level_daily_pages edge cases ───────────


def test_extract_book_level_skips_books_with_missing_fields() -> None:
    """Books without date_started, date_finished or page_count are skipped."""
    book = Book(
        title="Incomplete", reading_status=ReadingStatus.read,
        date_started=None, date_finished=None, page_count=None, user_id=1,  # ty: ignore[invalid-argument-type]
    )
    result = _extract_book_level_daily_pages([book], ZoneInfo("UTC"))
    assert result == Counter()


def test_extract_book_level_skips_non_positive_total_days() -> None:
    """total_days <= 0 should cause the book to be skipped."""
    class FakeDateTime:
        def __lt__(self, other: object) -> bool:
            return False

        def __sub__(self, other: object) -> MagicMock:
            mock_delta = MagicMock()
            mock_delta.days = -1
            return mock_delta

    book = MagicMock()
    book.date_started = FakeDateTime()
    book.date_finished = FakeDateTime()
    book.page_count = 100

    result = _extract_book_level_daily_pages([book], ZoneInfo("UTC"))
    assert result == Counter()


# ── Window clamping tests ────────────────────────────────────────────────


def test_clamp_window_entirely_before() -> None:
    from app.services.statistics import _clamp_window

    start = datetime(2025, 1, 1, tzinfo=timezone.utc)
    end = datetime(2025, 1, 5, tzinfo=timezone.utc)
    window_start = datetime(2025, 1, 10, tzinfo=timezone.utc)
    window_end = datetime(2025, 1, 20, tzinfo=timezone.utc)
    assert _clamp_window(start, end, window_start, window_end) == (None, None)


def test_clamp_window_start_before_window() -> None:
    from app.services.statistics import _clamp_window

    start = datetime(2025, 1, 5, tzinfo=timezone.utc)
    end = datetime(2025, 1, 15, tzinfo=timezone.utc)
    window_start = datetime(2025, 1, 10, tzinfo=timezone.utc)
    window_end = datetime(2025, 1, 20, tzinfo=timezone.utc)
    result = _clamp_window(start, end, window_start, window_end)
    assert result[0] == window_start
    assert result[1] == end


def test_clamp_window_entirely_after() -> None:
    from app.services.statistics import _clamp_window

    start = datetime(2025, 1, 25, tzinfo=timezone.utc)
    end = datetime(2025, 1, 30, tzinfo=timezone.utc)
    window_start = datetime(2025, 1, 10, tzinfo=timezone.utc)
    window_end = datetime(2025, 1, 20, tzinfo=timezone.utc)
    assert _clamp_window(start, end, window_start, window_end) == (None, None)


def test_clamp_window_end_after_window() -> None:
    from app.services.statistics import _clamp_window

    start = datetime(2025, 1, 15, tzinfo=timezone.utc)
    end = datetime(2025, 1, 25, tzinfo=timezone.utc)
    window_start = datetime(2025, 1, 10, tzinfo=timezone.utc)
    window_end = datetime(2025, 1, 20, tzinfo=timezone.utc)
    result = _clamp_window(start, end, window_start, window_end)
    assert result[0] == start
    assert result[1] == window_end


# ── Virtual entry skip for read books without date_finished ──────────────


def test_pages_per_day_skips_virtual_entry_for_read_without_date_finished(client: Any, session: Session) -> None:
    book = Book(
        title="Read No Finish",
        reading_status=ReadingStatus.read,
        page_count=100,
        date_started=datetime(2026, 1, 1, 10, 0, tzinfo=timezone.utc),
        date_finished=None,
        user_id=1,
    )
    session.add(book)
    session.commit()
    session.refresh(book)
    assert book.id is not None

    session.add(
        ReadingProgress(
            book_id=book.id,
            user_id=1,
            page=100,
            created_at=datetime(2026, 1, 5, 10, 0, tzinfo=timezone.utc),
        )
    )
    session.commit()

    resp = client.get("/api/statistics/pages-per-day?days=730")
    assert resp.status_code == 200
    dates = {row["date"]: row["pages"] for row in resp.json()["data"]}
    assert dates.get("2026-01-01") is None
    assert dates.get("2026-01-05") is None


def test_statistics_skips_virtual_entry_for_read_without_date_finished(client: Any, session: Session) -> None:
    book = Book(
        title="Read No Finish",
        reading_status=ReadingStatus.read,
        page_count=100,
        date_started=datetime(2026, 1, 1, 10, 0, tzinfo=timezone.utc),
        date_finished=None,
        user_id=1,
    )
    session.add(book)
    session.commit()
    session.refresh(book)
    assert book.id is not None

    session.add(
        ReadingProgress(
            book_id=book.id,
            user_id=1,
            page=100,
            created_at=datetime(2026, 1, 5, 10, 0, tzinfo=timezone.utc),
        )
    )
    session.commit()

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    assert all(m["pages"] == 0 for m in resp.json()["pages_read_per_month"])


def test_statistics_includes_virtual_entry_for_non_read_book_with_progress(client: Any, session: Session) -> None:
    book = Book(
        title="Currently Reading",
        reading_status=ReadingStatus.currently_reading,
        page_count=100,
        date_started=datetime(2026, 1, 1, 10, 0, tzinfo=timezone.utc),
        date_finished=None,
        user_id=1,
    )
    session.add(book)
    session.commit()
    session.refresh(book)
    assert book.id is not None

    session.add(
        ReadingProgress(
            book_id=book.id,
            user_id=1,
            page=50,
            created_at=datetime(2026, 1, 5, 10, 0, tzinfo=timezone.utc),
        )
    )
    session.commit()

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    pages_by_month = {m["month"]: m["pages"] for m in resp.json()["pages_read_per_month"]}
    assert pages_by_month.get("2026-01") == 50


# ── _compute_pages_per_month edge cases ──────────────────────────────────


def test_compute_pages_per_month_skips_non_positive_delta() -> None:
    from app.services.statistics import _compute_pages_per_month_from_progress

    entries = [
        SimpleNamespace(book_id=1, page=100, created_at=datetime(2026, 1, 1, tzinfo=timezone.utc)),
        SimpleNamespace(book_id=1, page=50, created_at=datetime(2026, 1, 2, tzinfo=timezone.utc)),
    ]
    result = _compute_pages_per_month_from_progress(entries, ZoneInfo("UTC"))
    assert result == {}


def test_compute_pages_per_month_skips_non_positive_day_diff(monkeypatch: MonkeyPatch) -> None:
    import builtins

    from app.services.statistics import _compute_pages_per_month_from_progress

    # Bypass internal sorting so we can feed prev/curr in the order needed.
    monkeypatch.setattr(builtins, "sorted", lambda iterable, **kwargs: list(iterable))

    entries = [
        SimpleNamespace(book_id=1, page=10, created_at=datetime(2026, 1, 2, 10, 0, tzinfo=timezone.utc)),
        SimpleNamespace(book_id=1, page=20, created_at=datetime(2026, 1, 2, 9, 0, tzinfo=timezone.utc)),
    ]
    result = _compute_pages_per_month_from_progress(entries, ZoneInfo("UTC"))
    assert result == {}


def test_compute_pages_per_month_from_books_skips_invalid() -> None:
    from app.services.statistics import _compute_pages_per_month_from_books

    books = [
        Book(id=1, title="No dates", reading_status=ReadingStatus.read, user_id=1),
        Book(
            id=2,
            title="Inverted",
            reading_status=ReadingStatus.read,
            user_id=1,
            date_started=datetime(2026, 1, 5, tzinfo=timezone.utc),
            date_finished=datetime(2026, 1, 1, tzinfo=timezone.utc),
            page_count=100,
        ),
    ]
    result = _compute_pages_per_month_from_books(books, ZoneInfo("UTC"))
    assert result == {}


def test_compute_pages_per_month_from_books_skips_non_positive_total_days() -> None:
    """total_days <= 0 should be skipped even when date_finished is not < date_started."""
    from app.services.statistics import _compute_pages_per_month_from_books

    class FakeDateTime:
        def __lt__(self, other: object) -> bool:
            return False

        def __sub__(self, other: object) -> MagicMock:
            mock_delta = MagicMock()
            mock_delta.days = -1
            return mock_delta

    book = MagicMock()
    book.date_started = FakeDateTime()
    book.date_finished = FakeDateTime()
    book.page_count = 100
    book.reading_status = ReadingStatus.read

    result = _compute_pages_per_month_from_books([book], ZoneInfo("UTC"))
    assert result == {}


# ── Window exclusion continue branches ───────────────────────────────────


def test_extract_progress_daily_pages_skips_outside_window() -> None:
    from app.services.statistics import _extract_progress_daily_pages

    entries = [
        SimpleNamespace(book_id=1, page=0, created_at=datetime(2025, 1, 1, tzinfo=timezone.utc)),
        SimpleNamespace(book_id=1, page=100, created_at=datetime(2025, 1, 5, tzinfo=timezone.utc)),
    ]
    result = _extract_progress_daily_pages(
        entries,
        ZoneInfo("UTC"),
        window_start=datetime(2026, 1, 1, tzinfo=timezone.utc),
        window_end=datetime(2026, 1, 10, tzinfo=timezone.utc),
    )
    assert result == {}


def test_extract_progress_daily_pages_splits_delta_across_calendar_days() -> None:
    """A delta spanning two calendar days must be split, even when the span is <24h."""
    from app.services.statistics import _extract_progress_daily_pages

    entries = [
        SimpleNamespace(book_id=1, page=202, created_at=datetime(2026, 9, 2, 21, 16, tzinfo=timezone.utc)),
        SimpleNamespace(book_id=1, page=320, created_at=datetime(2026, 9, 3, 20, 54, tzinfo=timezone.utc)),
    ]
    result = _extract_progress_daily_pages(entries, ZoneInfo("Europe/Berlin"))
    assert result == {"2026-09-02": 59.0, "2026-09-03": 59.0}


def test_extract_progress_daily_pages_keeps_last_day_of_partial_span() -> None:
    """The final calendar day must not be dropped when prev is later in the day than curr."""
    from app.services.statistics import _extract_progress_daily_pages

    entries = [
        SimpleNamespace(book_id=1, page=10, created_at=datetime(2026, 5, 1, 23, 0, tzinfo=timezone.utc)),
        SimpleNamespace(book_id=1, page=30, created_at=datetime(2026, 5, 2, 22, 0, tzinfo=timezone.utc)),
    ]
    result = _extract_progress_daily_pages(entries, ZoneInfo("UTC"))
    assert result == {"2026-05-01": 10.0, "2026-05-02": 10.0}


def test_extract_book_level_daily_pages_skips_outside_window() -> None:
    from app.services.statistics import _extract_book_level_daily_pages

    book = Book(
        title="Old",
        reading_status=ReadingStatus.read,
        user_id=1,
        page_count=100,
        date_started=datetime(2025, 1, 1, tzinfo=timezone.utc),
        date_finished=datetime(2025, 1, 5, tzinfo=timezone.utc),
    )
    result = _extract_book_level_daily_pages(
        [book],
        ZoneInfo("UTC"),
        window_start=datetime(2026, 1, 1, tzinfo=timezone.utc),
        window_end=datetime(2026, 1, 10, tzinfo=timezone.utc),
    )
    assert result == {}


def test_statistics_monthly_pages_clamp_to_selected_window() -> None:
    from app.services.statistics import _compute_pages_per_month_from_books

    book = Book(
        title="Windowed",
        reading_status=ReadingStatus.read,
        user_id=1,
        page_count=100,
        date_started=datetime(2026, 1, 1, tzinfo=timezone.utc),
        date_finished=datetime(2026, 1, 10, tzinfo=timezone.utc),
    )
    result = _compute_pages_per_month_from_books(
        [book],
        ZoneInfo("UTC"),
        datetime(2026, 1, 6),
        datetime(2026, 1, 10, 23, 59, 59),
    )
    assert result == {"2026-01": 50.0}


# ── Rating stats ─────────────────────────────────────────────────────────


def test_statistics_top_and_worst_rated_books(client: Any) -> None:
    _create_book(client, title="Best", author="A", reading_status="read", rating=5)
    _create_book(client, title="Good", author="A", reading_status="read", rating=4)
    _create_book(client, title="Okay", author="A", reading_status="read", rating=3)
    _create_book(client, title="Bad", author="A", reading_status="read", rating=2)

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    data = resp.json()
    assert data["books_with_rating"] == 4
    assert data["average_rating"] == 3.5
    assert [b["title"] for b in data["top_rated_books"]] == ["Best", "Good", "Okay", "Bad"]
    assert [b["title"] for b in data["worst_rated_books"]] == ["Bad", "Okay", "Good", "Best"]


def test_statistics_range_filters_finished_books(client: Any, monkeypatch: MonkeyPatch) -> None:
    # The "this_year" window is [start of the current year, now] in the user's zone
    # (app/services/statistics.py:593 takes the now, :148 turns it into the end of the
    # window and :150 into the start), and the settings fixture leaves timezone at the
    # model default "UTC" (app/models.py:351), so UTC anchors match the server window.
    # A plain day offset from "now" leaves that window during the first days of
    # January, which is how this test broke in CI, so both seed dates are anchored to
    # the window instead: the day before the start of the year is always outside it,
    # and the midpoint between that start and the instant is inside it. The clock is
    # pinned mid-year, so the midpoint sits strictly inside the window and the test
    # does not lean on the window filter's inclusive lower bound at
    # app/services/statistics.py:746. app.time_utils is pinned too because both books
    # are seeded through the API and request-time validation compares their dates with
    # utcnow (app/routers/books.py:106), so an unpinned validation clock can reject the
    # 2027 finish date as a future date.
    now = datetime(2027, 6, 15, 12, 0, tzinfo=timezone.utc)
    _pin_clock(monkeypatch, now, _STATISTICS_CLOCK_MODULES + ("app.time_utils",))
    year_start = datetime(now.year, 1, 1, tzinfo=timezone.utc)
    inside_finished = year_start + (now - year_start) / 2
    _create_book(
        client,
        title="Outside",
        reading_status="read",
        date_started=(year_start - timedelta(days=2)).isoformat(),
        date_finished=(year_start - timedelta(days=1)).isoformat(),
    )
    _create_book(
        client,
        title="Inside",
        reading_status="read",
        date_started=year_start.isoformat(),
        date_finished=inside_finished.isoformat(),
    )

    response = client.get("/api/statistics?range=this_year")
    assert response.status_code == 200
    data = response.json()
    assert sum(item["count"] for item in data["books_finished_per_month"]) == 1
    assert sum(item["count"] for item in data["books_finished_per_year"]) == 1


def test_statistics_calendar_range_windows() -> None:
    now = datetime(2026, 9, 13, 12, 0, tzinfo=timezone.utc)
    tz = ZoneInfo("UTC")

    this_year_start, this_year_end = _statistics_window(
        StatisticsRange.this_year, None, None, tz, now
    )
    assert this_year_start == datetime(2026, 1, 1)
    assert this_year_end == datetime(2026, 9, 13, 12, 0)

    last_year_start, last_year_end = _statistics_window(
        StatisticsRange.last_year, None, None, tz, now
    )
    assert last_year_start == datetime(2025, 1, 1)
    assert last_year_end == datetime(2025, 12, 31, 23, 59, 59, 999999)

    three_years_start, three_years_end = _statistics_window(
        StatisticsRange.three_years, None, None, tz, now
    )
    assert three_years_start == datetime(2024, 1, 1)
    assert three_years_end == datetime(2026, 9, 13, 12, 0)


def test_statistics_custom_range_and_validation(client: Any) -> None:
    _create_book(
        client,
        title="Included",
        reading_status="read",
        date_started="2026-01-01T00:00:00Z",
        date_finished="2026-02-01T00:00:00Z",
    )
    _create_book(
        client,
        title="Excluded",
        reading_status="read",
        date_started="2026-03-01T00:00:00Z",
        date_finished="2026-04-01T00:00:00Z",
    )

    response = client.get("/api/statistics?range=custom&from=2026-01-01&to=2026-02-28")
    assert response.status_code == 200
    assert sum(item["count"] for item in response.json()["books_finished_per_month"]) == 1

    assert client.get("/api/statistics?range=custom&from=2026-01-01").status_code == 400
    assert client.get("/api/statistics?range=custom&from=2026-03-01&to=2026-02-01").status_code == 400
    assert client.get("/api/statistics?range=alltime&from=2026-01-01&to=2026-02-01").status_code == 400
    assert client.get("/api/statistics?range=custom&from=1900-01-01&to=2026-02-01").status_code == 400


def test_statistics_decimal_rating_ordering_and_average(client: Any) -> None:
    _create_book(client, title="Whole", reading_status="read", rating=4)
    _create_book(client, title="Mid", reading_status="read", rating=4.3)
    _create_book(client, title="High", reading_status="read", rating=4.5)

    resp = client.get("/api/statistics")
    assert resp.status_code == 200
    data = resp.json()
    assert [b["title"] for b in data["top_rated_books"]] == ["High", "Mid", "Whole"]
    assert [b["rating"] for b in data["top_rated_books"]] == [4.5, 4.3, 4.0]
    assert [b["title"] for b in data["worst_rated_books"]] == ["Whole", "Mid", "High"]
    assert data["average_rating"] == 4.27
