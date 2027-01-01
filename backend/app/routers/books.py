"""Book CRUD, status transitions, suggestions, tag cloud, and dashboard quote endpoints."""

import logging
from datetime import datetime, timezone
from typing import Any, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
import sqlalchemy as sa
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, col, func, select

from app.auth import require_user
from app.config import settings
from app.database import get_session
from app.models import AcquisitionStatus, Author, Book, BookAuthor, BookReview, BookTag, Medium, ReadingProgress, ReadingSession, ReadingStatus, Tag, User, UserSettings
from app.routers._integrity import raise_integrity_conflict
from app.schemas import (
    BookCreate,
    BookIdListResponse,
    BookListResponse,
    BookRead,
    BookReviewRead,
    BookReviewWrite,
    BookUpdate,
    DashboardQuote,
    DateConflict,
    LibraryStats,
    StatusTransitionRequest,
    StatusTransitionResponse,
    SuggestionList,
    TagCloudEntry,
    TimelineSessionEntry,
    TimelineSessionListResponse,
)
from app.services.authors import (
    cleanup_orphan_authors,
    join_authors,
    load_authors_batch,
    resolve_authors_payload,
    sync_book_authors,
)
from app.services.cover_storage import (
    delete_cover_file,
    local_cover_filename,
)
from app.services.cover_import import import_cover_from_url, is_external_cover_url
from app.services.quote_cache import get_or_fetch_dashboard_quote
from app.services.reading_sessions import assign_read_numbers, create_initial_session, reconcile_book_sessions, session_counts
from app.services.search import _escape_like, apply_search_filter
from app.services.tags import build_book_read, cleanup_orphan_tags, load_tags_batch, sync_book_tags
from app.time_utils import utcnow

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/books", tags=["books"])

STATUS_DEFAULT_SORT_COLUMN: dict[ReadingStatus, object] = {
    ReadingStatus.want_to_read: Book.date_added,
    ReadingStatus.currently_reading: Book.date_started,
    ReadingStatus.read: Book.date_finished,
    ReadingStatus.did_not_finish: Book.date_started,
}


def _utcnow() -> datetime:
    """Return current UTC datetime (wrapper for testability)."""
    return utcnow()


def _reading_date_automation_settings(session: Session, user_id: int) -> tuple[bool, bool]:
    """Return start/finish date automation preferences, defaulting to enabled."""
    settings = session.exec(
        select(UserSettings).where(UserSettings.user_id == user_id)
    ).first()
    if settings is None:
        return True, True
    return settings.auto_set_date_started, settings.auto_set_date_finished


def _apply_status_transition_dates(
    book: Book,
    target_status: ReadingStatus,
    update_data: dict,
    skip_auto_date_started: bool = False,
    *,
    auto_set_date_started: bool = True,
    auto_set_date_finished: bool = True,
) -> None:
    """Auto-fill date_started / date_finished when transitioning to a new status."""
    if target_status == book.reading_status:
        return

    if target_status == ReadingStatus.currently_reading and auto_set_date_started:
        if skip_auto_date_started:
            update_data.setdefault("date_started", None)
        elif book.date_started is None and update_data.get("date_started") is None:
            update_data["date_started"] = _utcnow()

    if target_status in (ReadingStatus.read, ReadingStatus.did_not_finish) and auto_set_date_finished:
        if update_data.get("date_finished") is None:
            update_data["date_finished"] = _utcnow()


def _validate_dates(data: dict) -> None:
    """Validate that date fields are not in the future and are logically ordered."""
    now = _utcnow()
    for field in ("date_started", "date_finished"):
        val = data.get(field)
        if val is not None:
            if val.tzinfo is None:
                val = val.replace(tzinfo=timezone.utc)
            if val > now:
                raise HTTPException(status_code=422, detail="Date cannot be in the future.")
    ds = data.get("date_started")
    df = data.get("date_finished")
    if ds is not None and df is not None and ds.tzinfo is None:
        ds = ds.replace(tzinfo=timezone.utc)
    if df is not None and df.tzinfo is None:
        df = df.replace(tzinfo=timezone.utc)
    if ds is not None and df is not None and ds > df:
        raise HTTPException(status_code=422, detail="Start date cannot be after finish date.")


def _validate_date_finished_for_read(
    book: Book,
    update_data: dict,
    target_status: ReadingStatus,
    auto_set_date_finished: bool = True,
) -> None:
    """Ensure date_finished is not explicitly cleared while the book is read."""
    if "date_finished" not in update_data:
        return
    if update_data["date_finished"] is not None:
        return
    if book.date_finished is None:
        return
    if (
        auto_set_date_finished
        and book.reading_status == ReadingStatus.read
        and target_status == ReadingStatus.read
    ):
        raise HTTPException(status_code=422, detail="A finished book must have an end date. Change the status if you want to remove the finish date.")


def _normalize_language(language: str | None) -> str | None:
    """Normalize a language code to uppercase ISO 639-1, raising HTTP 422 on invalid input."""
    if language is None:
        return None
    normalized = language.strip().upper()
    if not normalized:
        return None
    if len(normalized) != 2 or not normalized.isalpha():
        raise HTTPException(status_code=422, detail="Language must be a 2-letter ISO code (for example: EN, DE, FR).")
    return normalized


def _build_book_read_with_tags(book: Book, tags_text: str | None, authors: list[str] | None = None) -> BookRead:
    """Build a BookRead from a Book model with pre-resolved tags and authors."""
    payload = book.model_dump()
    payload.pop("user_id", None)
    payload["tags"] = tags_text
    authors = authors or []
    payload["authors"] = authors
    payload["author"] = join_authors(authors)
    return BookRead.model_validate(payload)


def _apply_book_filters(
    base_statement,
    *,
    status: Optional[ReadingStatus],
    acquisition_status: Optional[AcquisitionStatus],
    medium: Optional[Medium],
    q: Optional[str],
    has_cover: Optional[bool],
    tag: Optional[str],
    exclude_tag: Optional[str],
    user_id: int,
) -> Any:
    """Apply the standard book filters to a base select statement."""
    if status is not None:
        base_statement = base_statement.where(Book.reading_status == status)

    if acquisition_status is not None:
        base_statement = base_statement.where(Book.acquisition_status == acquisition_status)

    if medium is not None:
        base_statement = base_statement.where(Book.medium == medium)

    if q:
        base_statement = apply_search_filter(base_statement, q, user_id)

    if has_cover is not None:
        if has_cover:
            base_statement = base_statement.where(col(Book.cover_url).is_not(None), Book.cover_url != "")
        else:
            base_statement = base_statement.where(
                sa.or_(col(Book.cover_url).is_(None), col(Book.cover_url) == "")
            )

    if tag:
        tag_ids = select(Tag.id).where(Tag.user_id == user_id, Tag.name == tag)
        matching = select(BookTag.book_id).where(col(BookTag.tag_id).in_(tag_ids))
        base_statement = base_statement.where(col(Book.id).in_(matching))

    if exclude_tag:
        tag_ids = select(Tag.id).where(Tag.user_id == user_id, Tag.name == exclude_tag)
        matching = select(BookTag.book_id).where(col(BookTag.tag_id).in_(tag_ids))
        base_statement = base_statement.where(~col(Book.id).in_(matching))

    return base_statement


@router.get("", response_model=BookListResponse)
def list_books(
    status: Optional[ReadingStatus] = Query(default=None),
    acquisition_status: Optional[AcquisitionStatus] = Query(default=None),
    medium: Optional[Medium] = Query(default=None),
    q: Optional[str] = Query(
        default=None,
        description=(
            "Search phrase. Use <field>:<value> to restrict a term to a single field "
            "(author, publisher, title, series, tag, language, possession, medium, rating, notes, description). "
            "The rating: prefix accepts exact values and comparisons (e.g. rating:>=4.5). "
            "Wrap multi-word values in double quotes (e.g. author:\"Marlen Haushofer\") and "
            "prefix any term with - to negate it (e.g. tag:cars -tag:audi)."
        ),
    ),
    has_cover: Optional[bool] = Query(default=None),
    tag: Optional[str] = Query(default=None, max_length=100, description="Only books carrying this exact tag"),
    exclude_tag: Optional[str] = Query(default=None, max_length=100, description="Only books without this exact tag"),
    sort: Literal["title", "date_added", "date_started", "date_finished", "rating", "series"] = Query(
        default="date_added"
    ),
    order: Literal["asc", "desc"] = Query(default="desc"),
    smart_sort: bool = Query(default=True),
    offset: int = Query(default=0, ge=0),
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> BookListResponse:
    """List books for the authenticated user with filtering, sorting, and pagination.

    ``smart_sort`` overrides *sort*/*order* when a status filter is active:
    want_to_read → date_added, currently_reading → date_started,
    read → date_finished, did_not_finish → date_started (all descending).
    """
    logger.debug(
        "list_books — status=%r acquisition=%r medium=%r q=%r sort=%s order=%s smart_sort=%s",
        status, acquisition_status, medium, q, sort, order, smart_sort,
    )
    assert current_user.id is not None
    base_statement = select(Book).where(Book.user_id == current_user.id)
    base_statement = _apply_book_filters(
        base_statement,
        status=status,
        acquisition_status=acquisition_status,
        medium=medium,
        q=q,
        has_cover=has_cover,
        tag=tag,
        exclude_tag=exclude_tag,
        user_id=current_user.id,
    )

    total = session.exec(
        select(func.count()).select_from(base_statement.subquery())
    ).one()

    series_sort_applied = False
    if smart_sort and status is not None:
        sort_col = STATUS_DEFAULT_SORT_COLUMN[status]
        sort_order = "desc"
    elif sort == "series":
        series_sort_applied = True
        primary = col(Book.series).desc() if order == "desc" else col(Book.series).asc()
        statement = base_statement.order_by(
            primary.nullslast(),
            col(Book.volume_number).asc().nullslast(),
            col(Book.id).asc(),
        ).offset(offset)
    elif sort == "rating":
        sort_col = Book.rating
        sort_order = order
    elif sort == "date_started":
        sort_col = Book.date_started
        sort_order = order
    elif sort == "date_finished":
        sort_col = Book.date_finished
        sort_order = order
    elif sort == "title":
        sort_col = Book.title
        sort_order = order
    else:
        sort_col = Book.date_added
        sort_order = order

    if not series_sort_applied:
        sort_expression = col(sort_col).desc() if sort_order == "desc" else col(sort_col).asc()
        if sort_col in (Book.date_started, Book.date_finished):
            sort_expression = sort_expression.nullslast()

        statement = base_statement.order_by(sort_expression).offset(offset)
    if limit is not None:
        statement = statement.limit(limit)

    books = list(session.exec(statement).all())
    logger.debug("list_books — returning %d/%d book(s)", len(books), total)
    book_ids = [b.id for b in books if b.id is not None]
    book_tags_map = load_tags_batch(session, book_ids) if book_ids else {}
    book_authors_map = load_authors_batch(session, book_ids) if book_ids else {}
    session_counts_map = session_counts(session, book_ids) if book_ids else {}
    book_reads: list[BookRead] = []
    for book in books:
        assert book.id is not None
        counts = session_counts_map.get(book.id, {})
        book_read = _build_book_read_with_tags(
            book, book_tags_map.get(book.id), book_authors_map.get(book.id)
        )
        book_read.session_count = counts.get("session_count", 0)
        book_read.read_count = counts.get("read_count", 0)
        book_reads.append(book_read)
    return BookListResponse(
        books=book_reads,
        total=total,
    )


@router.get("/ids", response_model=BookIdListResponse)
def list_book_ids(
    status: Optional[ReadingStatus] = Query(default=None),
    acquisition_status: Optional[AcquisitionStatus] = Query(default=None),
    medium: Optional[Medium] = Query(default=None),
    q: Optional[str] = Query(default=None),
    has_cover: Optional[bool] = Query(default=None),
    tag: Optional[str] = Query(default=None),
    exclude_tag: Optional[str] = Query(default=None),
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> BookIdListResponse:
    """Return the IDs of all books matching the given filters (no pagination)."""
    assert current_user.id is not None
    base_statement = select(Book.id).where(Book.user_id == current_user.id)
    base_statement = _apply_book_filters(
        base_statement,
        status=status,
        acquisition_status=acquisition_status,
        medium=medium,
        q=q,
        has_cover=has_cover,
        tag=tag,
        exclude_tag=exclude_tag,
        user_id=current_user.id,
    )
    base_statement = base_statement.order_by(Book.title.asc())
    rows = session.exec(base_statement).all()
    ids = []
    for r in rows:
        val = r[0] if isinstance(r, tuple) else r
        if val is not None:
            ids.append(val)
    total = len(ids)
    return BookIdListResponse(ids=ids, total=total)


@router.get("/stats", response_model=LibraryStats)
def get_library_stats(
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> LibraryStats:
    """Return aggregate library statistics for the authenticated user."""
    total_books = session.exec(
        select(func.count()).select_from(Book).where(Book.user_id == current_user.id)
    ).one()
    books_read = session.exec(
        select(func.count()).select_from(Book).where(
            Book.user_id == current_user.id,
            Book.reading_status == ReadingStatus.read,
        )
    ).one()
    books_reading = session.exec(
        select(func.count()).select_from(Book).where(
            Book.user_id == current_user.id,
            Book.reading_status == ReadingStatus.currently_reading,
        )
    ).one()
    books_want_to_read = session.exec(
        select(func.count()).select_from(Book).where(
            Book.user_id == current_user.id,
            Book.reading_status == ReadingStatus.want_to_read,
        )
    ).one()
    books_did_not_finish = session.exec(
        select(func.count()).select_from(Book).where(
            Book.user_id == current_user.id,
            Book.reading_status == ReadingStatus.did_not_finish,
        )
    ).one()

    return LibraryStats(
        total_books=total_books,
        books_read=books_read,
        books_reading=books_reading,
        books_want_to_read=books_want_to_read,
        books_did_not_finish=books_did_not_finish,
    )


@router.get("/dashboard-quote", response_model=DashboardQuote | None)
async def get_dashboard_quote(
    current_user: User = Depends(require_user),
) -> DashboardQuote | None:
    """Return the cached dashboard quote or fetch a fresh one.

    Raises HTTP 503 if the feature is disabled.
    """
    if not settings.dashboard_quote_enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Dashboard quote feature is disabled",
        )

    return await get_or_fetch_dashboard_quote()


@router.get("/tags/cloud", response_model=List[TagCloudEntry])
def get_tag_cloud(
    limit: int = Query(default=20, ge=1, le=100),
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> List[TagCloudEntry]:
    """Return tags sorted by usage count (descending) for the authenticated user."""
    count_label = func.count(col(BookTag.book_id)).label("cnt")
    rows = session.exec(
        select(Tag.name, count_label)
        .join(BookTag, col(BookTag.tag_id) == col(Tag.id))
        .where(Tag.user_id == current_user.id)
        .group_by(col(Tag.id))
        .order_by(count_label.desc(), col(Tag.name).asc())
        .limit(limit)
    ).all()
    return [TagCloudEntry(tag=name, count=count) for name, count in rows]


def _suggest_field(
    session: Session,
    user_id: int,
    column: str,
    q: str,
    limit: int,
) -> list[str]:
    """Return distinct values for a Book column matching the query."""
    if not q.strip():
        return []
    pattern = f"%{_escape_like(q)}%"
    column_expr = getattr(Book, column)
    rows = session.exec(
        select(column_expr)
        .where(
            Book.user_id == user_id,
            column_expr.isnot(None),
            column_expr.ilike(pattern, escape="\\"),
        )
        .distinct()
        .order_by(column_expr)
        .limit(limit)
    ).all()
    return list(rows)


@router.get("/suggestions/authors", response_model=SuggestionList)
def suggest_authors(
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=10, ge=1, le=50),
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> SuggestionList:
    """Autocomplete author names from the user's existing authors."""
    assert current_user.id is not None
    if not q.strip():
        return SuggestionList(suggestions=[])
    pattern = f"%{_escape_like(q)}%"
    rows = session.exec(
        select(Author.name)
        .where(
            Author.user_id == current_user.id,
            col(Author.name).ilike(pattern, escape="\\"),
        )
        .distinct()
        .order_by(Author.name)
        .limit(limit)
    ).all()
    return SuggestionList(suggestions=list(rows))


@router.get("/suggestions/publishers", response_model=SuggestionList)
def suggest_publishers(
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=10, ge=1, le=50),
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> SuggestionList:
    """Autocomplete publisher names from the user's existing books."""
    assert current_user.id is not None
    suggestions = _suggest_field(session, current_user.id, "publisher", q, limit)
    return SuggestionList(suggestions=suggestions)


@router.get("/suggestions/tags", response_model=SuggestionList)
def suggest_tags(
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=10, ge=1, le=50),
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> SuggestionList:
    """Autocomplete tag names from the user's existing tags."""
    if not q.strip():
        return SuggestionList(suggestions=[])
    pattern = f"%{q}%"
    rows = session.exec(
        select(Tag.name)
        .where(
            Tag.user_id == current_user.id,
            col(Tag.name).ilike(pattern),
        )
        .distinct()
        .order_by(Tag.name)
        .limit(limit)
    ).all()
    return SuggestionList(suggestions=list(rows))


@router.post("", response_model=BookRead, status_code=201)
async def create_book(
    book_in: BookCreate,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> BookRead:
    """Create a new book, downloading the cover if an external URL is provided."""
    logger.debug("create_book — title=%r", book_in.title)
    assert current_user.id is not None

    cover_url = book_in.cover_url
    if is_external_cover_url(cover_url):
        filename = await import_cover_from_url(
            cover_url or "",
            settings.covers_dir,
            current_user.id,
            settings.cover_import_timeout_seconds,
        )
        if filename:
            cover_url = f"/api/covers/{filename}"
            logger.debug("create_book — downloaded cover → %s", cover_url)
        else:
            logger.warning("Cover download failed or invalid for %s — skipping cover during creation", cover_url)
            cover_url = None

    book_data = book_in.model_dump()
    book_data["language"] = _normalize_language(book_data.get("language"))
    book_data["cover_url"] = cover_url
    book_data.pop("tags", None)
    book_data.pop("author", None)
    book_data.pop("authors", None)
    book_data["user_id"] = current_user.id
    _validate_dates(book_data)
    book = Book.model_validate(book_data)
    session.add(book)
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise_integrity_conflict(exc)
    sync_book_tags(session, current_user.id, book.id or 0, book_in.tags)
    names = resolve_authors_payload(book_in.author, book_in.authors) or []
    sync_book_authors(session, current_user.id, book.id or 0, names)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise_integrity_conflict(exc)
    session.refresh(book)
    create_initial_session(session, book)
    session.commit()
    logger.info("Created book: %r (id=%s)", book.title, book.id)
    return build_book_read(session, book)


@router.get("/sessions", response_model=TimelineSessionListResponse)
def list_completed_sessions(
    limit: int = Query(default=40, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> TimelineSessionListResponse:
    """Return completed reads (sessions) across the user's books, newest first.

    Mounted here (in the books router, before ``/{book_id}``) so that the
    account-level path ``/api/books/sessions`` always resolves to this handler
    instead of being captured by the ``/{book_id}`` route, which would try to
    parse ``"sessions"`` as an int and return 422. Do not move this route
    below ``get_book``.
    """
    total = session.exec(
        select(func.count()).select_from(ReadingSession).where(
            ReadingSession.user_id == current_user.id,
            ReadingSession.status == ReadingStatus.read,
            col(ReadingSession.date_finished).is_not(None),
        )
    ).one()

    page_rows = session.exec(
        select(ReadingSession, Book)
        .join(Book, col(Book.id) == col(ReadingSession.book_id))
        .where(
            ReadingSession.user_id == current_user.id,
            ReadingSession.status == ReadingStatus.read,
            col(ReadingSession.date_finished).is_not(None),
        )
        .order_by(col(ReadingSession.date_finished).desc())
        .offset(offset)
        .limit(limit)
    ).all()

    page_book_ids = list({rs.book_id for rs, _ in page_rows})
    all_rows = (
        session.exec(
            select(ReadingSession).where(
                ReadingSession.user_id == current_user.id,
                ReadingSession.status == ReadingStatus.read,
                col(ReadingSession.date_finished).is_not(None),
                col(ReadingSession.book_id).in_(page_book_ids),
            )
        ).all()
        if page_book_ids
        else []
    )
    per_book: dict[int, list[ReadingSession]] = {}
    for rs in all_rows:
        per_book.setdefault(rs.book_id, []).append(rs)
    authors_map = load_authors_batch(session, page_book_ids)
    read_numbers_by_book = {
        book_id: assign_read_numbers(s_list) for book_id, s_list in per_book.items()
    }

    result: list[TimelineSessionEntry] = []
    for rs, book in page_rows:
        read_number = read_numbers_by_book.get(rs.book_id, {}).get(rs.id)
        authors = authors_map.get(book.id, [])
        result.append(
            TimelineSessionEntry(
                session_id=rs.id or 0,
                book_id=book.id or 0,
                title=book.title,
                author=join_authors(authors),
                authors=authors,
                cover_url=book.cover_url,
                rating=book.rating,
                page_count=book.page_count,
                date_finished=rs.date_finished,
                read_number=read_number,
                is_reread=read_number is not None and read_number >= 2,
            )
        )
    return TimelineSessionListResponse(entries=result, total=total)


@router.get("/{book_id}", response_model=BookRead)
def get_book(
    book_id: int,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> BookRead:
    """Return a single book by ID (scoped to the authenticated user)."""
    logger.debug("get_book — id=%s", book_id)
    book = session.get(Book, book_id)
    if not book or book.user_id != current_user.id:
        logger.debug("get_book — id=%s not found", book_id)
        raise HTTPException(status_code=404, detail="Book not found")
    return build_book_read(session, book)


def _get_owned_book_or_404(book_id: int, user_id: int, session: Session) -> Book:
    """Return an owned book or raise 404, so sub-resources cannot leak."""
    book = session.get(Book, book_id)
    if not book or book.user_id != user_id:
        raise HTTPException(status_code=404, detail="Book not found")
    assert book.id is not None
    return book


@router.get("/{book_id}/review", response_model=BookReviewRead | None)
def get_book_review(
    book_id: int,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> BookReviewRead | None:
    """Return the owner's review of a book, or ``null`` when there is none."""
    logger.debug("get_book_review — id=%s", book_id)
    assert current_user.id is not None
    book = _get_owned_book_or_404(book_id, current_user.id, session)
    # The book lookup already proves ownership. The extra `user_id` filter is the
    # second lock on the row itself: every review query in this module carries
    # it, so no change to the book check can ever widen what is read, written or
    # deleted here.
    review = session.exec(
        select(BookReview)
        .where(BookReview.book_id == book.id)
        .where(BookReview.user_id == current_user.id)
    ).first()
    if review is None:
        return None
    return BookReviewRead.model_validate(review, from_attributes=True)


@router.put("/{book_id}/review", response_model=BookReviewRead)
def upsert_book_review(
    book_id: int,
    data: BookReviewWrite,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> BookReviewRead:
    """Create or replace the review of a book (one review per book)."""
    logger.debug("upsert_book_review — id=%s", book_id)
    assert current_user.id is not None
    book = _get_owned_book_or_404(book_id, current_user.id, session)

    review = session.exec(
        select(BookReview)
        .where(BookReview.book_id == book.id)
        .where(BookReview.user_id == current_user.id)
    ).first()
    payload = data.model_dump()
    now = _utcnow()
    if review is None:
        review = BookReview(
            book_id=book.id,
            user_id=current_user.id,
            created_at=now,
            **payload,
        )
    else:
        review.sqlmodel_update(payload)
    review.updated_at = now
    session.add(review)
    try:
        session.commit()
    except IntegrityError as exc:
        # Only reachable on a concurrent first write for the same book; the
        # unique constraint on (book_id, user_id) is what keeps it at one row.
        raise_integrity_conflict(exc)
    session.refresh(review)
    return BookReviewRead.model_validate(review, from_attributes=True)


@router.delete("/{book_id}/review", status_code=204)
def delete_book_review(
    book_id: int,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> None:
    """Delete the review of a book. Idempotent: no review is still a success."""
    logger.debug("delete_book_review — id=%s", book_id)
    assert current_user.id is not None
    book = _get_owned_book_or_404(book_id, current_user.id, session)
    for review in session.exec(
        select(BookReview)
        .where(BookReview.book_id == book.id)
        .where(BookReview.user_id == current_user.id)
    ).all():
        session.delete(review)
    session.commit()


@router.patch("/{book_id}", response_model=BookRead)
async def update_book(
    book_id: int,
    book_in: BookUpdate,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> BookRead:
    """Partially update a book, handling cover download and tag sync."""
    logger.debug("update_book — id=%s fields=%s", book_id, list(book_in.model_dump(exclude_unset=True)))
    assert current_user.id is not None
    book = session.get(Book, book_id)
    if not book or book.user_id != current_user.id:
        logger.debug("update_book — id=%s not found", book_id)
        raise HTTPException(status_code=404, detail="Book not found")

    update_data = book_in.model_dump(exclude_unset=True)
    if "language" in update_data:
        update_data["language"] = _normalize_language(update_data.get("language"))
    tags_provided = "tags" in update_data
    tags_raw = update_data.pop("tags", None) if tags_provided else None
    authors_payload = resolve_authors_payload(
        update_data.pop("author", None), update_data.pop("authors", None)
    )
    authors_provided = authors_payload is not None
    target_status = update_data.get("reading_status", book.reading_status)
    auto_set_date_started, auto_set_date_finished = _reading_date_automation_settings(
        session, current_user.id
    )

    # Download external cover URL -> local file.
    if "cover_url" in update_data and is_external_cover_url(update_data["cover_url"]):
        filename = await import_cover_from_url(
            update_data["cover_url"],
            settings.covers_dir,
            current_user.id,
            settings.cover_import_timeout_seconds,
        )
        if filename:
            update_data["cover_url"] = f"/api/covers/{filename}"
            logger.debug("update_book — downloaded cover → %s", update_data['cover_url'])
        else:
            logger.warning("Cover download failed or invalid for %s — skipping cover update", update_data["cover_url"])
            update_data.pop("cover_url", None)

    # Clean up old local cover if it has changed.
    if "cover_url" in update_data and update_data["cover_url"] != book.cover_url:
        old_filename = local_cover_filename(book.cover_url)
        if old_filename:
            shared = session.exec(
                select(Book.id).where(
                    Book.cover_url == book.cover_url,
                    Book.id != book_id,
                )
            ).first()
            if not shared:
                delete_cover_file(old_filename, settings.covers_dir)

    _apply_status_transition_dates(
        book,
        target_status,
        update_data,
        auto_set_date_started=auto_set_date_started,
        auto_set_date_finished=auto_set_date_finished,
    )
    _validate_dates(update_data)
    _validate_date_finished_for_read(
        book,
        update_data,
        target_status,
        auto_set_date_finished=auto_set_date_finished,
    )

    book.sqlmodel_update(update_data)
    session.add(book)
    try:
        session.flush()
    except IntegrityError as exc:
        session.rollback()
        raise_integrity_conflict(exc)
    reconcile_book_sessions(session, book)
    if tags_provided:
        assert book.id is not None
        sync_book_tags(session, current_user.id, book.id, tags_raw)
        cleanup_orphan_tags(session, current_user.id)
    if authors_provided:
        assert book.id is not None
        sync_book_authors(session, current_user.id, book.id, authors_payload)
        cleanup_orphan_authors(session, current_user.id)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise_integrity_conflict(exc)
    session.refresh(book)
    logger.info("Updated book: %r (id=%s) — changed %s", book.title, book.id, list(update_data))
    return build_book_read(session, book)


@router.post("/{book_id}/transition-status", response_model=StatusTransitionResponse)
def transition_status(
    book_id: int,
    transition: StatusTransitionRequest,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> StatusTransitionResponse:
    """Change a book's reading status with date-conflict detection and resolution."""
    assert current_user.id is not None
    logger.debug(
        "transition_status — id=%s new_status=%s force_date_started=%r force_date_finished=%r",
        book_id, transition.new_status, transition.force_date_started, transition.force_date_finished,
    )
    book = session.get(Book, book_id)
    if not book or book.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Book not found")

    conflict: DateConflict | None = None
    update_data: dict = {"reading_status": transition.new_status}
    now = _utcnow()
    auto_set_date_started, auto_set_date_finished = _reading_date_automation_settings(
        session, current_user.id
    )

    # date_finished handling is split into two passes:
    #   1. Inline below — conflict detection when moving TO read/did_not_finish
    #      and force_date_finished override.
    #   2. _apply_status_transition_dates — default-fills date_finished when
    #      the target status is read/did_not_finish and it's still None.
    # This is intentional: the conflict dialog interrupts before mutation,
    # while default-fill runs during the actual update.
    if (
        transition.new_status == ReadingStatus.currently_reading
        and transition.new_status != book.reading_status
        and book.date_started is not None
        and not transition.skip_auto_date_started
    ):
        if transition.force_date_started is None and auto_set_date_started:
            conflict = DateConflict(
                field="date_started",
                existing_date=book.date_started,
                suggested_date=now,
            )
            return StatusTransitionResponse(book=build_book_read(session, book), date_conflict=conflict)

        if (
            transition.force_date_started is not None
            and book.date_finished is not None
            and transition.force_date_started > book.date_finished
        ):
            conflict = DateConflict(
                field="started_after_finished",
                existing_date=book.date_finished,
                suggested_date=now,
            )
            return StatusTransitionResponse(book=build_book_read(session, book), date_conflict=conflict)

    if (
        transition.new_status in (ReadingStatus.read, ReadingStatus.did_not_finish)
        and transition.new_status != book.reading_status
        and book.date_finished is not None
    ):
        if transition.force_date_finished is None:
            conflict = DateConflict(
                field="date_finished",
                existing_date=book.date_finished,
                suggested_date=now,
            )
            return StatusTransitionResponse(book=build_book_read(session, book), date_conflict=conflict)
        update_data["date_finished"] = transition.force_date_finished

    if (
        transition.new_status == ReadingStatus.currently_reading
        and transition.new_status != book.reading_status
        and book.date_started is None
        and book.date_finished is not None
        and transition.force_date_started is None
        and auto_set_date_started
        and not transition.skip_auto_date_started
    ):
        conflict = DateConflict(
            field="started_after_finished",
            existing_date=book.date_finished,
            suggested_date=now,
        )
        return StatusTransitionResponse(book=build_book_read(session, book), date_conflict=conflict)

    if (
        transition.force_date_started is not None
        and transition.new_status == ReadingStatus.currently_reading
        and transition.new_status != book.reading_status
        and book.date_finished is not None
        and transition.force_date_started > book.date_finished
    ):
        update_data["date_started"] = transition.force_date_started
        update_data["date_finished"] = None

    if (
        transition.clear_date_started
        and transition.new_status == ReadingStatus.currently_reading
        and transition.new_status != book.reading_status
    ):
        update_data["date_started"] = None

    if (
        transition.clear_date_finished
        and transition.new_status != book.reading_status
        and transition.new_status != ReadingStatus.read
    ):
        update_data["date_finished"] = None

    # Apply user-provided date overrides outside conflict paths.
    if transition.force_date_started is not None:
        update_data["date_started"] = transition.force_date_started
    if transition.force_date_finished is not None:
        update_data["date_finished"] = transition.force_date_finished

    _apply_status_transition_dates(
        book,
        transition.new_status,
        update_data,
        transition.skip_auto_date_started,
        auto_set_date_started=auto_set_date_started,
        auto_set_date_finished=auto_set_date_finished,
    )
    _validate_dates(update_data)
    _validate_date_finished_for_read(
        book,
        update_data,
        transition.new_status,
        auto_set_date_finished=auto_set_date_finished,
    )
    book.sqlmodel_update(update_data)
    session.add(book)
    session.flush()
    reconcile_book_sessions(session, book)
    session.commit()
    session.refresh(book)
    return StatusTransitionResponse(book=build_book_read(session, book), date_conflict=None)


@router.delete("/{book_id}", status_code=204)
def delete_book(
    book_id: int,
    current_user: User = Depends(require_user),
    session: Session = Depends(get_session),
) -> None:
    """Delete a book, its tags, review, progress entries, and orphaned cover files."""
    logger.debug("delete_book — id=%s", book_id)
    assert current_user.id is not None
    book = session.get(Book, book_id)
    if not book or book.user_id != current_user.id:
        logger.debug("delete_book — id=%s not found", book_id)
        raise HTTPException(status_code=404, detail="Book not found")

    filename = local_cover_filename(book.cover_url)
    if filename:
        shared = session.exec(
            select(Book.id).where(Book.cover_url == f"/api/covers/{filename}", Book.id != book_id)
        ).first()
        if not shared:
            delete_cover_file(filename, settings.covers_dir)

    for link in session.exec(select(BookTag).where(BookTag.book_id == book.id)).all():
        session.delete(link)
    for link in session.exec(select(BookAuthor).where(BookAuthor.book_id == book.id)).all():
        session.delete(link)
    for entry in session.exec(
        select(ReadingProgress).where(ReadingProgress.book_id == book.id)
    ).all():
        session.delete(entry)
    for reading_session in session.exec(
        select(ReadingSession).where(ReadingSession.book_id == book.id)
    ).all():
        session.delete(reading_session)
    for review in session.exec(
        select(BookReview).where(BookReview.book_id == book.id)
    ).all():
        session.delete(review)
    session.delete(book)
    cleanup_orphan_tags(session, current_user.id)
    cleanup_orphan_authors(session, current_user.id)
    session.commit()
    logger.info("Deleted book id=%s", book_id)
